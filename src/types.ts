export type PollType = 'photo_gallery' | 'standard';

export interface TelegramUser {
  telegramId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  photoUrl: string | null;
}

export interface PollOptionDTO {
  id: number;
  pollId: number;
  sortOrder: number;
  displayNumber: string;
  label: string;
  subtitle: string | null;
  imageUrl: string | null;
  voteCount?: number;
  percentage?: number;
}

export interface PollDTO {
  id: number;
  title: string;
  description: string | null;
  type: PollType;
  isActive: boolean;
  allowVoteChange: boolean;
  createdAt: string;
  totalVotes: number;
  userVoteOptionId: number | null;
  hasVoted: boolean;
  options: PollOptionDTO[];
}

export interface MusicTrackDTO {
  id: number;
  title: string;
  artist: string | null;
  audioUrl: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface MusicSettingsDTO {
  enabled: boolean;
  autoplay: boolean;
  loop: boolean;
  volume: number;
  tracks: MusicTrackDTO[];
}

export interface PublicConfigDTO {
  telegramBotConfigured: boolean;
  telegramBotUsername: string | null;
  music: MusicSettingsDTO;
}

export interface BotAuthStartDTO {
  token: string;
  code: string;
  clientSecret: string;
  botUsername: string;
  deepLink: string;
  expiresInSeconds: number;
}

export interface AdminVoteAuditRow {
  voteId: number;
  pollId: number;
  pollTitle: string;
  optionId: number;
  displayNumber: string;
  optionLabel: string;
  telegramId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminStatusDTO {
  authenticated: boolean;
  needsPasswordSetup: boolean;
  envPasswordConfigured: boolean;
  envAdminIdsConfigured: boolean;
  telegramBotConfigured: boolean;
  telegramUser: TelegramUser | null;
  telegramAllowedForAdmin: boolean;
  claimedAdminTelegramId: string | null;
}
