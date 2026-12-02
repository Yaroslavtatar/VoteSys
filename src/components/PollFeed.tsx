import { motion } from 'motion/react';
import { PollCard, type VotePayload } from './PollCard';
import type { PollDTO, PollType } from '../types';

interface PollFeedProps {
  polls: PollDTO[];
  filter: 'all' | PollType;
  submittingPollId: number | null;
  onOpenPage: (slug: string) => void;
  onVote: (pollId: number, payload: VotePayload) => Promise<void>;
  onUnvote: (pollId: number) => Promise<void>;
}

export function PollFeed({
  polls,
  filter,
  submittingPollId,
  onOpenPage,
  onVote,
  onUnvote,
}: PollFeedProps) {
  const visiblePolls = polls.filter((p) => (filter === 'all' ? true : p.type === filter));

  if (visiblePolls.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="mx-auto max-w-3xl rounded-2xl border border-white/[0.08] bg-[#111520]/80 px-5 py-14 text-center sm:px-6 sm:py-16"
      >
        <p className="font-display text-lg font-medium text-slate-200">
          В этой категории пока нет голосований
        </p>
        <p className="mt-2 text-sm text-slate-400">
          Новые опросы, баттлы и фото-галереи появятся здесь сразу после публикации.
        </p>
      </motion.div>
    );
  }

  return (
    <div className="space-y-12 sm:space-y-16">
      {visiblePolls.map((poll, idx) => (
        <motion.div
          key={poll.id}
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: 0.35,
            delay: Math.min(idx * 0.08, 0.24),
            ease: [0.16, 1, 0.3, 1],
          }}
        >
          <PollCard
            poll={poll}
            isSubmitting={submittingPollId === poll.id}
            showDedicatedLink
            onOpenPage={onOpenPage}
            onVote={onVote}
            onUnvote={onUnvote}
          />
        </motion.div>
      ))}
    </div>
  );
}
