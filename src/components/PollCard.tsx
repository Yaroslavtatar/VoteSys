import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Lock,
  Maximize2,
  PauseCircle,
  Star,
  Swords,
  Trophy,
  X,
} from 'lucide-react';
import type { PollDTO, PollOptionDTO, PollType } from '../types';
import { thumbUrl } from '../lib/media';

export interface VotePayload {
  optionId?: number;
  optionIds?: number[];
  ratings?: Array<{ optionId: number; score: number }>;
  ranks?: Array<{ optionId: number; rank: number }>;
}

interface PollCardProps {
  poll: PollDTO;
  isSubmitting: boolean;
  showDedicatedLink?: boolean;
  onOpenPage?: (slug: string) => void;
  onVote: (pollId: number, payload: VotePayload) => Promise<void>;
  onUnvote?: (pollId: number) => Promise<void>;
}

const POLL_TYPE_LABELS: Record<PollType, string> = {
  photo_gallery: 'Фото-галерея',
  standard: 'Обычный опрос',
  multiple_choice: 'Множественный выбор',
  rating: 'Рейтинг',
  battle: 'Баттл 1 на 1',
  ranked: 'Выбор мест (Топ-3)',
};

function formatVotesWord(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'голос';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'голоса';
  return 'голосов';
}

function formatPointsWord(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'балл';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'балла';
  return 'баллов';
}

function GalleryImage({
  src,
  alt,
  className = 'h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]',
  showFallback = true,
}: {
  src: string | null;
  alt: string;
  className?: string;
  showFallback?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [useOriginal, setUseOriginal] = useState(false);
  const thumb = thumbUrl(src);

  useEffect(() => {
    setFailed(false);
    setUseOriginal(false);
  }, [src]);

  if (!src || failed) {
    if (!showFallback) return null;
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#141926] to-[#0B0F17] p-6 text-center">
        <ImageIcon className="h-8 w-8 text-slate-500" />
        <span className="max-w-[220px] truncate text-xs text-slate-400">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={useOriginal || !thumb ? src : thumb}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => (useOriginal || !thumb || thumb === src ? setFailed(true) : setUseOriginal(true))}
      className={className}
      loading="lazy"
      decoding="async"
    />
  );
}

