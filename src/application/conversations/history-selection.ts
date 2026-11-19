import type { ChatMessage } from '../../shared/contracts/chat.ts';
import type {
  ConversationStore,
  MessageCursor,
  MessageSummary,
} from '../ports/conversation-store.ts';
import type { ContextArchiveStore } from '../ports/context-archive-store.ts';
import { ContextHistoryTooLargeError, ContextNoBoundaryError } from './context-compaction.ts';
import type { HistoryGroup } from './history-projection.ts';

const MAX_HISTORY_MESSAGES = 2048;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;

type OldestBatch = { kind: 'oldest' };
type ArchiveBoundary = { kind: 'archive'; throughSequence: number };
type Selected = { kind: 'selected'; records: MessageSummary[] };
// Consume model-visible records newest first, so tool messages inside a turn never count as turns.
export function olderThanRecentTurns(keepTurns: number) {
  let remaining = keepTurns;
  return (message: Pick<MessageSummary, 'role' | 'status'>) => {
    if (message.status === 'partial') return false;
    if (message.role === 'user') {
      remaining--;
      return false;
    }
    return remaining <= 0;
  };
}

type PageStore = Pick<ConversationStore, 'listMessages' | 'listOldestMessages'>;

/** Find the protected tail using only message metadata, including when the body exceeds the read budget. */
export async function readTailBoundary(
  store: PageStore,
  sessionId: string,
  inputMessageId: string,
  afterSequence: number,
  keepTurns: number,
  indexOverflowLimit?: number,
) {
  const eligible = olderThanRecentTurns(keepTurns);
  let before: MessageCursor | undefined;
  let lastAssistant: number | undefined;
  let contentLength = 0;
  for (;;) {
    const page = await store.listMessages({
      sessionId,
      limit: 100,
      modelHistory: true,
      ...(before ? { before } : {}),
    });
    for (const message of [...page.items].reverse()) {
      if (message.sequence <= afterSequence) break;
      if (message.messageId === inputMessageId || message.status === 'partial') continue;
      if (eligible(message)) return message.sequence;
      if (message.role === 'assistant') lastAssistant ??= message.sequence;
      contentLength += message.contentLength;
    }
    if (!page.nextCursor || (page.items[0]?.sequence ?? afterSequence) <= afterSequence) break;
    before = page.nextCursor;
  }
  if (indexOverflowLimit !== undefined && Math.ceil(contentLength / 3) >= indexOverflowLimit)
    return lastAssistant ?? afterSequence;
  return afterSequence;
}

async function recentRecords(
  store: PageStore,
  sessionId: string,
  inputMessageId: string,
  afterSequence: number,
): Promise<Selected | OldestBatch> {
  const selected: MessageSummary[] = [];
  let totalLength = 0;
  let before: MessageCursor | undefined;
  while (true) {
    const page = await store.listMessages({
      sessionId,
      modelHistory: true,
      limit: 100,
      ...(before ? { before } : {}),
    });
    for (const message of [...page.items].reverse()) {
      if (message.sequence <= afterSequence) {
        return { kind: 'selected', records: selected.reverse() };
      }
      if (message.messageId === inputMessageId || message.status === 'partial') continue;
      if (
        selected.length >= MAX_HISTORY_MESSAGES ||
        totalLength + message.contentLength > MAX_HISTORY_BYTES
      )
        return { kind: 'oldest' };
      selected.push(message);
      totalLength += message.contentLength;
    }
    if (!page.nextCursor) break;
    before = page.nextCursor;
  }
  return { kind: 'selected', records: selected.reverse() };
}

async function oldestRecords(
  store: PageStore,
  sessionId: string,
  beforeSequence: number,
  afterSequence: number,
  archiveEnabled: boolean,
): Promise<Selected | ArchiveBoundary> {
  const oldest = await store.listOldestMessages({
    sessionId,
    afterSequence,
    beforeSequence,
    limit: 100,
    includeInterrupted: true,
  });
  if (archiveEnabled) {
    // Frozen sources are read by the archive repository, never from projected model history.
    const boundary = oldest.findLast(
      (message) => message.role === 'assistant' && message.status !== 'partial',
    );
    if (!boundary) throw new ContextNoBoundaryError();
    return { kind: 'archive', throughSequence: boundary.sequence };
  }
  let length = 0;
  const bounded = [];
  for (const message of oldest) {
    length += message.contentLength;
    if (length > MAX_HISTORY_BYTES) break;
    bounded.push(message);
  }
  const boundary = bounded.findLastIndex(
    (message) => message.role === 'assistant' && message.status !== 'partial',
  );
  if (boundary < 0) throw new ContextHistoryTooLargeError();
  return { kind: 'selected', records: bounded.slice(0, boundary + 1) };
}

export async function selectHistory(input: {
  store: PageStore;
  loadMessage: (id: string) => Promise<ChatMessage>;
  project: (message: ChatMessage) => Promise<HistoryGroup>;
  measureHistory?: ContextArchiveStore['measureContextArchiveHistory'] | undefined;
  indexed: boolean;
  /** Inclusive cap when reading an oldest batch. */
  throughSequence?: number | undefined;
  sessionId: string;
  inputMessageId: string;
  runId: string;
  afterSequence: number;
  oldestOnly: boolean;
}): Promise<OldestBatch | ArchiveBoundary | { kind: 'groups'; groups: HistoryGroup[] }> {
  const { store, sessionId, inputMessageId, afterSequence, oldestOnly } = input;
  let selected: Selected | OldestBatch | ArchiveBoundary;
  if (oldestOnly) {
    if (!store.listOldestMessages) throw new ContextHistoryTooLargeError();
    const current = await input.loadMessage(inputMessageId);
    selected = await oldestRecords(
      store,
      sessionId,
      Math.min(current.sequence, (input.throughSequence ?? Infinity) + 1),
      afterSequence,
      input.indexed,
    );
  } else {
    if (input.measureHistory) {
      const size = await input.measureHistory({ runId: input.runId, afterSequence });
      if (size.bytes > MAX_HISTORY_BYTES || size.messageCount > MAX_HISTORY_MESSAGES)
        return { kind: 'oldest' };
    }
    selected = await recentRecords(store, sessionId, inputMessageId, afterSequence);
  }
  if (selected.kind !== 'selected') return selected;
  // The normal path has passed preflight. Read oldest batches incrementally until the projected byte limit.
  const loaded = oldestOnly
    ? []
    : await Promise.all(selected.records.map(({ messageId }) => input.loadMessage(messageId)));
  const groups: HistoryGroup[] = [];
  let totalBytes = 0;
  for (const [index, record] of selected.records.entries()) {
    const message = loaded[index] ?? (await input.loadMessage(record.messageId));
    const group = await input.project(message);
    if (totalBytes + group.bytes > MAX_HISTORY_BYTES) {
      if (!oldestOnly) return { kind: 'oldest' };
      break;
    }
    groups.push(group);
    totalBytes += group.bytes;
  }
  return { kind: 'groups', groups };
}
