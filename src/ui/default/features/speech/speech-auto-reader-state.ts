import type { ChatMessage } from '../../../../shared/contracts/chat.ts';
import { SPEECH_MAX_TEXT_CHARS } from '../../../../shared/contracts/speech.ts';

export interface AutoReadTarget {
  sessionId: string;
  messageId: string;
  partId: string;
  text: string;
}

export interface AutoReaderRecord {
  sessionId: string | null | undefined;
  ready: boolean;
  enteredAt: number;
  baselineSequence: number;
  lastFreshRunId: string | null;
  known: Set<string>;
  /** 本视图内刚发起的运行，不因快照异步返回耗时而被当作历史消息跳过。 */
  freshRunIds: Set<string>;
  /** 正在观察的助手消息及其已处理（已入队或已跳过）的正文分块。 */
  watched: Map<string, Set<string>>;
}

export function emptyAutoReaderRecord(now = Date.now()): AutoReaderRecord {
  return {
    sessionId: undefined,
    ready: false,
    enteredAt: now,
    baselineSequence: -1,
    lastFreshRunId: null,
    known: new Set(),
    freshRunIds: new Set(),
    watched: new Map(),
  };
}

export function isReadableAssistantMessage(
  message: Pick<ChatMessage, 'role' | 'source' | 'teamReceiptOnly' | 'command'>,
): boolean {
  return (
    message.role === 'assistant' &&
    !message.teamReceiptOnly &&
    message.source !== 'command-notification' &&
    message.command?.modelVisible !== false
  );
}

/**
 * 主会话与团队私聊自动朗读状态机：
 * 只观察进入当前会话后新到达的可读助手正文分块；会话异步加载首帧等待真实快照就绪后再建立基线。
 */
export function collectAutoReads(
  current: AutoReaderRecord,
  input: {
    sessionId: string | null;
    messages: readonly ChatMessage[];
    loading?: boolean;
    readable: boolean;
    freshRunId?: string | null;
    now?: number;
  },
): { record: AutoReaderRecord; stop: boolean; reads: AutoReadTarget[] } {
  const {
    sessionId,
    messages,
    loading = false,
    readable,
    freshRunId = null,
    now = Date.now(),
  } = input;
  let record = current;
  let stop = false;

  if (record.sessionId !== sessionId) {
    stop = record.sessionId !== undefined;
    record = {
      sessionId,
      ready: sessionId === null,
      enteredAt: now,
      baselineSequence: -1,
      lastFreshRunId: null,
      known: new Set(),
      freshRunIds: new Set(),
      watched: new Map(),
    };
  }
  if (freshRunId && freshRunId !== record.lastFreshRunId) {
    record.lastFreshRunId = freshRunId;
    record.freshRunIds.add(freshRunId);
  }
  if (!sessionId) return { record, stop, reads: [] };

  const foreign = messages.some((m) => m.sessionId !== sessionId);
  if (!record.ready) {
    // 切换已有会话时首帧往往处于异步加载且消息为空；等真实快照就绪后再建立基线。
    // 新建主会话发送首条消息时，本地已先写入本会话占位消息（messages 非空），可直接建基线。
    if (foreign || (loading && messages.length === 0)) return { record, stop, reads: [] };
    record.ready = true;
    for (const message of messages) {
      record.known.add(message.messageId);
      if (record.freshRunIds.has(message.runId)) {
        if (message.role === 'assistant') record.watched.set(message.messageId, new Set());
      } else {
        record.baselineSequence = Math.max(record.baselineSequence, message.sequence);
        if (message.role === 'assistant' && message.status === 'partial') {
          record.watched.set(
            message.messageId,
            new Set(message.parts.filter((p) => p.state === 'complete').map((p) => p.partId)),
          );
        }
      }
    }
  } else if (foreign) {
    return { record, stop, reads: [] };
  }

  const reads: AutoReadTarget[] = [];
  const previousBaseline = record.baselineSequence;
  for (const message of messages) {
    if (!record.known.has(message.messageId)) {
      record.known.add(message.messageId);
      const fresh =
        record.freshRunIds.has(message.runId) ||
        (message.sequence > previousBaseline && message.createdAt >= record.enteredAt);
      if (message.role === 'assistant' && fresh) {
        record.watched.set(message.messageId, new Set());
      }
    }
    record.baselineSequence = Math.max(record.baselineSequence, message.sequence);
    const handled = record.watched.get(message.messageId);
    if (!handled) continue;
    const allow = readable && isReadableAssistantMessage(message);
    for (const part of [...message.parts].sort((a, b) => a.ordinal - b.ordinal)) {
      if (part.kind !== 'text' || part.state !== 'complete' || handled.has(part.partId)) continue;
      handled.add(part.partId);
      if (allow && part.text.trim()) {
        reads.push({
          sessionId: message.sessionId,
          messageId: message.messageId,
          partId: part.partId,
          text: part.text.slice(0, SPEECH_MAX_TEXT_CHARS),
        });
      }
    }
    if (message.status !== 'partial') {
      record.watched.delete(message.messageId);
      record.freshRunIds.delete(message.runId);
    }
  }
  while (record.known.size > 512) record.known.delete(record.known.values().next().value!);
  while (record.freshRunIds.size > 64)
    record.freshRunIds.delete(record.freshRunIds.values().next().value!);
  return { record, stop, reads };
}
