import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ChevronDown,
  ChevronUp,
  Headphones,
  ListMusic,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MusicSettingsDTO } from '../types';

interface BackgroundMusicPlayerProps {
  settings: MusicSettingsDTO;
  showWelcomeGate: boolean;
  onDismissWelcome: () => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function SoundBars({ active }: { active: boolean }) {
  return (
    <span className="inline-flex h-3.5 items-end gap-[2px]" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <motion.span
          key={i}
          className="w-[2.5px] rounded-full bg-sky-400"
          animate={
            active
              ? {
                  scaleY: [0.3, 1, 0.45, 0.85, 0.3],
                }
              : { scaleY: 0.25 }
          }
          transition={
            active
              ? {
                  duration: 1.1 + i * 0.16,
                  repeat: Infinity,
                  ease: 'easeInOut',
                  delay: i * 0.12,
                }
              : { duration: 0.2 }
          }
          style={{ height: '100%', transformOrigin: 'bottom' }}
        />
      ))}
    </span>
  );
}

export function BackgroundMusicPlayer({
  settings,
  showWelcomeGate,
  onDismissWelcome,
}: BackgroundMusicPlayerProps) {
  const activeTracks = useMemo(() => settings.tracks.filter((t) => t.isActive), [settings.tracks]);
  const [trackIndex, setTrackIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(() => (settings.volume > 0 ? Math.min(settings.volume, 0.1) : 0.1));
  const [isMuted, setIsMuted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [showPlaylist, setShowPlaylist] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const oscNodesRef = useRef<OscillatorNode[]>([]);
  const lfoRef = useRef<OscillatorNode | null>(null);

  const safeIndex = activeTracks.length > 0 ? trackIndex % activeTracks.length : 0;
  const currentTrack = activeTracks[safeIndex] || null;
  const isBuiltinSynth = currentTrack?.audioUrl === 'builtin://ambient-dark-pad';

  const stopBuiltinSynth = () => {
    for (const osc of oscNodesRef.current) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    oscNodesRef.current = [];
    if (lfoRef.current) {
      try {
        lfoRef.current.stop();
        lfoRef.current.disconnect();
      } catch {
        // ignore
      }
      lfoRef.current = null;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      masterGainRef.current.gain.setTargetAtTime(0, audioCtxRef.current.currentTime, 0.08);
    }
  };

  const startBuiltinSynth = async (targetVol: number) => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    stopBuiltinSynth();

    const masterGain = ctx.createGain();
    const effectiveVol = targetVol * 0.24;
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, effectiveVol),
      ctx.currentTime + 0.9
    );

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(430, ctx.currentTime);
    filter.Q.setValueAtTime(0.8, ctx.currentTime);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.setValueAtTime(0.09, ctx.currentTime);
    lfoGain.gain.setValueAtTime(140, ctx.currentTime);
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    lfoRef.current = lfo;

    filter.connect(masterGain);
    masterGain.connect(ctx.destination);
    masterGainRef.current = masterGain;

    const freqs = [65.41, 98.0, 155.56, 233.08, 293.66];
    const nodes: OscillatorNode[] = [];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(f, ctx.currentTime);
      osc.detune.setValueAtTime((idx - 2) * 4, ctx.currentTime);
      const voiceGain = ctx.createGain();
      voiceGain.gain.setValueAtTime(idx === 0 ? 0.35 : 0.16, ctx.currentTime);
      osc.connect(voiceGain);
      voiceGain.connect(filter);
      osc.start();
      nodes.push(osc);
    });
    oscNodesRef.current = nodes;
  };

  useEffect(() => {
    const effective = isMuted ? 0 : volume;
    if (audioRef.current) {
      audioRef.current.volume = effective;
    }
    if (masterGainRef.current && audioCtxRef.current && isPlaying && isBuiltinSynth) {
      masterGainRef.current.gain.setTargetAtTime(effective * 0.24, audioCtxRef.current.currentTime, 0.08);
    }
  }, [volume, isMuted, isPlaying, isBuiltinSynth]);

  useEffect(() => {
    if (!settings.enabled || !currentTrack) {
      setIsPlaying(false);
      stopBuiltinSynth();
      if (audioRef.current) {
        audioRef.current.pause();
      }
    }
  }, [settings.enabled, currentTrack]);

  useEffect(() => {
    if (!isPlaying || !currentTrack || !settings.enabled) return;
    setCurrentTime(0);
    setDuration(0);
    if (isBuiltinSynth) {
      if (audioRef.current) audioRef.current.pause();
      void startBuiltinSynth(isMuted ? 0 : volume);
    } else {
      stopBuiltinSynth();
      if (audioRef.current) {
        audioRef.current.src = currentTrack.audioUrl;
        audioRef.current.volume = isMuted ? 0 : volume;
        void audioRef.current.play().catch(() => {
          setIsPlaying(false);
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id, currentTrack?.audioUrl]);

  useEffect(() => {
    return () => {
      stopBuiltinSynth();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close();
      }
    };
  }, []);

  const handlePlay = async (overrideVolume?: number) => {
    if (!currentTrack || !settings.enabled) return;
    const targetVol = overrideVolume !== undefined ? overrideVolume : volume;
    if (overrideVolume !== undefined) {
      setVolume(overrideVolume);
      setIsMuted(false);
    }
    const effectiveVol = isMuted && overrideVolume === undefined ? 0 : targetVol;

    if (isBuiltinSynth) {
      if (audioRef.current) audioRef.current.pause();
      try {
        await startBuiltinSynth(effectiveVol);
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    } else if (audioRef.current) {
      stopBuiltinSynth();
      const targetHref = new URL(currentTrack.audioUrl, window.location.origin).href;
      if (audioRef.current.src !== targetHref) {
        audioRef.current.src = currentTrack.audioUrl;
      }
      audioRef.current.volume = effectiveVol;
      try {
        await audioRef.current.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    }
  };

  const handlePause = () => {
    setIsPlaying(false);
    stopBuiltinSynth();
    if (audioRef.current) {
      audioRef.current.pause();
    }
  };

  const handlePrevTrack = () => {
    if (activeTracks.length <= 1) return;
    setTrackIndex((prev) => (prev - 1 + activeTracks.length) % activeTracks.length);
  };

  const handleNextTrack = () => {
    if (activeTracks.length <= 1) return;
    setTrackIndex((prev) => (prev + 1) % activeTracks.length);
  };

  const handleTrackEnded = () => {
    if (activeTracks.length > 1) {
      setTrackIndex((prev) => (prev + 1) % activeTracks.length);
    } else if (settings.loop && audioRef.current) {
      audioRef.current.currentTime = 0;
      void audioRef.current.play().catch(() => setIsPlaying(false));
    } else {
      setIsPlaying(false);
    }
  };

  const handleEnableFromWelcome = async () => {
    setVolume(0.1);
    setIsMuted(false);
    onDismissWelcome();
    await handlePlay(0.1);
  };

  const handleSkipFromWelcome = () => {
    setVolume(0.1);
    setIsMuted(true);
    handlePause();
    onDismissWelcome();
  };

  if (!settings.enabled || activeTracks.length === 0 || !currentTrack) {
    return null;
  }

  const displayVolPercent = isMuted ? 0 : Math.round(volume * 100);
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <>
      <audio
        ref={audioRef}
        preload="metadata"
        onTimeUpdate={() => {
          if (audioRef.current) setCurrentTime(audioRef.current.currentTime);
        }}
        onLoadedMetadata={() => {
          if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
            setDuration(audioRef.current.duration);
          }
        }}
        onEnded={handleTrackEnded}
      />

      {/* Welcome Screen Warning & 10% Background Audio Launcher */}
      <AnimatePresence>
        {showWelcomeGate && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#06070C]/90 p-4 backdrop-blur-xl"
            role="dialog"
            aria-modal="true"
            aria-label="Уведомление о фоновой музыке"
          >
            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md rounded-2xl border border-white/10 bg-[#101522] p-6 sm:p-8 shadow-2xl"
            >
              <div className="mb-5 flex items-center justify-between">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-sky-400/25 bg-sky-400/10 text-sky-300">
                  <Headphones className="h-5 w-5" />
                </div>
                <span className="font-mono-tabular text-xs font-medium text-sky-300">
                  Громкость 10%
                </span>
              </div>

              <h2 className="font-display text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl [text-wrap:balance]">
                На сайте играет фоновая музыка
              </h2>

              <p className="mt-2.5 text-sm leading-relaxed text-slate-400">
                Для атмосферы при просмотре галерей и голосований музыка запустится мягко на 10% громкости. Вы в любой момент можете изменить её или поставить на паузу.
              </p>

              <div className="mt-5 flex items-center gap-3 rounded-xl border border-white/[0.08] bg-[#090C14] px-4 py-3">
                <SoundBars active={true} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-100">{currentTrack.title}</p>
                  {currentTrack.artist && (
                    <p className="truncate text-xs text-slate-400">{currentTrack.artist}</p>
                  )}
                </div>
              </div>

              <div className="mt-6 flex flex-col gap-2.5">
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={() => void handleEnableFromWelcome()}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>Включить музыку (10%) и войти</span>
                </motion.button>

                <button
                  type="button"
                  onClick={handleSkipFromWelcome}
                  className="flex min-h-[44px] w-full items-center justify-center rounded-xl border border-white/10 bg-white/[0.02] px-4 py-2.5 text-sm font-medium text-slate-300 transition-colors hover:bg-white/[0.06] hover:text-slate-100"
                >
                  Продолжить без звука
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Pleasant, Responsive Floating Player */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        className={`fixed bottom-3 right-3 z-40 transition-all duration-200 ${
          collapsed ? 'w-auto max-w-[calc(100vw-1.5rem)]' : 'left-3 sm:left-auto sm:right-5 sm:bottom-5 sm:w-[390px]'
        }`}
        role="region"
        aria-label="Фоновый аудиоплеер"
      >
        <AnimatePresence>
          {showPlaylist && !collapsed && activeTracks.length > 1 && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.18 }}
              className="mb-2 max-h-48 overflow-y-auto rounded-2xl border border-white/10 bg-[#0D121D]/95 p-2 shadow-2xl backdrop-blur-xl"
            >
              {activeTracks.map((tr, idx) => {
                const isCurrent = idx === safeIndex;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => {
                      setTrackIndex(idx);
                      setShowPlaylist(false);
                      if (!isPlaying) {
                        void handlePlay();
                      }
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                      isCurrent
                        ? 'bg-sky-400/15 text-sky-200'
                        : 'text-slate-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className="truncate font-medium">{tr.title}</span>
                    {tr.artist && (
                      <span className="shrink-0 truncate max-w-[120px] text-[11px] text-slate-400">
                        {tr.artist}
                      </span>
                    )}
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="rounded-2xl border border-white/10 bg-[#0D121D]/92 px-3.5 py-3 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <motion.button
              whileTap={{ scale: 0.92 }}
              type="button"
              onClick={isPlaying ? handlePause : () => void handlePlay()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-400/15 text-sky-300 transition-colors hover:bg-sky-400/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              aria-label={isPlaying ? 'Поставить музыку на паузу' : 'Включить фоновую музыку'}
            >
              {isPlaying ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4 translate-x-0.5" />
              )}
            </motion.button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <SoundBars active={isPlaying} />
                <span className="truncate text-xs font-semibold text-slate-100">
                  {currentTrack.title}
                </span>
              </div>
              {!collapsed && currentTrack.artist && (
                <p className="mt-0.5 truncate text-[11px] text-slate-400">{currentTrack.artist}</p>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {!collapsed && activeTracks.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handlePrevTrack}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
                    aria-label="Предыдущий трек"
                  >
                    <SkipBack className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleNextTrack}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
                    aria-label="Следующий трек"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPlaylist((s) => !s)}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                      showPlaylist
                        ? 'bg-sky-400/15 text-sky-300'
                        : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
                    }`}
                    aria-label="Список треков"
                  >
                    <ListMusic className="h-4 w-4" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setCollapsed((c) => !c);
                  setShowPlaylist(false);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
                aria-label={collapsed ? 'Развернуть плеер' : 'Свернуть плеер'}
              >
                {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className="mt-2.5 space-y-2 border-t border-white/[0.06] pt-2.5">
              {/* Seek / Ambient Progress Bar */}
              {!isBuiltinSynth && duration > 0 ? (
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-tabular w-9 text-[11px] text-slate-400">
                    {formatTime(currentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.5}
                    value={currentTime}
                    onChange={(e) => {
                      const t = Number(e.target.value);
                      setCurrentTime(t);
                      if (audioRef.current) audioRef.current.currentTime = t;
                    }}
                    aria-label="Перемотка трека"
                    className="h-1 flex-1 cursor-pointer accent-sky-400"
                  />
                  <span className="font-mono-tabular w-9 text-right text-[11px] text-slate-400">
                    {formatTime(duration)}
                  </span>
                </div>
              ) : (
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <motion.div
                    className="h-full bg-gradient-to-r from-sky-400/30 via-sky-400/70 to-sky-400/30"
                    animate={
                      isPlaying
                        ? { x: ['-40%', '100%'] }
                        : { x: '0%', opacity: progressPct >= 0 ? 0.3 : 0.3 }
                    }
                    transition={
                      isPlaying
                        ? { duration: 3.5, repeat: Infinity, ease: 'linear' }
                        : { duration: 0.2 }
                    }
                    style={{ width: isPlaying ? '45%' : '100%' }}
                  />
                </div>
              )}

              {/* Volume Control Row (Desktop & Mobile) */}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsMuted((m) => !m)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-100"
                  aria-label={isMuted ? 'Включить звук' : 'Выключить звук'}
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-3.5 w-3.5 text-slate-500" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-sky-300" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setIsMuted(val === 0);
                    setVolume(val);
                  }}
                  aria-label="Громкость музыки"
                  className="h-1.5 flex-1 cursor-pointer accent-sky-400"
                />
                <span className="font-mono-tabular w-9 text-right text-[11px] text-slate-300">
                  {displayVolPercent}%
                </span>
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </>
  );
}