export function PollCard({
  poll,
  isSubmitting,
  showDedicatedLink = true,
  onOpenPage,
  onVote,
  onUnvote,
}: PollCardProps) {
  const [copiedLink, setCopiedLink] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  // Interactive draft state for multi-step vote types
  const [multiSelected, setMultiSelected] = useState<number[]>(() =>
    poll.type === 'multiple_choice' ? poll.userSelections.map((s) => s.optionId) : []
  );
  const [ratingDraft, setRatingDraft] = useState<Record<number, number>>(() => {
    const map: Record<number, number> = {};
    if (poll.type === 'rating') {
      for (const s of poll.userSelections) map[s.optionId] = s.value;
    }
    return map;
  });
  const [rankDraft, setRankDraft] = useState<Record<number, number>>(() => {
    const map: Record<number, number> = {};
    if (poll.type === 'ranked') {
      for (const s of poll.userSelections) map[s.optionId] = s.value;
    }
    return map;
  });

  // Sync draft state when poll updates from server
  useEffect(() => {
    if (poll.type === 'multiple_choice') {
      setMultiSelected(poll.userSelections.map((s) => s.optionId));
    } else if (poll.type === 'rating') {
      const map: Record<number, number> = {};
      for (const s of poll.userSelections) map[s.optionId] = s.value;
      setRatingDraft(map);
    } else if (poll.type === 'ranked') {
      const map: Record<number, number> = {};
      for (const s of poll.userSelections) map[s.optionId] = s.value;
      setRankDraft(map);
    }
  }, [poll.id, poll.type, poll.userSelections]);

  const canVote =
    poll.status === 'active' && (!poll.hasVoted || poll.allowVoteChange) && !isSubmitting;

  const lightboxOptions = useMemo(
    () => poll.options.filter((o) => Boolean(o.imageUrl)),
    [poll.options]
  );

  useEffect(() => {
    if (lightboxIdx === null) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIdx(null);
      else if (e.key === 'ArrowRight' && lightboxOptions.length > 0) {
        setLightboxIdx((prev) => (prev !== null ? (prev + 1) % lightboxOptions.length : null));
      } else if (e.key === 'ArrowLeft' && lightboxOptions.length > 0) {
        setLightboxIdx((prev) =>
          prev !== null ? (prev - 1 + lightboxOptions.length) % lightboxOptions.length : null
        );
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [lightboxIdx, lightboxOptions.length]);

  const openOptionInLightbox = (optId: number) => {
    const idx = lightboxOptions.findIndex((o) => o.id === optId);
    if (idx !== -1) setLightboxIdx(idx);
  };

  const handleCopyLink = async () => {
    const url = `${window.location.origin}/p/${poll.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const toggleMultiOption = (optionId: number) => {
    if (!canVote) return;
    setMultiSelected((prev) => {
      if (prev.includes(optionId)) return prev.filter((id) => id !== optionId);
      if (prev.length >= poll.maxChoices) return prev;
      return [...prev, optionId];
    });
  };

  const setOptionRank = (optionId: number, rank: number) => {
    if (!canVote) return;
    setRankDraft((prev) => {
      const next = { ...prev };
      if (next[optionId] === rank) {
        delete next[optionId];
        return next;
      }
      // Remove this rank from any other option
      for (const [k, v] of Object.entries(next)) {
        if (v === rank) delete next[Number(k)];
      }
      next[optionId] = rank;
      return next;
    });
  };

  const maxRankCount = Math.min(3, poll.options.length);

  const hasDraftChanges = useMemo(() => {
    if (!poll.hasVoted) return true;
    if (poll.type === 'multiple_choice') {
      const saved = poll.userSelections.map((s) => s.optionId).sort((a, b) => a - b);
      const current = [...multiSelected].sort((a, b) => a - b);
      return saved.length !== current.length || saved.some((val, i) => val !== current[i]);
    }
    if (poll.type === 'rating') {
      const savedMap = new Map(poll.userSelections.map((s) => [s.optionId, s.value]));
      const entries = Object.entries(ratingDraft).filter(([, score]) => score > 0);
      if (entries.length !== savedMap.size) return true;
      return entries.some(([id, score]) => savedMap.get(Number(id)) !== score);
    }
    if (poll.type === 'ranked') {
      const savedMap = new Map(poll.userSelections.map((s) => [s.optionId, s.value]));
      const entries = Object.entries(rankDraft).filter(([, rank]) => rank > 0);
      if (entries.length !== savedMap.size) return true;
      return entries.some(([id, rank]) => savedMap.get(Number(id)) !== rank);
    }
    return false;
  }, [poll.hasVoted, poll.type, poll.userSelections, multiSelected, ratingDraft, rankDraft]);

  const resetDraftToSaved = () => {
    if (poll.type === 'multiple_choice') {
      setMultiSelected(poll.userSelections.map((s) => s.optionId));
    } else if (poll.type === 'rating') {
      const map: Record<number, number> = {};
      for (const s of poll.userSelections) map[s.optionId] = s.value;
      setRatingDraft(map);
    } else if (poll.type === 'ranked') {
      const map: Record<number, number> = {};
      for (const s of poll.userSelections) map[s.optionId] = s.value;
      setRankDraft(map);
    }
  };

  const handleSingleChoiceClick = (optionId: number) => {
    if (!canVote) return;
    if (poll.userVoteOptionId === optionId) {
      if (onUnvote) {
        void onUnvote(poll.id);
      }
      return;
    }
    void onVote(poll.id, { optionId });
  };

  // Determine winning option(s) when ended
  const topMetric = useMemo(() => {
    if (!poll.resultsRevealed) return 0;
    if (poll.type === 'rating') {
      return Math.max(...poll.options.map((o) => o.averageScore ?? 0), 0);
    }
    if (poll.type === 'ranked') {
      return Math.max(...poll.options.map((o) => o.points ?? 0), 0);
    }
    return Math.max(...poll.options.map((o) => o.voteCount ?? 0), 0);
  }, [poll]);

  const activeLightboxOption: PollOptionDTO | null =
    lightboxIdx !== null ? lightboxOptions[lightboxIdx] || null : null;

  return (
    <section className="space-y-5 sm:space-y-6">
      {/* Header */}
      <div className="border-b border-white/[0.08] pb-4 sm:pb-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <span className="text-sky-300 font-medium">{POLL_TYPE_LABELS[poll.type]}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{poll.options.length} вариантов</span>
            <span aria-hidden="true">·</span>
            <span>
              {poll.resultsRevealed
                ? `Участников: ${poll.totalVoters}`
                : 'Результаты откроются после выбора'}
            </span>
            {poll.status === 'paused' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-300 font-medium">На паузе</span>
              </>
            )}
            {poll.status === 'ended' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-300 font-medium">Завершено</span>
              </>
            )}
            {!poll.isPublicInFeed && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-slate-400">
                  <Lock className="h-3 w-3" />
                  Только по ссылке
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {poll.hasVoted && canVote && onUnvote && (
              <button
                type="button"
                onClick={() => void onUnvote(poll.id)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/[0.06] px-2.5 py-1 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/15"
                title="Снять свой голос"
              >
                <X className="h-3.5 w-3.5" />
                <span>Снять голос</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-slate-100"
              title="Скопировать прямую ссылку на опрос"
            >
              {copiedLink ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Ссылка скопирована</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Ссылка</span>
                </>
              )}
            </button>

            {showDedicatedLink && onOpenPage && (
              <a
                href={`/p/${poll.slug}`}
                onClick={(e) => {
                  e.preventDefault();
                  onOpenPage(poll.slug);
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-slate-100"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Отдельная страница</span>
              </a>
            )}
          </div>
        </div>

        <h2 className="font-display mt-2.5 text-xl font-semibold tracking-tight text-slate-50 sm:text-3xl [text-wrap:balance]">
          {poll.title}
        </h2>

        {poll.description && (
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400 sm:text-base">
            {poll.description}
          </p>
        )}

        {poll.status === 'paused' && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-amber-400/25 bg-amber-500/10 px-4 py-2.5 text-xs sm:text-sm text-amber-200">
            <PauseCircle className="h-4 w-4 shrink-0 text-amber-300" />
            <span>Голосование временно приостановлено администратором. Приём новых голосов закрыт.</span>
          </div>
        )}

        {poll.status === 'ended' && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-2.5 text-xs sm:text-sm text-emerald-200">
            <Trophy className="h-4 w-4 shrink-0 text-emerald-300" />
            <span>Голосование полностью завершено. Итоговые результаты открыты для всех участников.</span>
          </div>
        )}
      </div>

      {/* 1. PHOTO GALLERY */}
      {poll.type === 'photo_gallery' && (
        <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2">
          {poll.options.map((opt, idx) => {
            const isSelected = poll.userVoteOptionId === opt.id;
            const pct = opt.percentage ?? 0;
            const count = opt.voteCount ?? 0;
            const isWinner = poll.status === 'ended' && topMetric > 0 && count === topMetric;

            return (
              <motion.article
                key={opt.id}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: Math.min(idx * 0.05, 0.25) }}
                whileHover={{ y: -2 }}
                className={`group flex flex-col overflow-hidden rounded-2xl border bg-[#111520] transition-colors duration-150 ${
                  isSelected
                    ? 'border-sky-400/55 shadow-[0_0_24px_rgba(56,189,248,0.08)]'
                    : isWinner
                      ? 'border-emerald-400/45'
                      : 'border-white/[0.08] hover:border-white/[0.18]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => openOptionInLightbox(opt.id)}
                  className="relative aspect-[4/3] w-full overflow-hidden bg-[#0A0D14] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  aria-label={`Открыть фото ${opt.displayNumber} — ${opt.label}`}
                >
                  <GalleryImage src={opt.imageUrl} alt={opt.label} />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />
                  <span className="pointer-events-none absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg bg-black/60 text-slate-200 opacity-80 sm:opacity-0 backdrop-blur-sm transition-opacity duration-150 group-hover:opacity-100">
                    <Maximize2 className="h-4 w-4" />
                  </span>
                </button>

                <div className="flex flex-1 flex-col justify-between gap-3.5 p-4 sm:gap-4 sm:p-5">
                  <div className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-2.5 min-w-0">
                        <span className="font-mono-tabular text-sm font-semibold text-sky-400">
                          {opt.displayNumber}
                        </span>
                        <h3 className="text-sm font-medium text-slate-100 leading-snug sm:text-base">
                          {opt.label}
                        </h3>
                      </div>
                      {isWinner && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 shrink-0">
                          <Trophy className="h-3.5 w-3.5" />
                          <span>Лидер</span>
                        </span>
                      )}
                    </div>
                    {opt.subtitle && (
                      <p className="pl-6 text-xs leading-relaxed text-slate-400">{opt.subtitle}</p>
                    )}
                  </div>

                  <motion.button
                    whileTap={canVote ? { scale: 0.985 } : undefined}
                    type="button"
                    disabled={!canVote}
                    onClick={() => handleSingleChoiceClick(opt.id)}
                    className={`relative flex min-h-[48px] w-full items-center justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors duration-150 sm:px-4 ${
                      isSelected
                        ? 'border-sky-400/60 bg-sky-400/10 text-sky-100'
                        : !canVote
                          ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-400'
                          : 'cursor-pointer border-white/[0.1] bg-white/[0.03] text-slate-200 hover:border-sky-400/40 hover:bg-sky-400/[0.07]'
                    }`}
                  >
                    {poll.resultsRevealed && (
                      <motion.span
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: pct / 100 }}
                        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                        className={`pointer-events-none absolute inset-0 origin-left ${
                          isSelected ? 'bg-sky-400/20' : 'bg-white/[0.06]'
                        }`}
                        aria-hidden="true"
                      />
                    )}

                    <span className="relative z-10 flex items-center gap-2 truncate">
                      {isSelected && <Check className="h-4 w-4 shrink-0 text-sky-300" />}
                      <span className="truncate">
                        {isSubmitting
                          ? 'Сохраняем...'
                          : isSelected
                            ? 'Ваш выбор'
                            : poll.status !== 'active'
                              ? `#${opt.displayNumber}`
                              : `Выбрать #${opt.displayNumber}`}
                      </span>
                    </span>

                    {poll.resultsRevealed && (
                      <span className="font-mono-tabular relative z-10 flex shrink-0 items-center gap-2 text-xs">
                        <span className="text-slate-400">
                          {count} {formatVotesWord(count)}
                        </span>
                        <span className={isSelected ? 'font-semibold text-sky-200' : 'font-semibold text-slate-200'}>
                          {pct}%
                        </span>
                      </span>
                    )}
                  </motion.button>
                </div>
              </motion.article>
            );
          })}
        </div>
      )}

      {/* 2. BATTLE 1 ON 1 */}
      {poll.type === 'battle' && (
        <div className="space-y-4">
          <div className="relative grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6">
            {poll.options.slice(0, 2).map((opt, idx) => {
              const isSelected = poll.userVoteOptionId === opt.id;
              const pct = opt.percentage ?? 0;
              const count = opt.voteCount ?? 0;
              const isWinner = poll.status === 'ended' && topMetric > 0 && count === topMetric;

              return (
                <motion.article
                  key={opt.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, delay: idx * 0.08 }}
                  className={`group flex flex-col overflow-hidden rounded-2xl border bg-[#111520] transition-colors ${
                    isSelected
                      ? 'border-sky-400/60 shadow-[0_0_24px_rgba(56,189,248,0.1)]'
                      : isWinner
                        ? 'border-emerald-400/50'
                        : 'border-white/[0.08] hover:border-white/[0.18]'
                  }`}
                >
                  {opt.imageUrl && (
                    <button
                      type="button"
                      onClick={() => openOptionInLightbox(opt.id)}
                      className="relative aspect-[4/3] w-full overflow-hidden bg-[#0A0D14] text-left"
                    >
                      <GalleryImage src={opt.imageUrl} alt={opt.label} />
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 to-transparent" />
                      <span className="pointer-events-none absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg bg-black/60 text-slate-200 opacity-80 sm:opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                        <Maximize2 className="h-4 w-4" />
                      </span>
                    </button>
                  )}

                  <div className="flex flex-1 flex-col justify-between gap-4 p-5">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular text-xs font-semibold text-sky-400">
                          Сторона {opt.displayNumber}
                        </span>
                        {isWinner && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                            <Trophy className="h-3.5 w-3.5" />
                            <span>Победитель</span>
                          </span>
                        )}
                      </div>
                      <h3 className="font-display mt-1 text-lg font-semibold text-slate-50">
                        {opt.label}
                      </h3>
                      {opt.subtitle && (
                        <p className="mt-1 text-xs leading-relaxed text-slate-400">{opt.subtitle}</p>
                      )}
                    </div>

                    <motion.button
                      whileTap={canVote ? { scale: 0.985 } : undefined}
                      type="button"
                      disabled={!canVote}
                      onClick={() => handleSingleChoiceClick(opt.id)}
                      className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${
                        isSelected
                          ? 'border-sky-400/60 bg-sky-400/15 text-sky-100'
                          : !canVote
                            ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-400'
                            : 'cursor-pointer border-white/10 bg-white/[0.04] text-slate-100 hover:border-sky-400/50 hover:bg-sky-400/10'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {isSelected && <Check className="h-4 w-4 text-sky-300" />}
                        <span>
                          {isSelected
                            ? 'Ваш выбор'
                            : poll.status === 'active'
                              ? `Голосовать за ${opt.displayNumber}`
                              : `Сторона ${opt.displayNumber}`}
                        </span>
                      </span>
                      {poll.resultsRevealed && (
                        <span className="font-mono-tabular text-xs">
                          {count} ({pct}%)
                        </span>
                      )}
                    </motion.button>
                  </div>
                </motion.article>
              );
            })}

            <div className="pointer-events-none hidden md:flex absolute left-1/2 top-1/2 z-10 h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#0B0F18] text-xs font-bold text-sky-300 shadow-xl">
              <Swords className="h-4 w-4" />
            </div>
          </div>

          {poll.resultsRevealed && poll.options.length >= 2 && (
            <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-4">
              <div className="mb-2 flex items-center justify-between text-xs font-mono-tabular">
                <span className="text-sky-300">
                  {poll.options[0].label}: {poll.options[0].percentage ?? 0}%
                </span>
                <span className="text-indigo-300">
                  {poll.options[1].label}: {poll.options[1].percentage ?? 0}%
                </span>
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <motion.div
                  initial={{ width: '50%' }}
                  animate={{ width: `${poll.options[0].percentage ?? 50}%` }}
                  transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                  className="bg-sky-400"
                />
                <motion.div
                  initial={{ width: '50%' }}
                  animate={{ width: `${poll.options[1].percentage ?? 50}%` }}
                  transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                  className="bg-indigo-400"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. STANDARD SINGLE CHOICE */}
      {poll.type === 'standard' && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-3.5 sm:p-6">
          <div className="space-y-2.5 sm:space-y-3">
            {poll.options.map((opt, idx) => {
              const isSelected = poll.userVoteOptionId === opt.id;
              const pct = opt.percentage ?? 0;
              const count = opt.voteCount ?? 0;
              const isWinner = poll.status === 'ended' && topMetric > 0 && count === topMetric;

              return (
                <motion.button
                  key={opt.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: Math.min(idx * 0.04, 0.2) }}
                  whileTap={canVote ? { scale: 0.99 } : undefined}
                  type="button"
                  disabled={!canVote}
                  onClick={() => handleSingleChoiceClick(opt.id)}
                  className={`relative flex min-h-[54px] w-full items-center justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-3 text-left transition-colors sm:gap-4 sm:px-4 ${
                    isSelected
                      ? 'border-sky-400/60 bg-sky-400/10 text-slate-50'
                      : isWinner
                        ? 'border-emerald-400/45 bg-emerald-400/[0.04] text-slate-100'
                        : !canVote
                          ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-300'
                          : 'cursor-pointer border-white/[0.08] bg-white/[0.02] text-slate-100 hover:border-sky-400/40 hover:bg-sky-400/[0.06]'
                  }`}
                >
                  {poll.resultsRevealed && (
                    <motion.span
                      initial={{ scaleX: 0 }}
                      animate={{ scaleX: pct / 100 }}
                      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                      className={`pointer-events-none absolute inset-0 origin-left ${
                        isSelected ? 'bg-sky-400/20' : 'bg-white/[0.06]'
                      }`}
                      aria-hidden="true"
                    />
                  )}

                  <div className="relative z-10 flex min-w-0 flex-1 items-center gap-3">
                    {opt.imageUrl && (
                      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-white/10">
                        <GalleryImage
                          src={opt.imageUrl}
                          alt=""
                          showFallback={false}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="font-mono-tabular shrink-0 text-xs font-medium text-sky-400">
                          {opt.displayNumber.padStart(2, '0')}
                        </span>
                        <span className="text-sm font-medium sm:text-base">{opt.label}</span>
                        {isSelected && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-sky-300">
                            <Check className="h-3.5 w-3.5" />
                            <span>Ваш выбор</span>
                          </span>
                        )}
                        {isWinner && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                            <Trophy className="h-3.5 w-3.5" />
                            <span>Лидер</span>
                          </span>
                        )}
                      </div>
                      {opt.subtitle && (
                        <p className="mt-0.5 pl-6 text-xs text-slate-400 sm:pl-7">{opt.subtitle}</p>
                      )}
                    </div>
                  </div>

                  {poll.resultsRevealed && (
                    <div className="font-mono-tabular relative z-10 flex shrink-0 items-center gap-2 text-xs sm:gap-3 sm:text-sm">
                      <span className="hidden text-slate-400 sm:inline">
                        {count} {formatVotesWord(count)}
                      </span>
                      <span className="text-slate-400 sm:hidden">{count}</span>
                      <span className="w-9 text-right font-semibold text-slate-100 sm:w-10">
                        {pct}%
                      </span>
                    </div>
                  )}
                </motion.button>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. MULTIPLE CHOICE */}
      {poll.type === 'multiple_choice' && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-3.5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>Можно выбрать до {poll.maxChoices} вариантов</span>
            <span className="font-mono-tabular text-sky-300">
              Выбрано: {multiSelected.length} / {poll.maxChoices}
            </span>
          </div>

          <div className="space-y-2.5">
            {poll.options.map((opt) => {
              const isChecked = multiSelected.includes(opt.id);
              const pct = opt.percentage ?? 0;
              const count = opt.voteCount ?? 0;
              const isWinner = poll.status === 'ended' && topMetric > 0 && count === topMetric;

              return (
                <motion.button
                  key={opt.id}
                  whileTap={canVote ? { scale: 0.99 } : undefined}
                  type="button"
                  disabled={!canVote}
                  onClick={() => toggleMultiOption(opt.id)}
                  className={`relative flex min-h-[54px] w-full items-center justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-3 text-left transition-colors sm:px-4 ${
                    isChecked
                      ? 'border-sky-400/60 bg-sky-400/10 text-slate-50'
                      : isWinner
                        ? 'border-emerald-400/45 bg-emerald-400/[0.04] text-slate-100'
                        : !canVote
                          ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-300'
                          : 'cursor-pointer border-white/[0.08] bg-white/[0.02] text-slate-100 hover:border-sky-400/40'
                  }`}
                >
                  {poll.resultsRevealed && (
                    <motion.span
                      initial={{ scaleX: 0 }}
                      animate={{ scaleX: pct / 100 }}
                      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                      className={`pointer-events-none absolute inset-0 origin-left ${
                        isChecked ? 'bg-sky-400/20' : 'bg-white/[0.06]'
                      }`}
                      aria-hidden="true"
                    />
                  )}

                  <div className="relative z-10 flex min-w-0 flex-1 items-center gap-3">
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs transition-colors ${
                        isChecked
                          ? 'border-sky-400 bg-sky-400 text-slate-950'
                          : 'border-white/20 bg-white/[0.03]'
                      }`}
                    >
                      {isChecked && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                    </span>

                    {opt.imageUrl && (
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          openOptionInLightbox(opt.id);
                        }}
                        className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-white/10"
                      >
                        <GalleryImage
                          src={opt.imageUrl}
                          alt=""
                          showFallback={false}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular text-xs text-sky-400">
                          {opt.displayNumber.padStart(2, '0')}
                        </span>
                        <span className="text-sm font-medium sm:text-base">{opt.label}</span>
                        {isWinner && (
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                            <Trophy className="h-3.5 w-3.5" />
                            Лидер
                          </span>
                        )}
                      </div>
                      {opt.subtitle && <p className="mt-0.5 text-xs text-slate-400">{opt.subtitle}</p>}
                    </div>
                  </div>

                  {poll.resultsRevealed && (
                    <div className="font-mono-tabular relative z-10 flex shrink-0 items-center gap-2 text-xs sm:text-sm">
                      <span className="text-slate-400">{count}</span>
                      <span className="w-9 text-right font-semibold text-slate-100">{pct}%</span>
                    </div>
                  )}
                </motion.button>
              );
            })}
          </div>

          {poll.hasVoted && !poll.allowVoteChange && poll.status === 'active' && (
            <div className="flex items-center gap-2 text-xs text-slate-400 pt-1">
              <Check className="h-3.5 w-3.5 text-sky-400" />
              <span>Ваш голос зафиксирован (изменение отключено администратором)</span>
            </div>
          )}

          {canVote && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {poll.hasVoted && !hasDraftChanges ? (
                <div className="flex flex-wrap items-center justify-between gap-3 w-full rounded-xl border border-sky-400/20 bg-sky-400/[0.06] px-4 py-2.5 text-xs text-slate-200">
                  <span className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-sky-300 shrink-0" />
                    <span>Ваш голос учтён. Нажмите на варианты выше, чтобы изменить выбор.</span>
                  </span>
                  {onUnvote && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void onUnvote(poll.id)}
                      className="text-rose-300 hover:text-rose-200 font-medium whitespace-nowrap"
                    >
                      Снять голос
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2 w-full">
                  {poll.hasVoted && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={resetDraftToSaved}
                      className="min-h-[44px] rounded-xl border border-white/10 px-4 py-2.5 text-xs font-medium text-slate-300 hover:bg-white/5"
                    >
                      Отмена
                    </button>
                  )}
                  {multiSelected.length === 0 && poll.hasVoted && onUnvote ? (
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void onUnvote(poll.id)}
                      className="min-h-[44px] w-full rounded-xl bg-rose-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-400 disabled:opacity-40 sm:w-auto"
                    >
                      {isSubmitting ? 'Снимаем...' : 'Снять голос'}
                    </motion.button>
                  ) : (
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={multiSelected.length === 0 || isSubmitting}
                      onClick={() => void onVote(poll.id, { optionIds: multiSelected })}
                      className="min-h-[44px] w-full rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-40 sm:w-auto"
                    >
                      {isSubmitting
                        ? 'Сохраняем...'
                        : poll.hasVoted
                          ? `Сохранить изменения (${multiSelected.length})`
                          : `Подтвердить выбор (${multiSelected.length})`}
                    </motion.button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 5. RATING (5 STARS OR 1..10 SCALE) */}
      {poll.type === 'rating' && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-3.5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Оцените варианты по шкале от 1 до {poll.ratingScale}</span>
            <span className="font-mono-tabular text-sky-300">
              Оценено: {Object.keys(ratingDraft).length} / {poll.options.length}
            </span>
          </div>

          <div className="space-y-3">
            {poll.options.map((opt) => {
              const myScore = ratingDraft[opt.id] || 0;
              const avg = opt.averageScore ?? 0;
              const count = opt.voteCount ?? 0;
              const isWinner = poll.status === 'ended' && topMetric > 0 && avg === topMetric;

              return (
                <div
                  key={opt.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    isWinner
                      ? 'border-emerald-400/45 bg-emerald-400/[0.04]'
                      : 'border-white/[0.08] bg-[#0B0F18]'
                  }`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      {opt.imageUrl && (
                        <button
                          type="button"
                          onClick={() => openOptionInLightbox(opt.id)}
                          className="h-14 w-16 shrink-0 overflow-hidden rounded-lg border border-white/10"
                        >
                          <GalleryImage
                            src={opt.imageUrl}
                            alt={opt.label}
                            showFallback={false}
                            className="h-full w-full object-cover"
                          />
                        </button>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-xs font-semibold text-sky-400">
                            {opt.displayNumber}
                          </span>
                          <span className="text-sm font-medium text-slate-100 sm:text-base">
                            {opt.label}
                          </span>
                          {isWinner && (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                              <Trophy className="h-3.5 w-3.5" />
                            </span>
                          )}
                        </div>
                        {opt.subtitle && <p className="mt-0.5 text-xs text-slate-400">{opt.subtitle}</p>}
                      </div>
                    </div>

                    {poll.resultsRevealed && (
                      <div className="font-mono-tabular flex items-center gap-2 text-xs text-slate-300 shrink-0">
                        <span className="text-sm font-semibold text-amber-300">{avg.toFixed(1)}</span>
                        <span className="text-slate-500">/ {poll.ratingScale}</span>
                        <span className="text-slate-400">({count})</span>
                      </div>
                    )}
                  </div>

                  {/* Interactive Stars or 1..10 Scale */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {poll.ratingScale === 5
                      ? [1, 2, 3, 4, 5].map((starVal) => {
                          const active = starVal <= myScore;
                          return (
                            <button
                              key={starVal}
                              type="button"
                              disabled={!canVote}
                              onClick={() =>
                                setRatingDraft((prev) => ({ ...prev, [opt.id]: starVal }))
                              }
                              aria-label={`Оценка ${starVal} из 5`}
                              className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-colors ${
                                active
                                  ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                                  : 'border-white/10 bg-white/[0.02] text-slate-500 hover:text-slate-300'
                              } disabled:cursor-default`}
                            >
                              <Star className={`h-4 w-4 ${active ? 'fill-current' : ''}`} />
                            </button>
                          );
                        })
                      : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((numVal) => {
                          const active = numVal <= myScore;
                          return (
                            <button
                              key={numVal}
                              type="button"
                              disabled={!canVote}
                              onClick={() =>
                                setRatingDraft((prev) => ({ ...prev, [opt.id]: numVal }))
                              }
                              className={`font-mono-tabular flex h-8 min-w-[32px] items-center justify-center rounded-lg border px-2 text-xs font-medium transition-colors ${
                                numVal === myScore
                                  ? 'border-sky-400 bg-sky-400/25 text-sky-100'
                                  : active
                                    ? 'border-sky-400/35 bg-sky-400/10 text-sky-200'
                                    : 'border-white/10 bg-white/[0.02] text-slate-400 hover:border-white/25'
                              } disabled:cursor-default`}
                            >
                              {numVal}
                            </button>
                          );
                        })}
                  </div>

                  {poll.resultsRevealed && (
                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${opt.percentage ?? 0}%` }}
                        transition={{ duration: 0.45 }}
                        className="h-full bg-amber-400/80"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {poll.hasVoted && !poll.allowVoteChange && poll.status === 'active' && (
            <div className="flex items-center gap-2 text-xs text-slate-400 pt-1">
              <Check className="h-3.5 w-3.5 text-sky-400" />
              <span>Ваши оценки зафиксированы (изменение отключено администратором)</span>
            </div>
          )}

          {canVote && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {poll.hasVoted && !hasDraftChanges ? (
                <div className="flex flex-wrap items-center justify-between gap-3 w-full rounded-xl border border-sky-400/20 bg-sky-400/[0.06] px-4 py-2.5 text-xs text-slate-200">
                  <span className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-sky-300 shrink-0" />
                    <span>Ваши оценки учтены. Измените оценки выше, чтобы переголосовать.</span>
                  </span>
                  {onUnvote && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void onUnvote(poll.id)}
                      className="text-rose-300 hover:text-rose-200 font-medium whitespace-nowrap"
                    >
                      Снять оценки
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2 w-full">
                  {poll.hasVoted && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={resetDraftToSaved}
                      className="min-h-[44px] rounded-xl border border-white/10 px-4 py-2.5 text-xs font-medium text-slate-300 hover:bg-white/5"
                    >
                      Отмена
                    </button>
                  )}
                  <motion.button
                    whileTap={{ scale: 0.98 }}
                    type="button"
                    disabled={Object.keys(ratingDraft).length === 0 || isSubmitting}
                    onClick={() =>
                      void onVote(poll.id, {
                        ratings: Object.entries(ratingDraft).map(([id, score]) => ({
                          optionId: Number(id),
                          score,
                        })),
                      })
                    }
                    className="min-h-[44px] w-full rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-40 sm:w-auto"
                  >
                    {isSubmitting
                      ? 'Сохраняем...'
                      : poll.hasVoted
                        ? 'Сохранить оценки'
                        : 'Отправить оценки'}
                  </motion.button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 6. RANKED TOP-3 */}
      {poll.type === 'ranked' && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-3.5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>Распределите места: 1 место = 3 балла, 2 = 2 балла, 3 = 1 балл</span>
            <span className="font-mono-tabular text-sky-300">
              Выбрано мест: {Object.keys(rankDraft).length} / {maxRankCount}
            </span>
          </div>

          <div className="space-y-2.5">
            {poll.options.map((opt) => {
              const myRank = rankDraft[opt.id] || 0;
              const pts = opt.points ?? 0;
              const pct = opt.percentage ?? 0;
              const isWinner = poll.status === 'ended' && topMetric > 0 && pts === topMetric;

              return (
                <div
                  key={opt.id}
                  className={`relative overflow-hidden rounded-xl border p-3.5 sm:p-4 transition-colors ${
                    myRank > 0
                      ? 'border-sky-400/50 bg-sky-400/[0.06]'
                      : isWinner
                        ? 'border-emerald-400/45 bg-emerald-400/[0.04]'
                        : 'border-white/[0.08] bg-[#0B0F18]'
                  }`}
                >
                  {poll.resultsRevealed && (
                    <motion.span
                      initial={{ scaleX: 0 }}
                      animate={{ scaleX: pct / 100 }}
                      transition={{ duration: 0.45 }}
                      className="pointer-events-none absolute inset-0 origin-left bg-white/[0.05]"
                      aria-hidden="true"
                    />
                  )}

                  <div className="relative z-10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      {opt.imageUrl && (
                        <button
                          type="button"
                          onClick={() => openOptionInLightbox(opt.id)}
                          className="h-12 w-14 shrink-0 overflow-hidden rounded-lg border border-white/10"
                        >
                          <GalleryImage
                            src={opt.imageUrl}
                            alt={opt.label}
                            showFallback={false}
                            className="h-full w-full object-cover"
                          />
                        </button>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular text-xs font-semibold text-sky-400">
                            {opt.displayNumber}
                          </span>
                          <span className="text-sm font-medium text-slate-100 sm:text-base">
                            {opt.label}
                          </span>
                          {isWinner && (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                              <Award className="h-3.5 w-3.5" />
                              1 место в итоге
                            </span>
                          )}
                        </div>
                        {opt.subtitle && <p className="mt-0.5 text-xs text-slate-400">{opt.subtitle}</p>}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end shrink-0">
                      {poll.resultsRevealed && (
                        <span className="font-mono-tabular text-xs text-slate-300">
                          {pts} {formatPointsWord(pts)} ({pct}%)
                        </span>
                      )}

                      <div className="flex items-center gap-1.5">
                        {Array.from({ length: maxRankCount }, (_, i) => i + 1).map((rankNum) => {
                          const active = myRank === rankNum;
                          const rankColors =
                            rankNum === 1
                              ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                              : rankNum === 2
                                ? 'border-slate-300 bg-slate-300/20 text-slate-100'
                                : 'border-orange-400/70 bg-orange-400/20 text-orange-200';
                          return (
                            <button
                              key={rankNum}
                              type="button"
                              disabled={!canVote}
                              onClick={() => setOptionRank(opt.id, rankNum)}
                              className={`font-mono-tabular flex h-9 min-w-[38px] items-center justify-center rounded-lg border px-2 text-xs font-semibold transition-colors ${
                                active
                                  ? rankColors
                                  : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/25 hover:text-slate-200'
                              } disabled:cursor-default`}
                              title={`${rankNum} место`}
                            >
                              {rankNum}м
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {poll.hasVoted && !poll.allowVoteChange && poll.status === 'active' && (
            <div className="flex items-center gap-2 text-xs text-slate-400 pt-1">
              <Check className="h-3.5 w-3.5 text-sky-400" />
              <span>Ваш выбор мест зафиксирован (изменение отключено администратором)</span>
            </div>
          )}

          {canVote && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {poll.hasVoted && !hasDraftChanges ? (
                <div className="flex flex-wrap items-center justify-between gap-3 w-full rounded-xl border border-sky-400/20 bg-sky-400/[0.06] px-4 py-2.5 text-xs text-slate-200">
                  <span className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-sky-300 shrink-0" />
                    <span>Ваш выбор мест учтён. Нажмите на кнопки мест выше, чтобы перераспределить.</span>
                  </span>
                  {onUnvote && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void onUnvote(poll.id)}
                      className="text-rose-300 hover:text-rose-200 font-medium whitespace-nowrap"
                    >
                      Снять голос
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2 w-full">
                  {poll.hasVoted && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={resetDraftToSaved}
                      className="min-h-[44px] rounded-xl border border-white/10 px-4 py-2.5 text-xs font-medium text-slate-300 hover:bg-white/5"
                    >
                      Отмена
                    </button>
                  )}
                  {Object.keys(rankDraft).length === 0 && poll.hasVoted && onUnvote ? (
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void onUnvote(poll.id)}
                      className="min-h-[44px] w-full rounded-xl bg-rose-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-400 disabled:opacity-40 sm:w-auto"
                    >
                      {isSubmitting ? 'Снимаем...' : 'Снять голос'}
                    </motion.button>
                  ) : (
                    <motion.button
                      whileTap={{ scale: 0.98 }}
                      type="button"
                      disabled={Object.keys(rankDraft).length === 0 || isSubmitting}
                      onClick={() =>
                        void onVote(poll.id, {
                          ranks: Object.entries(rankDraft)
                            .map(([id, rank]) => ({ optionId: Number(id), rank }))
                            .sort((a, b) => a.rank - b.rank),
                        })
                      }
                      className="min-h-[44px] w-full rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-40 sm:w-auto"
                    >
                      {isSubmitting
                        ? 'Сохраняем...'
                        : poll.hasVoted
                          ? 'Сохранить места'
                          : 'Подтвердить места'}
                    </motion.button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Lightbox Modal for Images */}
      <AnimatePresence>
        {lightboxIdx !== null && activeLightboxOption && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-3 backdrop-blur-md sm:p-4"
            role="dialog"
            aria-modal="true"
            onClick={() => setLightboxIdx(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0D111A]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3 sm:px-5 sm:py-3.5">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <span className="font-mono-tabular text-sm font-semibold text-sky-400">
                    #{activeLightboxOption.displayNumber}
                  </span>
                  <span className="truncate text-sm font-medium text-slate-100 sm:text-base">
                    {activeLightboxOption.label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setLightboxIdx(null)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Закрыть просмотр"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="relative flex min-h-[240px] flex-1 items-center justify-center bg-black/60 p-2 sm:p-4">
                {activeLightboxOption.imageUrl && (
                  <img
                    src={activeLightboxOption.imageUrl}
                    alt={activeLightboxOption.label}
                    referrerPolicy="no-referrer"
                    className="max-h-[58vh] w-auto max-w-full rounded-lg object-contain sm:max-h-[64vh]"
                  />
                )}

                {lightboxOptions.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxIdx((prev) =>
                          prev !== null ? (prev - 1 + lightboxOptions.length) % lightboxOptions.length : 0
                        )
                      }
                      className="absolute left-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-black/70 text-slate-200 backdrop-blur-sm hover:bg-black/90 sm:left-3"
                      aria-label="Предыдущее фото"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxIdx((prev) =>
                          prev !== null ? (prev + 1) % lightboxOptions.length : 0
                        )
                      }
                      className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-black/70 text-slate-200 backdrop-blur-sm hover:bg-black/90 sm:right-3"
                      aria-label="Следующее фото"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-col gap-3 border-t border-white/[0.08] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
                <div className="min-w-0">
                  {activeLightboxOption.subtitle && (
                    <p className="text-xs text-slate-400">{activeLightboxOption.subtitle}</p>
                  )}
                  {poll.resultsRevealed && (
                    <p className="font-mono-tabular mt-0.5 text-xs text-slate-300">
                      {activeLightboxOption.voteCount ?? 0}{' '}
                      {formatVotesWord(activeLightboxOption.voteCount ?? 0)} ·{' '}
                      {activeLightboxOption.percentage ?? 0}%
                    </p>
                  )}
                </div>

                {(poll.type === 'photo_gallery' || poll.type === 'battle') && (
                  <motion.button
                    whileTap={canVote ? { scale: 0.97 } : undefined}
                    type="button"
                    disabled={!canVote}
                    onClick={() => handleSingleChoiceClick(activeLightboxOption.id)}
                    className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap sm:w-auto sm:shrink-0 ${
                      poll.userVoteOptionId === activeLightboxOption.id
                        ? 'border border-sky-400/60 bg-sky-400/15 text-sky-200'
                        : 'bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-40'
                    }`}
                  >
                    {poll.userVoteOptionId === activeLightboxOption.id ? (
                      <>
                        <Check className="h-4 w-4" />
                        <span>Ваш выбор</span>
                      </>
                    ) : (
                      <span>Выбрать вариант #{activeLightboxOption.displayNumber}</span>
                    )}
                  </motion.button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
