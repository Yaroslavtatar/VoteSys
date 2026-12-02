export type PollType =
  | 'photo_gallery'
  | 'standard'
  | 'multiple_choice'
  | 'rating'
  | 'battle'
  | 'ranked';

export type PollStatus = 'active' | 'paused' | 'ended';

export interface TelegramUser {
  telegramId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  photoUrl: string | null;
}

export interface UserSelectionDTO {
  optionId: number;
  value: number;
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
  averageScore?: number;
  points?: number;
  firstPlaceCount?: number;
}

export interface PollDTO {
  id: number;
  slug: string;
  title: string;
  description: string | null;
  type: PollType;
  status: PollStatus;
  isPublicInFeed: boolean;
  allowVoteChange: boolean;
  maxChoices: number;
  ratingScale: 5 | 10;
  createdAt: string;
  totalVoters: number;
  totalVotes: number;
  userVoteOptionId: number | null;
  userSelections: UserSelectionDTO[];
  hasVoted: boolean;
  resultsRevealed: boolean;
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
  pollSlug: string;
  pollTitle: string;
  pollType: PollType;
  optionId: number;
  displayNumber: string;
  optionLabel: string;
  voteValue: number;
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

export interface AdminUserVoteItem {
  voteId: number;
  pollId: number;
  pollSlug: string;
  pollTitle: string;
  pollType: PollType;
  pollStatus: PollStatus;
  optionId: number;
  displayNumber: string;
  optionLabel: string;
  optionImageUrl: string | null;
  voteValue: number;
  updatedAt: string;
}

export interface AdminUserIdentityDTO {
  telegramId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  createdAt: string;
  lastLoginAt: string;
  pollsCount: number;
  votesCount: number;
  votes: AdminUserVoteItem[];
}

export interface TelegramVerifyResultDTO {
  reachable: boolean;
  checkedAt: string;
  telegramId: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  hasPrivateForwards: boolean;
  changedFields: string[];
  errorMessage?: string;
}

export interface BotReminderStatsDTO {
  botReady: boolean;
  botUsername: string | null;
  reachableUsersCount: number;
  remindersEnabledCount: number;
  autoRemindEnabled: boolean;
  remindIntervalHours: number;
}

export interface BotRemindResponseDTO {
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  targetUsersCount: number;
}
