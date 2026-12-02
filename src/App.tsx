import { useCallback, useEffect, useState } from 'react';
import { MotionConfig, motion } from 'motion/react';
import { AlertCircle, ArrowLeft, LogOut } from 'lucide-react';
import { apiFetch } from './lib/api';
import { BackgroundMusicPlayer } from './components/BackgroundMusicPlayer';
import { TelegramAuthGate } from './components/TelegramAuthGate';
import { PollFeed } from './components/PollFeed';
import { PollCard, type VotePayload } from './components/PollCard';
import { AdminPanel } from './components/AdminPanel';
import type { MusicSettingsDTO, PollDTO, PollType, PublicConfigDTO, TelegramUser } from './types';

function isAdminPath(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '');
  return clean === '/panel' || clean === '/admin';
}

function getPollSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/p\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

const FILTER_TABS: Array<{ id: 'all' | PollType; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'photo_gallery', label: 'Фото-галереи' },
  { id: 'battle', label: 'Баттлы' },
  { id: 'standard', label: 'Опросы' },
  { id: 'multiple_choice', label: 'Множественный' },
  { id: 'rating', label: 'Рейтинг' },
  { id: 'ranked', label: 'Топ-3' },
];

export default function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [publicConfig, setPublicConfig] = useState<PublicConfigDTO | null>(null);
  const [user, setUser] = useState<TelegramUser | null>(null);
  const [polls, setPolls] = useState<PollDTO[]>([]);
  const [singlePoll, setSinglePoll] = useState<PollDTO | null>(null);
  const [singlePollError, setSinglePollError] = useState<string | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingPolls, setLoadingPolls] = useState(false);
  const [filter, setFilter] = useState<'all' | PollType>('all');
  const [submittingPollId, setSubmittingPollId] = useState<number | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
      setPathname(nextPath);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const [cfg, me] = await Promise.all([
        apiFetch<PublicConfigDTO>('/api/config/public'),
        apiFetch<{ user: TelegramUser | null }>('/api/auth/me'),
      ]);
      setPublicConfig(cfg);
      setUser(me.user);
    } catch {
      // ignore transient boot error
    } finally {
      setLoadingInit(false);
    }
  }, []);

  const loadPolls = useCallback(async () => {
    setLoadingPolls(true);
    try {
      const res = await apiFetch<{ polls: PollDTO[] }>('/api/polls');
      setPolls(res.polls);
    } catch {
      setPolls([]);
    } finally {
      setLoadingPolls(false);
    }
  }, []);

  const loadSinglePoll = useCallback(async (slug: string) => {
    setLoadingPolls(true);
    setSinglePollError(null);
    setSinglePoll(null);
    try {
      const res = await apiFetch<{ poll: PollDTO }>(`/api/polls/s/${encodeURIComponent(slug)}`);
      setSinglePoll(res.poll);
    } catch (err: unknown) {
      setSinglePollError(err instanceof Error ? err.message : 'Опрос не найден');
    } finally {
      setLoadingPolls(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const adminRoute = isAdminPath(pathname);
  const pollSlug = getPollSlugFromPath(pathname);

  useEffect(() => {
    if (!user || adminRoute) return;
    if (pollSlug) {
      void loadSinglePoll(pollSlug);
    } else {
      void loadPolls();
    }
  }, [user, adminRoute, pollSlug, loadPolls, loadSinglePoll]);

  const handleAuthenticated = useCallback((tgUser: TelegramUser) => {
    setUser(tgUser);
  }, []);

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setPolls([]);
    setSinglePoll(null);
  };

  const handleVote = async (pollId: number, payload: VotePayload) => {
    setVoteError(null);
    setSubmittingPollId(pollId);
    try {
      const res = await apiFetch<{ poll: PollDTO }>(`/api/polls/${pollId}/vote`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.poll) {
        setPolls((prev) => prev.map((p) => (p.id === pollId ? res.poll : p)));
        setSinglePoll((prev) => (prev && prev.id === pollId ? res.poll : prev));
      }
    } catch (err: unknown) {
      setVoteError(err instanceof Error ? err.message : 'Не удалось сохранить голос');
    } finally {
      setSubmittingPollId(null);
    }
  };

  const handleUnvote = async (pollId: number) => {
    setVoteError(null);
    setSubmittingPollId(pollId);
    try {
      const res = await apiFetch<{ poll: PollDTO }>(`/api/polls/${pollId}/vote`, {
        method: 'DELETE',
      });
      if (res.poll) {
        setPolls((prev) => prev.map((p) => (p.id === pollId ? res.poll : p)));
        setSinglePoll((prev) => (prev && prev.id === pollId ? res.poll : prev));
      }
    } catch (err: unknown) {
      setVoteError(err instanceof Error ? err.message : 'Не удалось снять голос');
    } finally {
      setSubmittingPollId(null);
    }
  };

  const handleExitAdmin = () => {
    navigateTo('/');
    void loadBootstrap();
  };

  const handleMusicUpdated = (nextMusic: MusicSettingsDTO) => {
    setPublicConfig((prev) => (prev ? { ...prev, music: nextMusic } : prev));
  };

  const hasActiveMusic =
    Boolean(publicConfig?.music.enabled) &&
    Boolean(publicConfig?.music.tracks.some((t) => t.isActive));
  const showWelcomeGate = !loadingInit && !adminRoute && !welcomeDismissed && hasActiveMusic;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col">
        {/* 3-Zone Top Bar */}
        <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#07080D]/85 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:gap-8 sm:px-6 sm:py-4">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                if (adminRoute) {
                  handleExitAdmin();
                } else {
                  setFilter('all');
                  navigateTo('/');
                }
              }}
              className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
            >
              PulseVote
            </a>

            {!adminRoute && user && !pollSlug ? (
              <nav
                className="hidden lg:flex items-center gap-5 text-sm font-medium"
                aria-label="Фильтр голосований"
              >
                {FILTER_TABS.slice(0, 5).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 ${
                      filter === item.id
                        ? 'border-sky-400 text-slate-50'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </nav>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2.5 shrink-0 sm:gap-3">
              {user ? (
                <div className="flex items-center gap-2.5 sm:gap-3">
                  <span className="max-w-[115px] truncate text-xs font-medium text-slate-300 sm:max-w-[180px]">
                    {user.username ? `@${user.username}` : user.firstName}
                  </span>
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    type="button"
                    onClick={() => void handleLogout()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] whitespace-nowrap shrink-0 sm:px-3"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Выйти</span>
                  </motion.button>
                </div>
              ) : (
                <span className="text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
                  Telegram вход
                </span>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1">
          {loadingInit || !publicConfig ? (
            <div className="mx-auto flex min-h-[60vh] max-w-4xl items-center justify-center px-4">
              <div className="flex items-center gap-3 text-sm text-slate-400">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                <span>Загрузка платформы...</span>
              </div>
            </div>
          ) : adminRoute ? (
            <AdminPanel
              publicConfig={publicConfig}
              onExitAdmin={handleExitAdmin}
              onMusicUpdated={handleMusicUpdated}
              onTelegramAuthChange={loadBootstrap}
            />
          ) : !user ? (
            <div className="pb-32">
              <TelegramAuthGate config={publicConfig} onAuthenticated={handleAuthenticated} />
            </div>
          ) : pollSlug ? (
            <div className="mx-auto max-w-5xl px-4 py-6 pb-36 sm:px-6 sm:py-10 sm:pb-32">
              <button
                type="button"
                onClick={() => navigateTo('/')}
                className="mb-6 inline-flex min-h-[38px] items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-slate-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Все голосования</span>
              </button>

              {voteError && (
                <div className="mb-6 flex items-center gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
                  <span>{voteError}</span>
                </div>
              )}

              {loadingPolls ? (
                <div className="flex min-h-[40vh] items-center justify-center">
                  <div className="flex items-center gap-3 text-sm text-slate-400">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                    <span>Загружаем голосование...</span>
                  </div>
                </div>
              ) : singlePollError || !singlePoll ? (
                <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-8 text-center">
                  <p className="font-display text-lg font-medium text-slate-200">
                    {singlePollError || 'Голосование не найдено'}
                  </p>
                  <button
                    type="button"
                    onClick={() => navigateTo('/')}
                    className="mt-4 rounded-xl bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    Перейти к общей ленте
                  </button>
                </div>
              ) : (
                <PollCard
                  poll={singlePoll}
                  isSubmitting={submittingPollId === singlePoll.id}
                  showDedicatedLink={false}
                  onVote={handleVote}
                  onUnvote={handleUnvote}
                />
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-6xl px-4 py-6 pb-36 sm:px-6 sm:py-10 sm:pb-32">
              {/* Filter Bar (All formats) */}
              <div className="mb-7 flex items-center gap-2 overflow-x-auto pb-1">
                {FILTER_TABS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      filter === item.id
                        ? 'border border-sky-400/45 bg-sky-400/15 text-sky-200'
                        : 'border border-white/[0.06] bg-white/[0.03] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {voteError && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-6 flex items-center gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
                  <span>{voteError}</span>
                </motion.div>
              )}

              {loadingPolls ? (
                <div className="flex min-h-[40vh] items-center justify-center">
                  <div className="flex items-center gap-3 text-sm text-slate-400">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                    <span>Загружаем голосования...</span>
                  </div>
                </div>
              ) : (
                <PollFeed
                  polls={polls}
                  filter={filter}
                  submittingPollId={submittingPollId}
                  onOpenPage={(slug) => navigateTo(`/p/${slug}`)}
                  onVote={handleVote}
                  onUnvote={handleUnvote}
                />
              )}
            </div>
          )}
        </main>

        <footer className="border-t border-white/[0.06] py-6 pb-32 text-center text-xs text-slate-500 sm:pb-28">
          <span>PulseVote · Голосования с подтверждением Telegram ID</span>
        </footer>

        {publicConfig && (
          <BackgroundMusicPlayer
            settings={publicConfig.music}
            showWelcomeGate={showWelcomeGate}
            onDismissWelcome={() => setWelcomeDismissed(true)}
          />
        )}
      </div>
    </MotionConfig>
  );
}
