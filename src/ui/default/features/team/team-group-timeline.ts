import type { TeamGroupMessage, TeamGroupReply } from '../../../../shared/contracts/team-group.ts';

export type TeamGroupTimelineEntry =
  | {
      kind: 'message';
      sortKey: number;
      messageIndex: number;
      replyIndex: number;
      message: TeamGroupMessage;
      previousMessageAt?: number | undefined;
    }
  | {
      kind: 'reply';
      sortKey: number;
      messageIndex: number;
      replyIndex: number;
      reply: TeamGroupReply;
    };

/** Orders group messages and replies by sequence while keeping retried replies in their original slot. */
export function teamGroupTimeline(
  messages: readonly TeamGroupMessage[] | undefined,
): TeamGroupTimelineEntry[] {
  if (!messages?.length) return [];
  const items: TeamGroupTimelineEntry[] = [];
  for (const [messageIndex, message] of messages.entries()) {
    items.push({
      kind: 'message',
      sortKey: message.sequence,
      messageIndex,
      replyIndex: -1,
      message,
    });
    for (const [replyIndex, reply] of message.replies.entries()) {
      if (
        reply.status === 'queued' ||
        (reply.attempt === 0 && (reply.status === 'paused' || reply.status === 'cancelled'))
      )
        continue;
      let sortKey = reply.publishedSequence;
      if (reply.attempt > 1) {
        // First claims start at 1. Retries stay beside their original slot, while
        // first publications keep their sequence so guidance remains interleaved.
        const previous = message.replies
          .slice(0, replyIndex)
          .findLast((sibling) => sibling.attempt === 1 && sibling.publishedSequence !== null);
        sortKey = (previous?.publishedSequence ?? message.sequence) + 0.5;
      }
      if (sortKey === null) {
        const nextPublished = message.replies
          .slice(replyIndex + 1)
          .find((sibling) => sibling.attempt === 1 && sibling.publishedSequence !== null);
        if (nextPublished) sortKey = nextPublished.publishedSequence! - 0.5;
        else {
          const nextBatch = messages
            .slice(messageIndex + 1)
            .find((other) => other.replies.length > 0);
          sortKey = nextBatch ? nextBatch.sequence - 0.5 : Number.MAX_SAFE_INTEGER;
        }
      }
      items.push({ kind: 'reply', sortKey, messageIndex, replyIndex, reply });
    }
  }
  items.sort(
    (a, b) =>
      a.sortKey - b.sortKey || a.messageIndex - b.messageIndex || a.replyIndex - b.replyIndex,
  );
  let previousMessageAt: number | undefined;
  for (const item of items) {
    if (item.kind === 'message') {
      item.previousMessageAt = previousMessageAt;
      previousMessageAt = item.message.createdAt;
    }
  }
  return items;
}
