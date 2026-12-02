import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  ImagePlus,
  Link2,
  Lock,
  Music,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  StopCircle,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { thumbUrl } from '../lib/media';
import { TelegramAuthGate } from './TelegramAuthGate';
import type {
  AdminStatusDTO,
  AdminUserIdentityDTO,
  AdminVoteAuditRow,
  BotReminderStatsDTO,
  BotRemindResponseDTO,
  MusicSettingsDTO,
  MusicTrackDTO,
  PollDTO,
  PollStatus,
  PollType,
  PublicConfigDTO,
  TelegramVerifyResultDTO,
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

type AdminTab = 'polls' | 'audit' | 'users' | 'music';

const POLL_TYPE_OPTIONS: Array<{ id: PollType; label: string; hint: string }> = [
  { id: 'photo_gallery', label: 'Фото-галерея', hint: 'Сетка фото с номерами и лайтбоксом' },
  { id: 'battle', label: 'Баттл 1 на 1', hint: 'Сравнение двух вариантов или фото' },
  { id: 'standard', label: 'Обычный опрос', hint: 'Выбор одного варианта из списка' },
  { id: 'multiple_choice', label: 'Множественный выбор', hint: 'Несколько вариантов с лимитом' },
  { id: 'rating', label: 'Рейтинг (оценка)', hint: 'Звёзды 1–5 или шкала 1–10' },
  { id: 'ranked', label: 'Выбор мест (Топ-3)', hint: '1, 2 и 3 место с баллами' },
];

const POLL_TYPE_LABELS: Record<PollType, string> = {
  photo_gallery: 'Фото-галерея',
  battle: 'Баттл 1 на 1',
  standard: 'Обычный опрос',
  multiple_choice: 'Множественный выбор',
  rating: 'Рейтинг',
  ranked: 'Топ-3 по местам',
};

const POLL_STATUS_BADGE: Record<PollStatus, { label: string; cls: string }> = {
  active: { label: 'Активен', cls: 'text-emerald-300' },
  paused: { label: 'На паузе', cls: 'text-amber-300' },
  ended: { label: 'Завершён', cls: 'text-slate-400' },
};

function ThumbPreview({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [useOriginal, setUseOriginal] = useState(false);
  const [failed, setFailed] = useState(false);
  const thumb = thumbUrl(src);

  useEffect(() => {
    setUseOriginal(false);
    setFailed(false);
  }, [src]);

  if (!src || failed) return null;

  return (
    <img
      src={useOriginal || !thumb ? src : thumb}
      onError={() => (useOriginal || !thumb || thumb === src ? setFailed(true) : setUseOriginal(true))}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
    />
  );
}

function formatVoteValueLabel(pollType: PollType, value: number): string {
  if (pollType === 'rating') return `Оценка: ${value}`;
  if (pollType === 'ranked') return `${value} место`;
  return '';
}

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
  const [pollSlug, setPollSlug] = useState('');
  const [pollDesc, setPollDesc] = useState('');
  const [pollType, setPollType] = useState<PollType>('photo_gallery');
  const [pollStatus, setPollStatus] = useState<PollStatus>('active');
  const [pollPublicInFeed, setPollPublicInFeed] = useState(true);
  const [pollAllowChange, setPollAllowChange] = useState(true);
  const [pollMaxChoices, setPollMaxChoices] = useState(3);
  const [pollRatingScale, setPollRatingScale] = useState<5 | 10>(5);
  const [draftOptions, setDraftOptions] = useState<DraftOption[]>([
    { displayNumber: '1', label: '', subtitle: '', imageUrl: '' },
    { displayNumber: '2', label: '', subtitle: '', imageUrl: '' },
  ]);
  const [savingPoll, setSavingPoll] = useState(false);
  const [uploadingBatch, setUploadingBatch] = useState(false);
  const [confirmDeletePollId, setConfirmDeletePollId] = useState<number | null>(null);
  const [copiedPollSlug, setCopiedPollSlug] = useState<string | null>(null);

  // Audit state
  const [auditRows, setAuditRows] = useState<AdminVoteAuditRow[]>([]);
  const [auditPollFilter, setAuditPollFilter] = useState<string>('all');
  const [auditSearch, setAuditSearch] = useState('');
  const [confirmDeleteVoteId, setConfirmDeleteVoteId] = useState<number | null>(null);
  const [expandedOptionIds, setExpandedOptionIds] = useState<Record<number, boolean>>({});
  const [collapsedAuditPollIds, setCollapsedAuditPollIds] = useState<Record<number, boolean>>({});

  // Users / Identity Verification state
  const [users, setUsers] = useState<AdminUserIdentityDTO[]>([]);
  const [usersSearch, setUsersSearch] = useState('');
  const [usersVoteFilter, setUsersVoteFilter] = useState<'all' | 'voted' | 'no_votes'>('all');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [verifyCache, setVerifyCache] = useState<Record<string, TelegramVerifyResultDTO>>({});
  const [verifyingTgId, setVerifyingTgId] = useState<string | null>(null);
  const [confirmBulkAnnulUserId, setConfirmBulkAnnulUserId] = useState<string | null>(null);
  const [copiedTextKey, setCopiedTextKey] = useState<string | null>(null);

  // Music state
  const [music, setMusic] = useState<MusicSettingsDTO>(publicConfig.music);
  const [trackTitle, setTrackTitle] = useState('');
  const [trackArtist, setTrackArtist] = useState('');
  const [trackUrl, setTrackUrl] = useState('');
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [savingMusicSettings, setSavingMusicSettings] = useState(false);

  // Bot reminders state
  const [botStats, setBotStats] = useState<BotReminderStatsDTO | null>(null);
  const [sendingReminderPollId, setSendingReminderPollId] = useState<number | 'all' | null>(null);
  const [savingBotSettings, setSavingBotSettings] = useState(false);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTextKey(key);
      window.setTimeout(() => setCopiedTextKey((p) => (p === key ? null : p)), 1800);
    } catch {
      // ignore clipboard restriction
    }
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
      const [pollsRes, auditRes, usersRes, musicRes, botStatsRes] = await Promise.all([
        apiFetch<{ polls: PollDTO[] }>('/api/admin/polls'),
        apiFetch<{ rows: AdminVoteAuditRow[] }>('/api/admin/audit'),
        apiFetch<{ users: AdminUserIdentityDTO[] }>('/api/admin/users'),
        apiFetch<{ music: MusicSettingsDTO }>('/api/admin/music'),
        apiFetch<{ stats: BotReminderStatsDTO }>('/api/admin/bot/stats'),
      ]);
      setPolls(pollsRes.polls);
      setAuditRows(auditRes.rows);
      setUsers(usersRes.users);
      setMusic(musicRes.music);
      setBotStats(botStatsRes.stats);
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
    setPollSlug('');
    setPollDesc('');
    setPollType('photo_gallery');
    setPollStatus('active');
    setPollPublicInFeed(true);
    setPollAllowChange(true);
    setPollMaxChoices(3);
    setPollRatingScale(5);
    setDraftOptions([
      { displayNumber: '1', label: '', subtitle: '', imageUrl: '' },
      { displayNumber: '2', label: '', subtitle: '', imageUrl: '' },
    ]);
    setShowPollForm(true);
  };

  const openEditPollForm = (poll: PollDTO) => {
    setEditingPollId(poll.id);
    setPollTitle(poll.title);
    setPollSlug(poll.slug);
    setPollDesc(poll.description || '');
    setPollType(poll.type);
    setPollStatus(poll.status);
    setPollPublicInFeed(poll.isPublicInFeed);
    setPollAllowChange(poll.allowVoteChange);
    setPollMaxChoices(poll.maxChoices);
    setPollRatingScale(poll.ratingScale);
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

  const handleSelectPollType = (nextType: PollType) => {
    setPollType(nextType);
    if (nextType === 'battle') {
      setDraftOptions((prev) => {
        const two = prev.slice(0, 2);
        while (two.length < 2) {
          two.push({ displayNumber: two.length === 0 ? 'A' : 'B', label: '', subtitle: '', imageUrl: '' });
        }
        return two.map((o, idx) => ({
          ...o,
          displayNumber: o.displayNumber === '1' || o.displayNumber === '2' ? (idx === 0 ? 'A' : 'B') : o.displayNumber,
        }));
      });
    }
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
        slug: pollSlug.trim() || undefined,
        description: pollDesc,
        type: pollType,
        status: pollStatus,
        isPublicInFeed: pollPublicInFeed,
        allowVoteChange: pollAllowChange,
        maxChoices: pollMaxChoices,
        ratingScale: pollRatingScale,
        options: draftOptions.map((o, idx) => ({
          id: o.id,
          displayNumber: o.displayNumber.trim() || (pollType === 'battle' ? (idx === 0 ? 'A' : 'B') : String(idx + 1)),
          label: o.label.trim(),
          subtitle: o.subtitle.trim() || null,
          imageUrl: o.imageUrl.trim() || null,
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
        showToast('ok', 'Голосование создано и опубликовано');
      }
      setShowPollForm(false);
      await loadAdminData();
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка сохранения опроса');
    } finally {
      setSavingPoll(false);
    }
  };

  const handleSetPollStatus = async (poll: PollDTO, nextStatus: PollStatus) => {
    try {
      await apiFetch(`/api/admin/polls/${poll.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadAdminData();
      const msg =
        nextStatus === 'active'
          ? 'Голосование активно'
          : nextStatus === 'paused'
            ? 'Голосование поставлено на паузу'
            : 'Голосование завершено, итоги открыты';
      showToast('ok', msg);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка обновления статуса');
    }
  };

  const handleCopyPollLink = async (slug: string) => {
    const url = `${window.location.origin}/p/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPollSlug(slug);
      window.setTimeout(() => setCopiedPollSlug((p) => (p === slug ? null : p)), 2000);
    } catch {
      showToast('err', 'Не удалось скопировать ссылку');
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

  const handleAnnulAllUserVotes = async (telegramId: string) => {
    try {
      const res = await apiFetch<{ ok: boolean; deletedCount: number }>(
        `/api/admin/users/${encodeURIComponent(telegramId)}/votes`,
        { method: 'DELETE' }
      );
      setConfirmBulkAnnulUserId(null);
      await loadAdminData();
      showToast('ok', `Аннулировано голосов: ${res.deletedCount}`);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Не удалось аннулировать голоса');
    }
  };

  const handleVerifyTelegramUser = async (telegramId: string) => {
    setVerifyingTgId(telegramId);
    try {
      const res = await apiFetch<{ verification: TelegramVerifyResultDTO }>(
        `/api/admin/users/${encodeURIComponent(telegramId)}/verify-tg`,
        { method: 'POST' }
      );
      setVerifyCache((prev) => ({ ...prev, [telegramId]: res.verification }));
      if (res.verification.reachable) {
        if (res.verification.changedFields.length > 0) {
          await loadAdminData();
          showToast('ok', 'Профиль Telegram обновлён актуальными данными');
        } else {
          showToast('ok', 'Личность подтверждена через Telegram API');
        }
      } else {
        showToast('err', res.verification.errorMessage || 'Бот не смог получить данные профиля');
      }
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка проверки Telegram');
    } finally {
      setVerifyingTgId(null);
    }
  };

  const handleToggleAutoRemind = async () => {
    if (!botStats) return;
    setSavingBotSettings(true);
    try {
      const res = await apiFetch<{ stats: BotReminderStatsDTO }>('/api/admin/bot/settings', {
        method: 'PUT',
        body: JSON.stringify({ autoRemindEnabled: !botStats.autoRemindEnabled }),
      });
      setBotStats(res.stats);
      showToast(
        'ok',
        res.stats.autoRemindEnabled
          ? 'Автонапоминания в боте включены'
          : 'Автонапоминания в боте поставлены на паузу'
      );
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Ошибка сохранения настроек бота');
    } finally {
      setSavingBotSettings(false);
    }
  };

  const handleSendBotReminder = async (pollId?: number) => {
    setSendingReminderPollId(pollId ?? 'all');
    try {
      const res = await apiFetch<{ result: BotRemindResponseDTO }>('/api/admin/bot/remind', {
        method: 'POST',
        body: JSON.stringify(pollId ? { pollId } : {}),
      });
      const r = res.result;
      if (r.targetUsersCount === 0) {
        showToast('err', 'Нет пользователей, запустивших бота с включёнными напоминаниями');
      } else if (r.sentCount === 0) {
        showToast('ok', 'Все доступные участники бота уже проголосовали');
      } else {
        showToast('ok', `Напоминания отправлены в Telegram: ${r.sentCount} чел.`);
      }
      const statsRes = await apiFetch<{ stats: BotReminderStatsDTO }>('/api/admin/bot/stats');
      setBotStats(statsRes.stats);
    } catch (err: unknown) {
      showToast('err', err instanceof Error ? err.message : 'Не удалось отправить напоминания');
    } finally {
      setSendingReminderPollId(null);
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
        r.pollTitle.toLowerCase().includes(q) ||
        r.pollSlug.toLowerCase().includes(q)
      );
    });
  }, [auditRows, auditPollFilter, auditSearch]);

  const votersByOptionAll = useMemo(() => {
    const map = new Map<number, AdminVoteAuditRow[]>();
    for (const row of auditRows) {
      const list = map.get(row.optionId) || [];
      list.push(row);
      map.set(row.optionId, list);
    }
    return map;
  }, [auditRows]);

  const auditPollSections = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    const rowsByPoll = new Map<number, AdminVoteAuditRow[]>();
    for (const row of filteredAuditRows) {
      const list = rowsByPoll.get(row.pollId) || [];
      list.push(row);
      rowsByPoll.set(row.pollId, list);
    }

    const totalByPoll = new Map<number, AdminVoteAuditRow[]>();
    for (const row of auditRows) {
      const list = totalByPoll.get(row.pollId) || [];
      list.push(row);
      totalByPoll.set(row.pollId, list);
    }

    return polls
      .filter((p) => auditPollFilter === 'all' || String(p.id) === auditPollFilter)
      .map((poll) => {
        const rows = rowsByPoll.get(poll.id) || [];
        const allPollRows = totalByPoll.get(poll.id) || [];
        const uniqueVotersCount = new Set(allPollRows.map((r) => r.telegramId)).size;
        return {
          poll,
          rows,
          totalRowsCount: allPollRows.length,
          uniqueVotersCount,
        };
      })
      .filter((section) => {
        if (!q || auditPollFilter !== 'all') return true;
        return (
          section.rows.length > 0 ||
          section.poll.title.toLowerCase().includes(q) ||
          section.poll.slug.toLowerCase().includes(q)
        );
      });
  }, [polls, filteredAuditRows, auditRows, auditPollFilter, auditSearch]);

  const filteredUsers = useMemo(() => {
    const q = usersSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (usersVoteFilter === 'voted' && u.votesCount === 0) return false;
      if (usersVoteFilter === 'no_votes' && u.votesCount > 0) return false;
      if (!q) return true;
      return (
        u.telegramId.toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q) ||
        u.firstName.toLowerCase().includes(q) ||
        (u.lastName || '').toLowerCase().includes(q) ||
        u.votes.some(
          (v) =>
            v.pollTitle.toLowerCase().includes(q) ||
            v.optionLabel.toLowerCase().includes(q)
        )
      );
    });
  }, [users, usersSearch, usersVoteFilter]);

  const inspectedUser = useMemo(
    () => (selectedUserId ? users.find((u) => u.telegramId === selectedUserId) || null : null),
    [users, selectedUserId]
  );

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

              {authError && <p className="text-sm text-rose-300">{authError}</p>}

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
              Введите пароль администратора для доступа к загрузке опросов, сверке голосов, проверке участников и музыке.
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
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 pb-28">
      {/* Admin Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-6">
        <div>
          <p className="text-xs font-medium text-sky-400">Скрытая панель управления</p>
          <h1 className="font-display mt-1 text-2xl font-semibold tracking-tight text-slate-50">
            Опросы, сверка, участники и музыка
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
          Опросы ({polls.length})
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
          onClick={() => setActiveTab('users')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'users'
              ? 'bg-sky-400/15 text-sky-200 border border-sky-400/40'
              : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200 border border-transparent'
          }`}
        >
          <Users className="h-4 w-4" />
          <span>Участники / Юзы ({users.length})</span>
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
              Создавайте опросы, фото-галереи, баттлы 1 на 1, рейтинги и топы. Каждый опрос имеет отдельную ссылку{' '}
              <code className="font-mono text-slate-300">/p/название</code>.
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

          {!showPollForm && botStats?.botReady && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#111520] px-5 py-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-medium text-sky-300">
                    @{botStats.botUsername}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    В боте: {botStats.reachableUsersCount} чел.
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    С уведомлениями: {botStats.remindersEnabledCount}
                  </span>
                </div>
                <p className="text-sm text-slate-200">
                  Умные напоминания в Telegram о непройденных опросах
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={savingBotSettings}
                  onClick={() => void handleToggleAutoRemind()}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                    botStats.autoRemindEnabled
                      ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/15'
                      : 'border-white/10 bg-white/[0.03] text-slate-400 hover:text-slate-200'
                  } disabled:opacity-50`}
                >
                  {botStats.autoRemindEnabled ? (
                    <Bell className="h-3.5 w-3.5" />
                  ) : (
                    <BellOff className="h-3.5 w-3.5" />
                  )}
                  <span>
                    Авто ({botStats.remindIntervalHours}ч):{' '}
                    {botStats.autoRemindEnabled ? 'Вкл' : 'Выкл'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={sendingReminderPollId !== null}
                  onClick={() => void handleSendBotReminder()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-400/15 px-3.5 py-2 text-xs font-medium text-sky-100 transition-colors hover:bg-sky-400/25 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>
                    {sendingReminderPollId === 'all'
                      ? 'Отправка...'
                      : 'Напомнить непроголосовавшим'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {showPollForm && (
            <form
              onSubmit={(e) => void handleSavePoll(e)}
              className="rounded-2xl border border-white/10 bg-[#111520] p-5 sm:p-6 space-y-6"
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
                  <label className="mb-2 block text-xs font-medium text-slate-300">
                    Формат голосования
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {POLL_TYPE_OPTIONS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={Boolean(editingPollId)}
                        onClick={() => handleSelectPollType(item.id)}
                        className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                          pollType === item.id
                            ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                            : 'border-white/10 bg-[#0A0D14] text-slate-300 hover:border-white/20'
                        } disabled:opacity-60`}
                      >
                        <div className="text-sm font-medium">{item.label}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">{item.hint}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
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

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Ссылка /p/название (авто если пусто)
                  </label>
                  <input
                    type="text"
                    value={pollSlug}
                    onChange={(e) => setPollSlug(e.target.value)}
                    placeholder="naprimer-season-05"
                    className="font-mono-tabular w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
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

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">Статус</label>
                  <select
                    value={pollStatus}
                    onChange={(e) => setPollStatus(e.target.value as PollStatus)}
                    className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                  >
                    <option value="active">Активен — приём голосов открыт</option>
                    <option value="paused">На паузе — приём временно закрыт</option>
                    <option value="ended">Завершён — итоги открыты всем</option>
                  </select>
                </div>

                {pollType === 'multiple_choice' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Максимум вариантов для выбора
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, draftOptions.length)}
                      value={pollMaxChoices}
                      onChange={(e) => setPollMaxChoices(Math.max(1, Number(e.target.value) || 1))}
                      className="font-mono-tabular w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                )}

                {pollType === 'rating' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Шкала оценки
                    </label>
                    <select
                      value={pollRatingScale}
                      onChange={(e) => setPollRatingScale(Number(e.target.value) === 10 ? 10 : 5)}
                      className="w-full rounded-xl border border-white/10 bg-[#0A0D14] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                    >
                      <option value={5}>5 звёзд (от 1 до 5)</option>
                      <option value={10}>10-балльная шкала (от 1 до 10)</option>
                    </select>
                  </div>
                )}

                <div className="sm:col-span-2 flex flex-wrap gap-6 pt-1">
                  <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pollPublicInFeed}
                      onChange={(e) => setPollPublicInFeed(e.target.checked)}
                      className="h-4 w-4 rounded accent-sky-400"
                    />
                    <span>Показывать в общей ленте (иначе доступно только по ссылке)</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pollAllowChange}
                      onChange={(e) => setPollAllowChange(e.target.checked)}
                      className="h-4 w-4 rounded accent-sky-400"
                    />
                    <span>Разрешить пользователям менять выбор</span>
                  </label>
                </div>
              </div>

              <div className="border-t border-white/[0.08] pt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-200">
                    Варианты ({draftOptions.length}
                    {pollType === 'battle' ? ' / 2 для баттла' : ''})
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    {pollType !== 'battle' && (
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

                    {pollType !== 'battle' && (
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
                    )}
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

                      <div className="sm:col-span-4">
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

                      <div className="sm:col-span-3">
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

                      <div className="sm:col-span-2 flex items-end gap-2">
                        {opt.imageUrl && (
                          <ThumbPreview
                            src={opt.imageUrl}
                            alt=""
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

                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={draftOptions.length <= 2 || pollType === 'battle'}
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
            {polls.map((poll) => {
              const badge = POLL_STATUS_BADGE[poll.status];
              return (
                <div
                  key={poll.id}
                  className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#111520] p-5 lg:flex-row lg:items-center"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span className="text-sky-300 font-medium">{POLL_TYPE_LABELS[poll.type]}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-medium ${badge.cls}`}>{badge.label}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {poll.options.length} вар. · {poll.totalVoters} чел. ({poll.totalVotes} отм.)
                      </span>
                      {!poll.isPublicInFeed && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-amber-300">
                            <Lock className="h-3 w-3" />
                            Скрыто из ленты
                          </span>
                        </>
                      )}
                    </div>

                    <h3 className="font-display text-base font-semibold text-slate-100 truncate">
                      {poll.title}
                    </h3>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-slate-400">
                        <Link2 className="h-3.5 w-3.5 text-slate-500" />
                        /p/{poll.slug}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyPollLink(poll.slug)}
                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/[0.08]"
                      >
                        {copiedPollSlug === poll.slug ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            <span className="text-emerald-300">Скопировано</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Копировать ссылку</span>
                          </>
                        )}
                      </button>
                      <a
                        href={`/p/${poll.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Открыть</span>
                      </a>
                    </div>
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

                    {poll.status === 'active' && (
                      <>
                        {botStats?.botReady && (
                          <button
                            type="button"
                            disabled={sendingReminderPollId !== null}
                            onClick={() => void handleSendBotReminder(poll.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/25 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-400/10 disabled:opacity-50"
                            title="Отправить напоминание в боте тем, кто ещё не проголосовал"
                          >
                            <Bell className="h-3.5 w-3.5" />
                            <span>
                              {sendingReminderPollId === poll.id ? 'Отправка...' : 'Напомнить'}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleSetPollStatus(poll, 'paused')}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/25 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-400/10"
                        >
                          <PauseCircle className="h-3.5 w-3.5" />
                          <span>Пауза</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSetPollStatus(poll, 'ended')}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/25 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-400/10"
                        >
                          <StopCircle className="h-3.5 w-3.5" />
                          <span>Завершить</span>
                        </button>
                      </>
                    )}

                    {poll.status === 'paused' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleSetPollStatus(poll, 'active')}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/30 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-400/10"
                        >
                          <PlayCircle className="h-3.5 w-3.5" />
                          <span>Возобновить</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSetPollStatus(poll, 'ended')}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/25 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-400/10"
                        >
                          <StopCircle className="h-3.5 w-3.5" />
                          <span>Завершить</span>
                        </button>
                      </>
                    )}

                    {poll.status === 'ended' && (
                      <button
                        type="button"
                        onClick={() => void handleSetPollStatus(poll, 'active')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/30 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-400/10"
                      >
                        <PlayCircle className="h-3.5 w-3.5" />
                        <span>Открыть снова</span>
                      </button>
                    )}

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
              );
            })}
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
                <option value="all">Все голосования ({polls.length})</option>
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

            <div className="flex flex-wrap items-center gap-2">
              {auditPollSections.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const allCollapsed = auditPollSections.every((s) => collapsedAuditPollIds[s.poll.id]);
                    if (allCollapsed) {
                      setCollapsedAuditPollIds({});
                    } else {
                      const next: Record<number, boolean> = {};
                      for (const s of auditPollSections) next[s.poll.id] = true;
                      setCollapsedAuditPollIds(next);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
                >
                  {auditPollSections.every((s) => collapsedAuditPollIds[s.poll.id])
                    ? 'Развернуть все'
                    : 'Свернуть все'}
                </button>
              )}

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
          </div>

          {auditPollSections.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#111520] px-6 py-12 text-center text-sm text-slate-400">
              {polls.length === 0
                ? 'Опросов пока нет. Создайте первое голосование во вкладке «Опросы».'
                : 'По вашему запросу голосования или голоса не найдены.'}
            </div>
          ) : (
            <div className="space-y-6">
              {auditPollSections.map(({ poll, rows, totalRowsCount, uniqueVotersCount }) => {
                const isCollapsed = Boolean(collapsedAuditPollIds[poll.id]);
                const statusBadge = POLL_STATUS_BADGE[poll.status];
                const isSearching = Boolean(auditSearch.trim());

                return (
                  <section
                    key={poll.id}
                    className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111520]"
                  >
                    {/* Per-poll Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-white/[0.02] px-5 py-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="font-medium text-sky-300">
                            {POLL_TYPE_LABELS[poll.type]}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span className={`font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span className="font-mono-tabular text-slate-400">
                            Участников: {uniqueVotersCount}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span className="font-mono-tabular text-slate-400">
                            {isSearching
                              ? `Найдено записей: ${rows.length} из ${totalRowsCount}`
                              : `Голосов (записей): ${totalRowsCount}`}
                          </span>
                        </div>
                        <h3 className="font-display mt-1 truncate text-base font-semibold text-slate-100">
                          {poll.title}
                        </h3>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={`/api/admin/audit/export.csv?pollId=${poll.id}`}
                          download
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0A0D14] px-3 py-1.5 text-xs text-slate-200 transition-colors hover:bg-white/[0.06] whitespace-nowrap"
                          title="Скачать CSV только по этому опросу"
                        >
                          <Download className="h-3.5 w-3.5 text-sky-400" />
                          <span>CSV</span>
                        </a>

                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedAuditPollIds((prev) => ({
                              ...prev,
                              [poll.id]: !prev[poll.id],
                            }))
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0A0D14] px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/[0.06] whitespace-nowrap"
                        >
                          <span>{isCollapsed ? 'Развернуть' : 'Свернуть'}</span>
                          {isCollapsed ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronUp className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {!isCollapsed && (
                      <div className="space-y-5 p-5">
                        {/* Per-option summary with expandable voter list */}
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between text-xs text-slate-400">
                            <span>Распределение по вариантам (нажмите, чтобы увидеть проголосовавших)</span>
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                            {poll.options.map((opt) => {
                              const voters = votersByOptionAll.get(opt.id) || [];
                              const expanded = Boolean(expandedOptionIds[opt.id]);

                              return (
                                <div
                                  key={opt.id}
                                  className="rounded-xl border border-white/[0.06] bg-[#0A0D14] p-3 space-y-2"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedOptionIds((prev) => ({
                                        ...prev,
                                        [opt.id]: !prev[opt.id],
                                      }))
                                    }
                                    className="flex w-full items-center justify-between gap-3 text-left text-xs"
                                  >
                                    <span className="flex items-center gap-2 text-slate-200 min-w-0">
                                      <span className="font-mono-tabular text-sky-400">
                                        #{opt.displayNumber}
                                      </span>
                                      <span className="truncate font-medium">{opt.label}</span>
                                    </span>
                                    <span className="flex items-center gap-2 font-mono-tabular text-slate-300 shrink-0">
                                      {poll.type === 'rating' ? (
                                        <span>
                                          {(opt.averageScore ?? 0).toFixed(1)}/{poll.ratingScale} (
                                          {opt.voteCount ?? 0})
                                        </span>
                                      ) : poll.type === 'ranked' ? (
                                        <span>
                                          {opt.points ?? 0} б. ({opt.percentage ?? 0}%)
                                        </span>
                                      ) : (
                                        <span>
                                          {opt.voteCount ?? 0} ({opt.percentage ?? 0}%)
                                        </span>
                                      )}
                                      {expanded ? (
                                        <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                                      )}
                                    </span>
                                  </button>

                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                                    <div
                                      className="h-full bg-sky-400/70 transition-[width] duration-300"
                                      style={{ width: `${opt.percentage ?? 0}%` }}
                                    />
                                  </div>

                                  {expanded && (
                                    <div className="border-t border-white/[0.06] pt-2.5">
                                      {voters.length === 0 ? (
                                        <p className="text-xs text-slate-500">
                                          За этот вариант пока не голосовали
                                        </p>
                                      ) : (
                                        <div className="flex flex-wrap gap-1.5">
                                          {voters.map((v) => {
                                            const valBadge = formatVoteValueLabel(
                                              v.pollType,
                                              v.voteValue
                                            );
                                            return (
                                              <button
                                                key={v.voteId}
                                                type="button"
                                                onClick={() => setSelectedUserId(v.telegramId)}
                                                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#111520] px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400/40"
                                              >
                                                <span className="font-medium">
                                                  {v.username ? `@${v.username}` : v.firstName}
                                                </span>
                                                <span className="font-mono-tabular text-[11px] text-slate-400">
                                                  ID {v.telegramId}
                                                </span>
                                                {valBadge && (
                                                  <span className="font-mono-tabular text-[11px] text-sky-300">
                                                    · {valBadge}
                                                  </span>
                                                )}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* Per-poll Audit Table */}
                        <div className="overflow-x-auto rounded-xl border border-white/[0.06] bg-[#0A0D14]">
                          <table className="w-full text-left text-sm">
                            <thead className="border-b border-white/[0.06] text-xs text-slate-400">
                              <tr>
                                <th className="px-4 py-2.5 font-medium">Время</th>
                                <th className="px-4 py-2.5 font-medium">Telegram ID</th>
                                <th className="px-4 py-2.5 font-medium">Пользователь / Юз</th>
                                <th className="px-4 py-2.5 font-medium">Выбор</th>
                                <th className="px-4 py-2.5 font-medium text-right">Действие</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.05]">
                              {rows.length === 0 ? (
                                <tr>
                                  <td
                                    colSpan={5}
                                    className="px-4 py-6 text-center text-xs text-slate-500"
                                  >
                                    {isSearching
                                      ? 'По поисковому запросу в этом опросе совпадений нет'
                                      : 'В этом опросе пока нет голосов'}
                                  </td>
                                </tr>
                              ) : (
                                rows.map((row) => {
                                  const valueTag = formatVoteValueLabel(
                                    row.pollType,
                                    row.voteValue
                                  );
                                  return (
                                    <tr key={row.voteId} className="hover:bg-white/[0.02]">
                                      <td className="font-mono-tabular whitespace-nowrap px-4 py-2.5 text-xs text-slate-400">
                                        {new Date(row.updatedAt).toLocaleString('ru-RU', {
                                          day: '2-digit',
                                          month: '2-digit',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </td>
                                      <td className="font-mono-tabular whitespace-nowrap px-4 py-2.5 text-xs text-slate-200">
                                        <button
                                          type="button"
                                          onClick={() => setSelectedUserId(row.telegramId)}
                                          className="text-sky-300 hover:underline"
                                          title="Открыть карточку проверки личности"
                                        >
                                          {row.telegramId}
                                        </button>
                                      </td>
                                      <td className="px-4 py-2.5 text-xs text-slate-200">
                                        <button
                                          type="button"
                                          onClick={() => setSelectedUserId(row.telegramId)}
                                          className="text-left hover:text-sky-300"
                                        >
                                          <div className="font-medium">
                                            {[row.firstName, row.lastName].filter(Boolean).join(' ')}
                                          </div>
                                          {row.username ? (
                                            <div className="text-sky-400">@{row.username}</div>
                                          ) : (
                                            <div className="text-slate-500">без @username</div>
                                          )}
                                        </button>
                                      </td>
                                      <td className="px-4 py-2.5 text-xs text-slate-200">
                                        <span className="font-mono-tabular text-sky-400 mr-1.5">
                                          #{row.displayNumber}
                                        </span>
                                        <span>{row.optionLabel}</span>
                                        {valueTag && (
                                          <span className="ml-2 font-mono-tabular text-[11px] text-amber-300">
                                            ({valueTag})
                                          </span>
                                        )}
                                      </td>
                                      <td className="whitespace-nowrap px-4 py-2.5 text-right">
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
                                  );
                                })
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PARTICIPANTS / IDENTITY VERIFICATION */}
      {activeTab === 'users' && (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 flex-1">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={usersSearch}
                  onChange={(e) => setUsersSearch(e.target.value)}
                  placeholder="Поиск по @юзу, Telegram ID, имени или выбору..."
                  className="w-full rounded-xl border border-white/10 bg-[#111520] py-2 pl-9 pr-3 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <select
                value={usersVoteFilter}
                onChange={(e) => setUsersVoteFilter(e.target.value as 'all' | 'voted' | 'no_votes')}
                aria-label="Фильтр участников"
                className="rounded-xl border border-white/10 bg-[#111520] px-3.5 py-2 text-sm text-slate-200 focus:border-sky-400 focus:outline-none"
              >
                <option value="all">Все участники ({users.length})</option>
                <option value="voted">Проголосовали</option>
                <option value="no_votes">Без голосов</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {filteredUsers.length === 0 ? (
              <div className="md:col-span-2 rounded-2xl border border-white/[0.08] bg-[#111520] px-6 py-12 text-center text-sm text-slate-400">
                Участников по выбранному фильтру не найдено
              </div>
            ) : (
              filteredUsers.map((u) => {
                const liveCheck = verifyCache[u.telegramId];
                const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ');

                return (
                  <div
                    key={u.telegramId}
                    className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#111520] p-5"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h3 className="font-display truncate text-base font-semibold text-slate-100">
                              {fullName}
                            </h3>
                            {liveCheck?.reachable && (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300"
                                title="Проверено через Telegram API"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" />
                                Проверен
                              </span>
                            )}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                            {u.username ? (
                              <a
                                href={`https://t.me/${u.username}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-sky-400 hover:text-sky-300"
                              >
                                <span>@{u.username}</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-slate-500">без @username</span>
                            )}
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <button
                              type="button"
                              onClick={() => void copyText(`id-${u.telegramId}`, u.telegramId)}
                              className="font-mono-tabular inline-flex items-center gap-1 text-slate-400 hover:text-slate-200"
                            >
                              <span>ID: {u.telegramId}</span>
                              {copiedTextKey === `id-${u.telegramId}` ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="font-mono-tabular text-right text-xs text-slate-400 shrink-0">
                          <div>{u.pollsCount} опрос.</div>
                          <div>{u.votesCount} отм.</div>
                        </div>
                      </div>

                      {u.votes.length > 0 && (
                        <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
                          {u.votes.slice(0, 3).map((v) => (
                            <div key={v.voteId} className="flex items-center justify-between gap-2 text-xs">
                              <span className="truncate text-slate-400">{v.pollTitle}</span>
                              <span className="shrink-0 text-slate-200">
                                <span className="font-mono-tabular text-sky-400 mr-1">
                                  #{v.displayNumber}
                                </span>
                                {v.optionLabel}
                              </span>
                            </div>
                          ))}
                          {u.votes.length > 3 && (
                            <p className="text-[11px] text-slate-500">
                              + ещё {u.votes.length - 3} записей...
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <span className="font-mono-tabular text-[11px] text-slate-500">
                        Вход: {new Date(u.lastLoginAt).toLocaleString('ru-RU')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedUserId(u.telegramId)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-400/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-400/20"
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        <span>Проверить юз и голоса</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 4: BACKGROUND MUSIC */}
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

      {/* IDENTITY VERIFICATION DRAWER / MODAL */}
      {inspectedUser && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
          onClick={() => {
            setSelectedUserId(null);
            setConfirmBulkAnnulUserId(null);
          }}
        >
          <div
            className="flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[#0D111A] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
              <div>
                <p className="text-xs font-medium text-sky-400">Проверка личности участника</p>
                <h2 className="font-display text-lg font-semibold text-slate-50">
                  {[inspectedUser.firstName, inspectedUser.lastName].filter(Boolean).join(' ')}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedUserId(null);
                  setConfirmBulkAnnulUserId(null);
                }}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
                aria-label="Закрыть панель проверки"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Telegram Identity Card */}
              <div className="rounded-2xl border border-white/[0.08] bg-[#111520] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-slate-400">Telegram ID:</span>
                      <button
                        type="button"
                        onClick={() => void copyText('drawer-id', inspectedUser.telegramId)}
                        className="font-mono-tabular inline-flex items-center gap-1 font-semibold text-slate-100 hover:text-sky-300"
                      >
                        <span>{inspectedUser.telegramId}</span>
                        {copiedTextKey === 'drawer-id' ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 text-slate-400" />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-slate-400">Юз (@username):</span>
                      {inspectedUser.username ? (
                        <a
                          href={`https://t.me/${inspectedUser.username}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-sky-400 hover:text-sky-300"
                        >
                          <span>@{inspectedUser.username}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-slate-500">не указан</span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={verifyingTgId === inspectedUser.telegramId}
                    onClick={() => void handleVerifyTelegramUser(inspectedUser.telegramId)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        verifyingTgId === inspectedUser.telegramId ? 'animate-spin' : ''
                      }`}
                    />
                    <span>Обновить из Telegram</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t border-white/[0.06] pt-3 text-xs text-slate-400">
                  <div>
                    Первый вход:{' '}
                    <span className="font-mono-tabular text-slate-300">
                      {new Date(inspectedUser.createdAt).toLocaleString('ru-RU')}
                    </span>
                  </div>
                  <div>
                    Последний визит:{' '}
                    <span className="font-mono-tabular text-slate-300">
                      {new Date(inspectedUser.lastLoginAt).toLocaleString('ru-RU')}
                    </span>
                  </div>
                </div>

                {verifyCache[inspectedUser.telegramId] && (
                  <div
                    className={`rounded-xl border p-3 text-xs space-y-1 ${
                      verifyCache[inspectedUser.telegramId].reachable
                        ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                        : 'border-amber-400/25 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    {verifyCache[inspectedUser.telegramId].reachable ? (
                      <>
                        <div className="font-semibold">
                          Аккаунт подтверждён через Telegram Bot API
                        </div>
                        <div>
                          Имя:{' '}
                          {[
                            verifyCache[inspectedUser.telegramId].firstName,
                            verifyCache[inspectedUser.telegramId].lastName,
                          ]
                            .filter(Boolean)
                            .join(' ')}{' '}
                          · Юз:{' '}
                          {verifyCache[inspectedUser.telegramId].username
                            ? `@${verifyCache[inspectedUser.telegramId].username}`
                            : 'скрыт/нет'}
                        </div>
                        {verifyCache[inspectedUser.telegramId].bio && (
                          <div className="text-emerald-100/80">
                            Био: {verifyCache[inspectedUser.telegramId].bio}
                          </div>
                        )}
                      </>
                    ) : (
                      <div>{verifyCache[inspectedUser.telegramId].errorMessage}</div>
                    )}
                  </div>
                )}
              </div>

              {/* User Vote History */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Все голоса участника ({inspectedUser.votes.length})
                  </h3>

                  {inspectedUser.votes.length > 0 && (
                    confirmBulkAnnulUserId === inspectedUser.telegramId ? (
                      <button
                        type="button"
                        onClick={() => void handleAnnulAllUserVotes(inspectedUser.telegramId)}
                        className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400"
                      >
                        Точно аннулировать все?
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmBulkAnnulUserId(inspectedUser.telegramId)}
                        className="rounded-lg border border-rose-500/25 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/10"
                      >
                        Аннулировать все голоса
                      </button>
                    )
                  )}
                </div>

                {inspectedUser.votes.length === 0 ? (
                  <div className="rounded-xl border border-white/[0.06] bg-[#111520] p-6 text-center text-xs text-slate-400">
                    Этот пользователь ещё не голосовал ни в одном опросе
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {inspectedUser.votes.map((v) => {
                      const valLabel = formatVoteValueLabel(v.pollType, v.voteValue);
                      return (
                        <div
                          key={v.voteId}
                          className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111520] p-3.5"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {v.optionImageUrl && (
                              <ThumbPreview
                                src={v.optionImageUrl}
                                alt={v.optionLabel}
                                className="h-11 w-14 shrink-0 rounded-lg border border-white/10 object-cover"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs text-slate-400">{v.pollTitle}</div>
                              <div className="mt-0.5 text-sm font-medium text-slate-100">
                                <span className="font-mono-tabular text-sky-400 mr-1.5">
                                  #{v.displayNumber}
                                </span>
                                {v.optionLabel}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                                <span className="font-mono-tabular">
                                  {new Date(v.updatedAt).toLocaleString('ru-RU')}
                                </span>
                                {valLabel && (
                                  <span className="font-mono-tabular text-amber-300">{valLabel}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleAnnulVote(v.voteId)}
                            className="shrink-0 rounded-lg border border-rose-500/20 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                          >
                            Снять
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
