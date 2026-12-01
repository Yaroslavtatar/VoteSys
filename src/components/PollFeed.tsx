import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronLeft, ChevronRight, Image as ImageIcon, Maximize2, X } from 'lucide-react';
import type { PollDTO, PollOptionDTO } from '../types';
import { thumbUrl } from '../lib/media';

interface PollFeedProps {
  polls: PollDTO[];
  filter: 'all' | 'photo_gallery' | 'standard';
  votingOptionId: number | null;
  onVote: (pollId: number, optionId: number) => Promise<void>;
}

interface LightboxState {
  poll: PollDTO;
  optionIndex: number;
}

function formatVotesWord(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'голос';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'голоса';
  return 'голосов';
}

function GalleryImage({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  // Сначала пробуем лёгкую миниатюру; если её нет — откатываемся на оригинал
  const [useOriginal, setUseOriginal] = useState(false);
  const thumb = thumbUrl(src);

  if (!src || failed) {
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
      className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
      loading="lazy"
      decoding="async"
    />
  );
}

export function PollFeed({ polls, filter, votingOptionId, onVote }: PollFeedProps) {
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  const visiblePolls = polls.filter((p) => (filter === 'all' ? true : p.type === filter));

  const activeLightboxPoll = lightbox
    ? polls.find((p) => p.id === lightbox.poll.id) || lightbox.poll
    : null;
  const activeLightboxOption: PollOptionDTO | null =
    lightbox && activeLightboxPoll
      ? activeLightboxPoll.options[lightbox.optionIndex] || null
      : null;

  useEffect(() => {
    if (!lightbox || !activeLightboxPoll) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightbox(null);
      } else if (e.key === 'ArrowRight') {
        setLightbox((prev) =>
          prev
            ? {
                ...prev,
                optionIndex: (prev.optionIndex + 1) % activeLightboxPoll.options.length,
              }
            : null
        );
      } else if (e.key === 'ArrowLeft') {
        setLightbox((prev) =>
          prev
            ? {
                ...prev,
                optionIndex:
                  (prev.optionIndex - 1 + activeLightboxPoll.options.length) %
                  activeLightboxPoll.options.length,
              }
            : null
        );
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [lightbox, activeLightboxPoll]);

  if (visiblePolls.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="mx-auto max-w-3xl rounded-2xl border border-white/[0.08] bg-[#111520]/80 px-5 py-14 text-center sm:px-6 sm:py-16"
      >
        <p className="font-display text-lg font-medium text-slate-200">
          В этой категории пока нет активных голосований
        </p>
        <p className="mt-2 text-sm text-slate-400">
          Новые опросы и фото-галереи появятся здесь сразу после публикации.
        </p>
      </motion.div>
    );
  }

  return (
    <div className="space-y-10 sm:space-y-14">
      {visiblePolls.map((poll, pollIdx) => {
        const isLocked = poll.hasVoted && !poll.allowVoteChange;

        return (
          <motion.section
            key={poll.id}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.35,
              delay: Math.min(pollIdx * 0.08, 0.24),
              ease: [0.16, 1, 0.3, 1],
            }}
            className="space-y-5 sm:space-y-6"
          >
            <div className="border-b border-white/[0.08] pb-4 sm:pb-5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                <span>{poll.type === 'photo_gallery' ? 'Фото-галерея' : 'Опрос'}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{poll.options.length} вариантов</span>
                <span aria-hidden="true">·</span>
                <span>
                  {poll.hasVoted
                    ? `Всего: ${poll.totalVotes} ${formatVotesWord(poll.totalVotes)}`
                    : 'Результаты откроются после выбора'}
                </span>
                {poll.allowVoteChange && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Выбор можно изменить</span>
                  </>
                )}
              </div>

              <h2 className="font-display mt-2 text-xl font-semibold tracking-tight text-slate-50 sm:text-3xl [text-wrap:balance]">
                {poll.title}
              </h2>

              {poll.description && (
                <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400 sm:text-base">
                  {poll.description}
                </p>
              )}
            </div>

            {poll.type === 'photo_gallery' ? (
              <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2">
                {poll.options.map((opt, idx) => {
                  const isSelected = poll.userVoteOptionId === opt.id;
                  const isBusy = votingOptionId === opt.id;
                  const pct = opt.percentage ?? 0;
                  const count = opt.voteCount ?? 0;

                  return (
                    <motion.article
                      key={opt.id}
                      initial={{ opacity: 0, y: 16 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.32,
                        delay: Math.min(idx * 0.05, 0.25),
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      whileHover={{ y: -2 }}
                      className={`group flex flex-col overflow-hidden rounded-2xl border bg-[#111520] transition-colors duration-150 ${
                        isSelected
                          ? 'border-sky-400/55 shadow-[0_0_24px_rgba(56,189,248,0.08)]'
                          : 'border-white/[0.08] hover:border-white/[0.18]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setLightbox({ poll, optionIndex: idx })}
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
                          <div className="flex items-baseline gap-2.5">
                            <span className="font-mono-tabular text-sm font-semibold text-sky-400">
                              {opt.displayNumber}
                            </span>
                            <h3 className="text-sm font-medium text-slate-100 leading-snug sm:text-base">
                              {opt.label}
                            </h3>
                          </div>
                          {opt.subtitle && (
                            <p className="pl-6 text-xs leading-relaxed text-slate-400">
                              {opt.subtitle}
                            </p>
                          )}
                        </div>

                        <motion.button
                          whileTap={isLocked || isBusy ? undefined : { scale: 0.985 }}
                          type="button"
                          disabled={isLocked || isBusy}
                          onClick={() => void onVote(poll.id, opt.id)}
                          className={`relative flex min-h-[48px] w-full items-center justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-4 ${
                            isSelected
                              ? 'border-sky-400/60 bg-sky-400/10 text-sky-100'
                              : isLocked
                                ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-400'
                                : 'cursor-pointer border-white/[0.1] bg-white/[0.03] text-slate-200 hover:border-sky-400/40 hover:bg-sky-400/[0.07]'
                          }`}
                        >
                          {poll.hasVoted && (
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
                            {isSelected && (
                              <motion.span
                                initial={{ scale: 0.6, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                transition={{ duration: 0.2 }}
                                className="inline-flex"
                              >
                                <Check className="h-4 w-4 shrink-0 text-sky-300" />
                              </motion.span>
                            )}
                            <span className="truncate">
                              {isBusy
                                ? 'Сохраняем...'
                                : isSelected
                                  ? 'Ваш выбор'
                                  : `Выбрать #${opt.displayNumber}`}
                            </span>
                          </span>

                          {poll.hasVoted && (
                            <span className="font-mono-tabular relative z-10 flex shrink-0 items-center gap-2 text-xs">
                              <span className="text-slate-400">
                                {count} {formatVotesWord(count)}
                              </span>
                              <span
                                className={
                                  isSelected
                                    ? 'font-semibold text-sky-200'
                                    : 'font-semibold text-slate-200'
                                }
                              >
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
            ) : (
              <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-3.5 sm:p-6">
                <div className="space-y-2.5 sm:space-y-3">
                  {poll.options.map((opt, idx) => {
                    const isSelected = poll.userVoteOptionId === opt.id;
                    const isBusy = votingOptionId === opt.id;
                    const pct = opt.percentage ?? 0;
                    const count = opt.voteCount ?? 0;

                    return (
                      <motion.button
                        key={opt.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.28,
                          delay: Math.min(idx * 0.04, 0.2),
                          ease: [0.16, 1, 0.3, 1],
                        }}
                        whileTap={isLocked || isBusy ? undefined : { scale: 0.99 }}
                        type="button"
                        disabled={isLocked || isBusy}
                        onClick={() => void onVote(poll.id, opt.id)}
                        className={`relative flex min-h-[54px] w-full items-center justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-3 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:gap-4 sm:px-4 ${
                          isSelected
                            ? 'border-sky-400/60 bg-sky-400/10 text-slate-50'
                            : isLocked
                              ? 'cursor-default border-white/[0.06] bg-white/[0.02] text-slate-300'
                              : 'cursor-pointer border-white/[0.08] bg-white/[0.02] text-slate-100 hover:border-sky-400/40 hover:bg-sky-400/[0.06]'
                        }`}
                      >
                        {poll.hasVoted && (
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

                        <div className="relative z-10 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <span className="font-mono-tabular shrink-0 text-xs font-medium text-sky-400">
                              {opt.displayNumber.padStart(2, '0')}
                            </span>
                            <span className="text-sm font-medium sm:text-base">{opt.label}</span>
                            {isSelected && (
                              <motion.span
                                initial={{ scale: 0.7, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-sky-300"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>Ваш выбор</span>
                              </motion.span>
                            )}
                          </div>
                          {opt.subtitle && (
                            <p className="mt-0.5 pl-6 text-xs text-slate-400 sm:pl-7">
                              {opt.subtitle}
                            </p>
                          )}
                        </div>

                        {poll.hasVoted && (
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
          </motion.section>
        );
      })}

      <AnimatePresence>
        {lightbox && activeLightboxPoll && activeLightboxOption && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-3 backdrop-blur-md sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Просмотр варианта ${activeLightboxOption.displayNumber}`}
            onClick={() => setLightbox(null)}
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
                  onClick={() => setLightbox(null)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  aria-label="Закрыть просмотр"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="relative flex min-h-[240px] flex-1 items-center justify-center bg-black/60 p-2 sm:p-4">
                {activeLightboxOption.imageUrl ? (
                  <img
                    src={activeLightboxOption.imageUrl}
                    alt={activeLightboxOption.label}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="max-h-[58vh] w-auto max-w-full rounded-lg object-contain sm:max-h-[64vh]"
                  />
                ) : (
                  <div className="py-20 text-sm text-slate-400">Изображение отсутствует</div>
                )}

                {activeLightboxPoll.options.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setLightbox((prev) =>
                          prev
                            ? {
                                ...prev,
                                optionIndex:
                                  (prev.optionIndex - 1 + activeLightboxPoll.options.length) %
                                  activeLightboxPoll.options.length,
                              }
                            : null
                        )
                      }
                      className="absolute left-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-black/70 text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90 sm:left-3"
                      aria-label="Предыдущее фото"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setLightbox((prev) =>
                          prev
                            ? {
                                ...prev,
                                optionIndex:
                                  (prev.optionIndex + 1) % activeLightboxPoll.options.length,
                              }
                            : null
                        )
                      }
                      className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-black/70 text-slate-200 backdrop-blur-sm transition-colors hover:bg-black/90 sm:right-3"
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
                  {activeLightboxPoll.hasVoted && (
                    <p className="font-mono-tabular mt-0.5 text-xs text-slate-300">
                      {activeLightboxOption.voteCount ?? 0}{' '}
                      {formatVotesWord(activeLightboxOption.voteCount ?? 0)} ·{' '}
                      {activeLightboxOption.percentage ?? 0}%
                    </p>
                  )}
                </div>

                <motion.button
                  whileTap={{ scale: 0.97 }}
                  type="button"
                  disabled={
                    (activeLightboxPoll.hasVoted && !activeLightboxPoll.allowVoteChange) ||
                    votingOptionId === activeLightboxOption.id
                  }
                  onClick={() => void onVote(activeLightboxPoll.id, activeLightboxOption.id)}
                  className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap sm:w-auto sm:shrink-0 ${
                    activeLightboxPoll.userVoteOptionId === activeLightboxOption.id
                      ? 'border border-sky-400/60 bg-sky-400/15 text-sky-200'
                      : 'bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50'
                  }`}
                >
                  {activeLightboxPoll.userVoteOptionId === activeLightboxOption.id ? (
                    <>
                      <Check className="h-4 w-4" />
                      <span>Ваш выбор</span>
                    </>
                  ) : (
                    <span>Выбрать вариант #{activeLightboxOption.displayNumber}</span>
                  )}
                </motion.button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
