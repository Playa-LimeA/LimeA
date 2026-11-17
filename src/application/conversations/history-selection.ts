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
type PageStore = Pick<ConversationStore, 'listMessages' | 'listOldestMessages'>;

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
        return { kind: 'selected', records: selected };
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
  return { kind: 'selected', records: selected };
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
    (message) => message.role === 'assistant' && message.status === 'complete',
  );
  if (boundary < 0) throw new ContextHistoryTooLargeError();
  return { kind: 'selected', records: bounded.slice(0, boundary + 1).reverse() };
}

export async function selectHistory(input: {
  store: PageStore;
  loadMessage: (id: string) => Promise<ChatMessage>;
  project: (message: ChatMessage) => Promise<HistoryGroup>;
  archive?: { measureHistory: ContextArchiveStore['measureContextArchiveHistory'] } | undefined;
  sessionId: string;
  inputMessageId: string;
  runId: string;
  afterSequence: number;
  oldestOnly: boolean;
}): Promise<OldestBatch | ArchiveBoundary | { kind: 'groups'; groups: HistoryGroup[] }> {
  const { store, sessionId, inputMessageId, afterSequence, oldestOnly, archive } = input;
  let selected: Selected | OldestBatch | ArchiveBoundary;
  if (oldestOnly) {
    if (!store.listOldestMessages) throw new ContextHistoryTooLargeError();
    const current = await input.loadMessage(inputMessageId);
    selected = await oldestRecords(
      store,
      sessionId,
      current.sequence,
      afterSequence,
      Boolean(archive),
    );
  } else {
    if (archive) {
      const size = await archive.measureHistory({ runId: input.runId, afterSequence });
      if (size.bytes > MAX_HISTORY_BYTES || size.messageCount > MAX_HISTORY_MESSAGES)
        return { kind: 'oldest' };
    }
    selected = await recentRecords(store, sessionId, inputMessageId, afterSequence);
  }
  if (selected.kind !== 'selected') return selected;
  const loaded = await Promise.all(
    selected.records.map(({ messageId }) => input.loadMessage(messageId)),
  );
  const groups: HistoryGroup[] = [];
  let totalBytes = 0;
  for (const message of loaded) {
    const group = await input.project(message);
    if (totalBytes + group.bytes > MAX_HISTORY_BYTES) {
      if (!oldestOnly) return { kind: 'oldest' };
      if (group.bytes > MAX_HISTORY_BYTES) throw new ContextHistoryTooLargeError();
      // 从新到旧收取整组，先给最早的一批做摘要；提交后重新读取较新组。
      while (totalBytes + group.bytes > MAX_HISTORY_BYTES) totalBytes -= groups.shift()!.bytes;
    }
    groups.push(group);
    totalBytes += group.bytes;
  }
  return { kind: 'groups', groups: groups.reverse() };
}
