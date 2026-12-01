import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Download,
  Edit3,
  ImagePlus,
  Lock,
  Music,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { thumbUrl } from '../lib/media';
import { TelegramAuthGate } from './TelegramAuthGate';
import type {
  AdminStatusDTO,
  AdminVoteAuditRow,
  MusicSettingsDTO,
  MusicTrackDTO,
  PollDTO,
  PollType,
  PublicConfigDTO,
} from '../types';

interface AdminPanelProps {
  publicConfig: PublicConfigDTO;
  onExitAdmin: () => void;
  onMusicUpdated: (music: MusicSettingsDTO) => void;
  onTelegramAuthChange: () => Promise<void>;
}

interface DraftOption {
  id?: number;
  displayNumber: string;
  label: string;
  subtitle: string;
  imageUrl: string;
}

type AdminTab = 'polls' | 'audit' | 'music';

export function AdminPanel({
  publicConfig,
  onExitAdmin,
  onMusicUpdated,
  onTelegramAuthChange,
}: AdminPanelProps) {
  const [status, setStatus] = useState<AdminStatusDTO | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [ownerTelegramIdInput, setOwnerTelegramIdInput] = useState('');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('polls');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Polls state
  const [polls, setPolls] = useState<PollDTO[]>([]);
  const [editingPollId, setEditingPollId] = useState<number | null>(null);
  const [showPollForm, setShowPollForm] = useState(false);
  const [pollTitle, setPollTitle] = useState('');
  const [pollDesc, setPollDesc] = useState('');
  const [pollType, setPollType] = useState<PollType>('photo_gallery');
  const [pollAllowChange, setPollAllowChange] = useState(true);
  const [pollIsActive, setPollIsActive] = useState(true);
  const [draftOptions, setDraftOptions] = useState<DraftOption[]>([
    { displayNumber: '1', label: '', subtitle: '', imageUrl: '' },
    { displayNumber: '2', label: '', subtitle: '', imageUrl: '' },
  ]);
  const [savingPoll, setSavingPoll] = useState(false);
  const [uploadingBatch, setUploadingBatch] = useState(false);
  const [confirmDeletePollId, setConfirmDeletePollId] = useState<number | null>(null);

  // Audit state
  const [auditRows, setAuditRows] = useState<AdminVoteAuditRow[]>([]);
  const [auditPollFilter, setAuditPollFilter] = useState<string>('all');
  const [auditSearch, setAuditSearch] = useState('');
  const [confirmDeleteVoteId, setConfirmDeleteVoteId] = useState<number | null>(null);

  // Music state
  const [music, setMusic] = useState<MusicSettingsDTO>(publicConfig.music);
  const [trackTitle, setTrackTitle] = useState('');
  const [trackArtist, setTrackArtist] = useState('');
  const [trackUrl, setTrackUrl] = useState('');
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [savingMusicSettings, setSavingMusicSettings] = useState(false);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const s = await apiFetch<AdminStatusDTO>('/api/admin/status');
      setStatus(s);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Не удалось проверить статус админки');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadAdminData = useCallback(async () => {
    try {
      const [pollsRes, auditRes, musicRes] = await Promise.all([
        apiFetch<{ polls: PollDTO[] }>('/api/admin/polls'),
        apiFetch<{ rows: AdminVoteAuditRow[] }>('/api/admin/audit'),
        apiFetch<{ music: MusicSettingsDTO }>('/api/admin/music'),
      ]);
      setPolls(pollsRes.polls);
      setAuditRows(auditRes.rows);
      setMusic(musicRes.music);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка загрузки данных админки');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (status?.authenticated) {
      void loadAdminData();
    }
  }, [status?.authenticated, loadAdminData]);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      await apiFetch('/api/admin/setup', {
        method: 'POST',
        body: JSON.stringify({
          password: passwordInput,
          ownerTelegramId: ownerTelegramIdInput.trim() || undefined,
        }),
      });
      setPasswordInput('');
      await loadStatus();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Ошибка первичной настройки');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      await apiFetch('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ password: passwordInput }),
      });
      setPasswordInput('');
      await loadStatus();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Ошибка входа');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleAdminLogout = async () => {
    await apiFetch('/api/admin/logout', { method: 'POST' });
    await loadStatus();
  };

  const openCreatePollForm = () => {
    setEditingPollId(null);
    setPollTitle('');
    setPollDesc('');
    setPollType('photo_gallery');
    setPollAllowChange(true);
    setPollIsActive(true);
    setDraftOptions([
      { displayNumber: '1', label: '', subtitle: '', imageUrl: '' },
      { displayNumber: '2', label: '', subtitle: '', imageUrl: '' },
    ]);
    setShowPollForm(true);
  };

  const openEditPollForm = (poll: PollDTO) => {
    setEditingPollId(poll.id);
    setPollTitle(poll.title);
    setPollDesc(poll.description || '');
    setPollType(poll.type);
    setPollAllowChange(poll.allowVoteChange);
    setPollIsActive(poll.isActive);
    setDraftOptions(
      poll.options.map((o) => ({
        id: o.id,
        displayNumber: o.displayNumber,
        label: o.label,
        subtitle: o.subtitle || '',
        imageUrl: o.imageUrl || '',
      }))
    );
    setShowPollForm(true);
  };

  const handleBatchPhotoUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingBatch(true);
    try {
      const uploadedItems: DraftOption[] = [];
      const currentNonEmpty = draftOptions.filter((o) => o.label.trim() || o.imageUrl.trim());
      let nextNum = currentNonEmpty.length + 1;

      for (const file of Array.from(files)) {
        const url = await uploadMediaFile('/api/admin/upload/image', file);
        const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        uploadedItems.push({
          displayNumber: String(nextNum),
          label: cleanName || `Участник #${nextNum}`,
          subtitle: '',
          imageUrl: url,
        });
        nextNum += 1;
      }

      setDraftOptions([...currentNonEmpty, ...uploadedItems]);
      showToast('ok', `Загружено фото: ${uploadedItems.length}`);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка загрузки изображений');
    } finally {
      setUploadingBatch(false);
    }
  };

  const handleSingleImageUpload = async (idx: number, file: File | null) => {
    if (!file) return;
    try {
      const url = await uploadMediaFile('/api/admin/upload/image', file);
      setDraftOptions((prev) =>
        prev.map((opt, i) => (i === idx ? { ...opt, imageUrl: url } : opt))
      );
      showToast('ok', 'Изображение загружено');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Не удалось загрузить фото');
    }
  };

  const handleSavePoll = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPoll(true);
    try {
      const payload = {
        title: pollTitle,
        description: pollDesc,
        type: pollType,
        allowVoteChange: pollAllowChange,
        isActive: pollIsActive,
        options: draftOptions.map((o, idx) => ({
          id: o.id,
          displayNumber: o.displayNumber.trim() || String(idx + 1),
          label: o.label.trim(),
          subtitle: o.subtitle.trim() || null,
          imageUrl: pollType === 'photo_gallery' ? o.imageUrl.trim() || null : null,
        })),
      };

      if (editingPollId) {
        await apiFetch(`/api/admin/polls/${editingPollId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast('ok', 'Опрос обновлён');
      } else {
        await apiFetch('/api/admin/polls', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('ok', 'Опрос создан и добавлен в ленту');
      }
      setShowPollForm(false);
      await loadAdminData();
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка сохранения опроса');
    } finally {
      setSavingPoll(false);
    }
  };

  const handleTogglePollActive = async (poll: PollDTO) => {
    try {
      await apiFetch(`/api/admin/polls/${poll.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !poll.isActive }),
      });
      await loadAdminData();
      showToast('ok', poll.isActive ? 'Опрос закрыт' : 'Опрос открыт');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка обновления статуса');
    }
  };

  const handleDeletePoll = async (pollId: number) => {
    try {
      await apiFetch(`/api/admin/polls/${pollId}`, { method: 'DELETE' });
      setConfirmDeletePollId(null);
      await loadAdminData();
      showToast('ok', 'Опрос удалён');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка удаления опроса');
    }
  };

  const handleAnnulVote = async (voteId: number) => {
    try {
      await apiFetch(`/api/admin/audit/${voteId}`, { method: 'DELETE' });
      setConfirmDeleteVoteId(null);
      await loadAdminData();
      showToast('ok', 'Голос аннулирован');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Не удалось удалить голос');
    }
  };

  const handleSaveMusicSettings = async (next: Partial<MusicSettingsDTO>) => {
    setSavingMusicSettings(true);
    try {
      const merged = {
        enabled: next.enabled ?? music.enabled,
        autoplay: next.autoplay ?? music.autoplay,
        loop: next.loop ?? music.loop,
        volume: next.volume ?? music.volume,
      };
      const res = await apiFetch<{ music: MusicSettingsDTO }>('/api/admin/music/settings', {
        method: 'PUT',
        body: JSON.stringify(merged),
      });
      setMusic(res.music);
      onMusicUpdated(res.music);
      showToast('ok', 'Настройки музыки сохранены');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка сохранения настроек музыки');
    } finally {
      setSavingMusicSettings(false);
    }
  };

  const handleUploadAudioFile = async (file: File | null) => {
    if (!file) return;
    setUploadingAudio(true);
    try {
      const url = await uploadMediaFile('/api/admin/upload/audio', file);
      setTrackUrl(url);
      if (!trackTitle.trim()) {
        setTrackTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
      }
      showToast('ok', 'Аудиофайл загружен, нажмите «Добавить трек»');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка загрузки аудио');
    } finally {
      setUploadingAudio(false);
    }
  };

  const handleAddTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ music: MusicSettingsDTO }>('/api/admin/music/tracks', {
        method: 'POST',
        body: JSON.stringify({
          title: trackTitle,
          artist: trackArtist || null,
          audioUrl: trackUrl,
        }),
      });
      setMusic(res.music);
      onMusicUpdated(res.music);
      setTrackTitle('');
      setTrackArtist('');
      setTrackUrl('');
      showToast('ok', 'Трек добавлен в плейлист');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка добавления трека');
    }
  };

  const handleToggleTrack = async (track: MusicTrackDTO) => {
    try {
      const res = await apiFetch<{ music: MusicSettingsDTO }>(`/api/admin/music/tracks/${track.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !track.isActive }),
      });
      setMusic(res.music);
      onMusicUpdated(res.music);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка обновления трека');
    }
  };

  const handleMoveTrack = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= music.tracks.length) return;
    const current = music.tracks[index];
    const swapWith = music.tracks[targetIdx];
    try {
      await apiFetch(`/api/admin/music/tracks/${current.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ sortOrder: targetIdx }),
      });
      const res = await apiFetch<{ music: MusicSettingsDTO }>(`/api/admin/music/tracks/${swapWith.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ sortOrder: index }),
      });
      setMusic(res.music);
      onMusicUpdated(res.music);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка сортировки');
    }
  };

  const handleDeleteTrack = async (id: number) => {
    try {
      const res = await apiFetch<{ music: MusicSettingsDTO }>(`/api/admin/music/tracks/${id}`, {
        method: 'DELETE',
      });
      setMusic(res.music);
      onMusicUpdated(res.music);
      showToast('ok', 'Трек удалён');
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка удаления трека');
    }
  };

  const filteredAuditRows = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditRows.filter((r) => {
      if (auditPollFilter !== 'all' && String(r.pollId) !== auditPollFilter) return false;
      if (!q) return true;
      return (
        r.telegramId.toLowerCase().includes(q) ||
        (r.username || '').toLowerCase().includes(q) ||
        r.firstName.toLowerCase().includes(q) ||
        (r.lastName || '').toLowerCase().includes(q) ||
        r.optionLabel.toLowerCase().includes(q) ||
        r.pollTitle.toLowerCase().includes(q)
      );
    });
  }, [auditRows, auditPollFilter, auditSearch]);

  const selectedPollForSummary =
    auditPollFilter !== 'all' ? polls.find((p) => String(p.id) === auditPollFilter) || null : null;

  if (loadingStatus) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-4xl items-center justify-center px-4">
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
          <span>Проверяем доступ к панели управления...</span>
        </div>
      </div>
    );
  }

  // Unauthenticated admin gate
  if (!status?.authenticated) {
    const requiresTelegramFirst =
      (status?.envAdminIdsConfigured ||
        (status?.telegramBotConfigured && Boolean(status?.claimedAdminTelegramId))) &&
      !status?.telegramAllowedForAdmin;

    return (
      <div className="mx-auto max-w-xl px-4 py-12">
        <button
          type="button"
          onClick={onExitAdmin}
          className="mb-6 inline-flex items-center gap-2 text-sm text-slate-400 transition-colors hover:text-slate-100"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Вернуться к голосованиям</span>
        </button>

        {requiresTelegramFirst ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-400/20 bg-amber-500/10 p-4 text-sm text-amber-200">
              Для входа в админку сначала авторизуйтесь через Telegram аккаунтом администратора.
            </div>
            {!status?.telegramUser && (
              <TelegramAuthGate
                config={publicConfig}
                onAuthenticated={async () => {
                  await onTelegramAuthChange();
                  await loadStatus();
                }}
              />
            )}
            {status?.telegramUser && !status.telegramAllowedForAdmin && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">
                Текущий аккаунт ({status.telegramUser.firstName}, ID: {status.telegramUser.telegramId}) не имеет прав администратора.
              </div>
            )}
          </div>
        ) : status?.needsPasswordSetup ? (
          <form
            onSubmit={(e) => void handleSetupSubmit(e)}
            className="rounded-2xl border border-white/[0.08] bg-[#111520] p-7 sm:p-9 shadow-2xl"
          >
            <div className="mb-4 flex items-center gap-2 text-xs font-medium text-sky-300">
              <Lock className="h-4 w-4" />
              <span>Первичная настройка скрытой админки</span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-slate-50">
              Задайте пароль администратора
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Переменная окружения <code className="font-mono text-slate-300">ADMIN_PASSWORD</code> не задана. Установите пароль один раз — он будет сохранён в зашифрованном виде.
            </p>

            <div className="mt-6 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Пароль администратора (минимум 6 символов)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                  placeholder="••••••••"
                />
              </div>

              {!status.telegramUser && !status.envAdminIdsConfigured && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Telegram ID владельца (опционально)
                  </label>
                  <input
                    type="text"
                    value={ownerTelegramIdInput}
                    onChange={(e) => setOwnerTelegramIdInput(e.target.value)}
                    className="font-mono-tabular w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                    placeholder="Например, 123456789"
                  />
                </div>
              )}

              {authError && (
                <p className="text-sm text-rose-300">{authError}</p>
              )}

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
              >
                {submittingAuth ? 'Сохраняем...' : 'Создать пароль и войти'}
              </button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={(e) => void handleLoginSubmit(e)}
            className="rounded-2xl border border-white/[0.08] bg-[#111520] p-7 sm:p-9 shadow-2xl"
          >
            <div className="mb-4 flex items-center gap-2 text-xs font-medium text-sky-300">
              <Lock className="h-4 w-4" />
              <span>Закрытая зона</span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-slate-50">
              Вход в панель управления
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Введите пароль администратора для доступа к загрузке опросов, сверке голосов и настройке музыки.
            </p>

            <div className="mt-6 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Пароль</label>
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                  placeholder="Введите пароль"
                />
              </div>

              {authError && <p className="text-sm text-rose-300">{authError}</p>}

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
              >
                {submittingAuth ? 'Проверяем...' : 'Войти в админку'}
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 pb-24">
      {/* Admin Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-6">
        <div>
          <p className="text-xs font-medium text-sky-400">Скрытая панель управления</p>
          <h1 className="font-display mt-1 text-2xl font-semibold tracking-tight text-slate-50">
            Опросы, сверка и музыка
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onExitAdmin}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>На сайт</span>
          </button>
          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            className="rounded-xl border border-white/10 px-3.5 py-2 text-xs font-medium text-slate-400 transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Выйти из админки
          </button>
        </div>
      </div>

      {/* Secrets Configuration Reminder */}
      {(!status.telegramBotConfigured || !status.envAdminIdsConfigured) && (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-amber-400/20 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <span className="font-semibold text-amber-100">Настройка окружения: </span>
            {!status.telegramBotConfigured && (
              <span>
                Добавьте <code className="font-mono">TELEGRAM_BOT_TOKEN</code> в Secrets, чтобы пользователи могли входить через вашего Telegram-бота.{' '}
              </span>
            )}
            {!status.envAdminIdsConfigured && (
              <span>
                Рекомендуется также указать <code className="font-mono">ADMIN_TELEGRAM_IDS</code> и{' '}
                <code className="font-mono">ADMIN_PASSWORD</code> в Secrets перед публикацией.
              </span>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`mt-5 flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm ${
            notice.kind === 'ok'
              ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice.text}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="mt-6 flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-4">
        <button
          type="button"
          onClick={() => setActiveTab('polls')}
          className={`rounded-xl px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'polls'
              ? 'bg-sky-400/15 text-sky-200 border border-sky-400/40'
              : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200 border border-transparent'
          }`}
        >
          Опросы и фото-галереи
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={`rounded-xl px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'audit'
              ? 'bg-sky-400/15 text-sky-200 border border-sky-400/40'
              : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200 border border-transparent'
          }`}
        >
          Сверка голосов ({auditRows.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('music')}
          className={`rounded-xl px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'music'
              ? 'bg-sky-400/15 text-sky-200 border border-sky-400/40'
              : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200 border border-transparent'
          }`}
        >
          Фоновая музыка ({music.tracks.length})
        </button>
      </div>

      {/* TAB 1: POLLS */}
      {activeTab === 'polls' && (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-slate-400">
              Создавайте обычные опросы или фото-галереи с номерами и описаниями участников.
            </p>
            {!showPollForm && (
              <button
                type="button"
                onClick={openCreatePollForm}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Создать голосование</span>
              </button>
            )}
          </div>

          {showPollForm && (
            <form
              onSubmit={(e) => void handleSavePoll(e)}
              className="rounded-2xl border border-white/10 bg-[#111520] p-6 space-y-6"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold text-slate-100">
                  {editingPollId ? 'Редактирование голосования' : 'Новое голосование'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowPollForm(false)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Отмена
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Формат голосования
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(editingPollId)}
                      onClick={() => setPollType('photo_gallery')}
                      className={`rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
                        pollType === 'photo_gallery'
                          ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                          : 'border-white/10 bg-[#0A0D14] text-slate-400 hover:text-slate-200'
                      } disabled:opacity-60`}
                    >
                      Фото-галерея
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(editingPollId)}
                      onClick={() => setPollType('standard')}
                      className={`rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
                        pollType === 'standard'
                          ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                          : 'border-white/10 bg-[#0A0D14] text-slate-400 hover:text-slate-200'
                      } disabled:opacity-60`}
                    >
                      Обычный опрос
                    </button>
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">Заголовок</label>
                  <input
                    type="text"
                    required
                    value={pollTitle}
                    onChange={(e) => setPollTitle(e.target.value)}
                    placeholder="Например: Лучший визуал профиля · Сезон 05"
                    className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Описание (опционально)
                  </label>
                  <textarea
                    rows={2}
                    value={pollDesc}
                    onChange={(e) => setPollDesc(e.target.value)}
                    placeholder="Краткие правила или комментарий для участников"
                    className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pollAllowChange}
                    onChange={(e) => setPollAllowChange(e.target.checked)}
                    className="h-4 w-4 rounded accent-sky-400"
                  />
                  <span>Разрешить пользователям менять свой выбор</span>
                </label>

                <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pollIsActive}
                    onChange={(e) => setPollIsActive(e.target.checked)}
                    className="h-4 w-4 rounded accent-sky-400"
                  />
                  <span>Опрос активен (открыт для голосования)</span>
                </label>
              </div>

              <div className="border-t border-white/[0.08] pt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-200">
                    Варианты ({draftOptions.length})
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    {pollType === 'photo_gallery' && (
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-sky-400/30 bg-sky-400/10 px-3.5 py-2 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-400/20">
                        <ImagePlus className="h-4 w-4" />
                        <span>{uploadingBatch ? 'Загрузка...' : 'Загрузить фото пачкой'}</span>
                        <input
                          type="file"
                          multiple
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            void handleBatchPhotoUpload(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setDraftOptions((prev) => [
                          ...prev,
                          {
                            displayNumber: String(prev.length + 1),
                            label: '',
                            subtitle: '',
                            imageUrl: '',
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/[0.08]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Добавить вариант</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  {draftOptions.map((opt, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-3 rounded-xl border border-white/[0.08] bg-[#0A0D14] p-4 sm:grid-cols-12 sm:items-center"
                    >
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[11px] text-slate-400">Номер #</label>
                        <input
                          type="text"
                          value={opt.displayNumber}
                          onChange={(e) =>
                            setDraftOptions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, displayNumber: e.target.value } : item
                              )
                            )
                          }
                          className="font-mono-tabular w-full rounded-lg border border-white/10 bg-[#111520] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                        />
                      </div>

                      <div className={pollType === 'photo_gallery' ? 'sm:col-span-4' : 'sm:col-span-5'}>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Описание / Название
                        </label>
                        <input
                          type="text"
                          required
                          value={opt.label}
                          onChange={(e) =>
                            setDraftOptions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, label: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Например: yungblus | CRY BIOS"
                          className="w-full rounded-lg border border-white/10 bg-[#111520] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                        />
                      </div>

                      <div className={pollType === 'photo_gallery' ? 'sm:col-span-3' : 'sm:col-span-4'}>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Доп. подпись
                        </label>
                        <input
                          type="text"
                          value={opt.subtitle}
                          onChange={(e) =>
                            setDraftOptions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, subtitle: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Опционально"
                          className="w-full rounded-lg border border-white/10 bg-[#111520] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                        />
                      </div>

                      {pollType === 'photo_gallery' && (
                        <div className="sm:col-span-2 flex items-end gap-2">
                          {opt.imageUrl && (
                            <img
                              src={thumbUrl(opt.imageUrl) || opt.imageUrl}
                              onError={(e) => {
                                if (e.currentTarget.src !== new URL(opt.imageUrl, window.location.href).href) {
                                  e.currentTarget.src = opt.imageUrl;
                                }
                              }}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="h-10 w-12 shrink-0 rounded-lg border border-white/10 object-cover"
                            />
                          )}
                          <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#111520] px-2.5 py-2 text-xs text-slate-300 hover:border-sky-400/40">
                            <Upload className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{opt.imageUrl ? 'Заменить' : 'Фото'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                void handleSingleImageUpload(idx, e.target.files?.[0] || null);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        </div>
                      )}

                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={draftOptions.length <= 2}
                          onClick={() =>
                            setDraftOptions((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-30"
                          aria-label="Удалить вариант"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-3 border-t border-white/[0.08] pt-4">
                <button
                  type="button"
                  onClick={() => setShowPollForm(false)}
                  className="rounded-xl border border-white/10 px-4 py-2 text-sm text-slate-300 hover:bg-white/5"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={savingPoll}
                  className="rounded-xl bg-sky-500 px-5 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  {savingPoll ? 'Сохраняем...' : editingPollId ? 'Сохранить изменения' : 'Опубликовать'}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-4">
            {polls.map((poll) => (
              <div
                key={poll.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#111520] p-5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span>{poll.type === 'photo_gallery' ? 'Фото-галерея' : 'Обычный опрос'}</span>
                    <span aria-hidden="true">·</span>
                    <span className={poll.isActive ? 'text-emerald-300' : 'text-slate-500'}>
                      {poll.isActive ? 'Активен' : 'Закрыт'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {poll.options.length} вариантов · {poll.totalVotes} голосов
                    </span>
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-100 truncate">
                    {poll.title}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditPollForm(poll)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.06]"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>Изменить</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTogglePollActive(poll)}
                    className="rounded-xl border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.06]"
                  >
                    {poll.isActive ? 'Закрыть' : 'Открыть'}
                  </button>
                  {confirmDeletePollId === poll.id ? (
                    <button
                      type="button"
                      onClick={() => void handleDeletePoll(poll.id)}
                      className="rounded-xl bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400"
                    >
                      Подтвердить удаление
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePollId(poll.id)}
                      className="rounded-xl border border-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/10"
                    >
                      Удалить
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: AUDIT & RECONCILIATION */}
      {activeTab === 'audit' && (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 flex-1">
              <select
                value={auditPollFilter}
                onChange={(e) => setAuditPollFilter(e.target.value)}
                aria-label="Фильтр по опросу"
                className="rounded-xl border border-white/10 bg-[#111520] px-3.5 py-2 text-sm text-slate-200 focus:border-sky-400 focus:outline-none"
              >
                <option value="all">Все голосования</option>
                {polls.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.title}
                  </option>
                ))}
              </select>

              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Поиск по @username, ID, варианту..."
                  className="w-full rounded-xl border border-white/10 bg-[#111520] py-2 pl-9 pr-3 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>
            </div>

            <a
              href={`/api/admin/audit/export.csv${
                auditPollFilter !== 'all' ? `?pollId=${encodeURIComponent(auditPollFilter)}` : ''
              }`}
              download
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4 text-sky-400" />
              <span>Экспорт CSV</span>
            </a>
          </div>

          {selectedPollForSummary && (
            <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-5">
              <h3 className="text-sm font-semibold text-slate-200">
                Сводка по опросу: {selectedPollForSummary.title}
              </h3>
              <div className="mt-4 space-y-2.5">
                {selectedPollForSummary.options.map((opt) => (
                  <div key={opt.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-200">
                        <span className="font-mono-tabular text-sky-400 mr-2">#{opt.displayNumber}</span>
                        {opt.label}
                      </span>
                      <span className="font-mono-tabular text-slate-300">
                        {opt.voteCount ?? 0} ({opt.percentage ?? 0}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className="h-full bg-sky-400/70 transition-[width] duration-300"
                        style={{ width: `${opt.percentage ?? 0}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#111520]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/[0.08] text-xs text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Время</th>
                  <th className="px-4 py-3 font-medium">Telegram ID</th>
                  <th className="px-4 py-3 font-medium">Пользователь</th>
                  <th className="px-4 py-3 font-medium">Опрос</th>
                  <th className="px-4 py-3 font-medium">Выбор</th>
                  <th className="px-4 py-3 font-medium text-right">Действие</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredAuditRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-400">
                      Голосов по выбранному фильтру пока нет
                    </td>
                  </tr>
                ) : (
                  filteredAuditRows.map((row) => (
                    <tr key={row.voteId} className="hover:bg-white/[0.02]">
                      <td className="font-mono-tabular whitespace-nowrap px-4 py-3 text-xs text-slate-400">
                        {new Date(row.updatedAt).toLocaleString('ru-RU', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="font-mono-tabular whitespace-nowrap px-4 py-3 text-xs text-slate-200">
                        {row.telegramId}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-200">
                        <div className="font-medium">
                          {[row.firstName, row.lastName].filter(Boolean).join(' ')}
                        </div>
                        {row.username && <div className="text-slate-400">@{row.username}</div>}
                      </td>
                      <td className="max-w-[200px] truncate px-4 py-3 text-xs text-slate-300">
                        {row.pollTitle}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-200">
                        <span className="font-mono-tabular text-sky-400 mr-1.5">
                          #{row.displayNumber}
                        </span>
                        <span>{row.optionLabel}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {confirmDeleteVoteId === row.voteId ? (
                          <button
                            type="button"
                            onClick={() => void handleAnnulVote(row.voteId)}
                            className="rounded-lg bg-rose-500 px-2.5 py-1 text-xs font-medium text-white"
                          >
                            Подтвердить
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteVoteId(row.voteId)}
                            className="rounded-lg border border-rose-500/20 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                          >
                            Аннулировать
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: BACKGROUND MUSIC */}
      {activeTab === 'music' && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5 space-y-6">
            <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-6 space-y-4">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Параметры плеера на сайте
              </h2>

              <label className="flex items-center justify-between gap-3 text-sm text-slate-300 cursor-pointer">
                <span>Включить фоновую музыку</span>
                <input
                  type="checkbox"
                  checked={music.enabled}
                  onChange={(e) => void handleSaveMusicSettings({ enabled: e.target.checked })}
                  className="h-4 w-4 rounded accent-sky-400"
                />
              </label>

              <label className="flex items-center justify-between gap-3 text-sm text-slate-300 cursor-pointer">
                <span>Автозапуск при первом действии</span>
                <input
                  type="checkbox"
                  checked={music.autoplay}
                  onChange={(e) => void handleSaveMusicSettings({ autoplay: e.target.checked })}
                  className="h-4 w-4 rounded accent-sky-400"
                />
              </label>

              <label className="flex items-center justify-between gap-3 text-sm text-slate-300 cursor-pointer">
                <span>Зацикливать воспроизведение</span>
                <input
                  type="checkbox"
                  checked={music.loop}
                  onChange={(e) => void handleSaveMusicSettings({ loop: e.target.checked })}
                  className="h-4 w-4 rounded accent-sky-400"
                />
              </label>

              <div className="pt-2">
                <div className="mb-1.5 flex items-center justify-between text-xs text-slate-400">
                  <span>Громкость по умолчанию</span>
                  <span className="font-mono-tabular text-slate-200">
                    {Math.round(music.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={music.volume}
                  disabled={savingMusicSettings}
                  onChange={(e) => void handleSaveMusicSettings({ volume: Number(e.target.value) })}
                  className="w-full cursor-pointer accent-sky-400"
                />
              </div>
            </div>

            <form
              onSubmit={(e) => void handleAddTrack(e)}
              className="rounded-2xl border border-white/[0.08] bg-[#111520] p-6 space-y-4"
            >
              <h2 className="font-display text-base font-semibold text-slate-100">
                Добавить аудио-трек
              </h2>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Загрузить MP3 / WAV / OGG файл
                </label>
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-[#0A0D14] px-4 py-3 text-xs text-slate-300 transition-colors hover:border-sky-400/50">
                  <Upload className="h-4 w-4 text-sky-400" />
                  <span>{uploadingAudio ? 'Загрузка файла...' : 'Выбрать аудиофайл (до 25 МБ)'}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => {
                      void handleUploadAudioFile(e.target.files?.[0] || null);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Или прямая ссылка на аудио
                </label>
                <input
                  type="text"
                  required
                  value={trackUrl}
                  onChange={(e) => setTrackUrl(e.target.value)}
                  placeholder="/media/... или https://..."
                  className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Название трека</label>
                <input
                  type="text"
                  required
                  value={trackTitle}
                  onChange={(e) => setTrackTitle(e.target.value)}
                  placeholder="Например: Night Drive"
                  className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Исполнитель (опционально)
                </label>
                <input
                  type="text"
                  value={trackArtist}
                  onChange={(e) => setTrackArtist(e.target.value)}
                  placeholder="Например: CRY BIOS Sound"
                  className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400"
              >
                Добавить трек в плейлист
              </button>
            </form>
          </div>

          <div className="lg:col-span-7">
            <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-6">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Плейлист ({music.tracks.length})
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Активные треки воспроизводятся по очереди. Встроенный фоновый синтезатор можно отключить или удалить после загрузки своего MP3.
              </p>

              <div className="mt-5 space-y-3">
                {music.tracks.map((track, idx) => (
                  <div
                    key={track.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0A0D14] p-4"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-sky-400">
                        <Music className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-100">{track.title}</p>
                        <p className="truncate text-xs text-slate-400">
                          {track.artist || 'Без исполнителя'} ·{' '}
                          <span className={track.isActive ? 'text-emerald-300' : 'text-slate-500'}>
                            {track.isActive ? 'Активен' : 'Выключен'}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleMoveTrack(idx, -1)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-100 disabled:opacity-30"
                        aria-label="Поднять выше"
                      >
                        <ArrowUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === music.tracks.length - 1}
                        onClick={() => void handleMoveTrack(idx, 1)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-100 disabled:opacity-30"
                        aria-label="Опустить ниже"
                      >
                        <ArrowDown className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleTrack(track)}
                        className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/5"
                      >
                        {track.isActive ? 'Выкл' : 'Вкл'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteTrack(track.id)}
                        className="rounded-lg p-1.5 text-rose-300/80 hover:bg-rose-500/10 hover:text-rose-200"
                        aria-label="Удалить трек"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
