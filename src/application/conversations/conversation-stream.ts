import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { UIMessageChunk } from 'ai';
import type { RunEvent } from '../../harness/index.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ChatConversationSnapshot,
  ChatMessage,
  ChatMessagePart,
  ChatStreamFrame,
} from '../../shared/contracts/chat.ts';
import { ChatServiceError } from './chat-service.ts';
import { MAX_CONVERSATION_SUBSCRIPTIONS } from '../../shared/contracts/message-limits.ts';

import { toolUpdateChunks } from './tool-view.ts';
import type { ModelRetryState } from '../../shared/contracts/model-attempts.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';

const FRAME_INTERVAL_MS = 16;
const FRAME_TEXT_BYTES = 65_536;
const SNAPSHOT_ATTEMPTS = 4;
const openSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    subscriptionId: z.string().min(1).max(128),
    limit: z.number().int().min(1).max(100).default(32),
  })
  .strict();

interface LiveMessage {
  contextCompaction?: ContextCompactionProgress;
  modelRequest?: ModelRetryState;
  messageId: string;
  runId: string;
  parts: ChatMessagePart[];
  status: ChatMessage['status'];
  unconfirmed?: boolean;
  errorCode?: string;
}
interface PendingFrame {
  fromSequence: number;
  toSequence: number;
  message: LiveMessage;
  chunks: UIMessageChunk[];
  bytes: number;
}
interface SessionStream {
  sequence: number;
  subscriptions: Set<string>;
  pendingOpens: number;
  live?: LiveMessage;
  pending?: PendingFrame;
  timer?: ReturnType<typeof setTimeout>;
}

/** 只投影内核事实，保持订阅快照与已发布增量的同一顺序边界。 */
export function createConversationStream(options: {
  store: ConversationStore;
  emit: (event: ChatStreamFrame) => void;
}) {
  const epoch = randomUUID();
  let nextSequence = 0;
  let closed = false;
  const sessions = new Map<string, SessionStream>();
  const subscriptions = new Map<string, { sessionId: string; token: object }>();
  const encoder = new TextEncoder();
  const stateOf = (sessionId: string): SessionStream => {
    let value = sessions.get(sessionId);
    if (!value) {
      // 新订阅从当前全局水位建立基线，已释放会话不会重用旧序号。
      value = { sequence: nextSequence, subscriptions: new Set(), pendingOpens: 0 };
      sessions.set(sessionId, value);
    }
    return value;
  };
  const releaseIdle = (sessionId: string, state: SessionStream): void => {
    if (
      !state.subscriptions.size &&
      !state.pendingOpens &&
      state.live?.status !== 'partial' &&
      !state.live?.unconfirmed &&
      !state.pending
    )
      if (sessions.get(sessionId) === state) sessions.delete(sessionId);
  };
  const flush = (sessionId: string, state: SessionStream, release = true): void => {
    if (state.timer) clearTimeout(state.timer);
    delete state.timer;
    const pending = state.pending;
    delete state.pending;
    if (pending) {
      const parts = pending.message.parts.map(({ text: _text, ...part }) => ({ ...part }));
      for (const subscriptionId of state.subscriptions) {
        try {
          options.emit({
            type: 'message-stream',
            version: 1,
            epoch,
            subscriptionId,
            sessionId,
            runId: pending.message.runId,
            messageId: pending.message.messageId,
            fromSequence: pending.fromSequence,
            toSequence: pending.toSequence,
            chunks: structuredClone(pending.chunks),
            parts: structuredClone(parts),
            status: pending.message.status,
            ...(pending.message.contextCompaction
              ? { contextCompaction: structuredClone(pending.message.contextCompaction) }
              : {}),
            ...(pending.message.modelRequest
              ? { modelRequest: structuredClone(pending.message.modelRequest) }
              : {}),
            ...(pending.message.errorCode ? { errorCode: pending.message.errorCode } : {}),
          });
        } catch {
          // 展示通道故障不改变执行事实；界面重开时使用快照恢复。
        }
      }
    }
    if (release) releaseIdle(sessionId, state);
  };
  const publish = (
    sessionId: string,
    state: SessionStream,
    fromSequence: number,
    chunks: UIMessageChunk[],
  ): void => {
    if (!state.subscriptions.size) return;
    const message = state.live!;
    if (state.pending && state.pending.message.messageId !== message.messageId)
      flush(sessionId, state);
    const pending = (state.pending ??= {
      fromSequence,
      toSequence: state.sequence,
      message,
      chunks: [],
      bytes: 0,
    });
    pending.toSequence = state.sequence;
    pending.message = message;
    for (const chunk of chunks) {
      const previous = pending.chunks.at(-1);
      if (
        (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') &&
        previous?.type === chunk.type &&
        previous.id === chunk.id
      )
        previous.delta += chunk.delta;
      else pending.chunks.push(chunk);
      if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')
        pending.bytes += encoder.encode(chunk.delta).byteLength;
    }
    if (pending.bytes >= FRAME_TEXT_BYTES || message.status !== 'partial') flush(sessionId, state);
    else state.timer ??= setTimeout(() => flush(sessionId, state), FRAME_INTERVAL_MS);
  };
  const closeSubscription = (subscriptionId: string): void => {
    const owner = subscriptions.get(subscriptionId);
    if (!owner) return;
    const { sessionId } = owner;
    subscriptions.delete(subscriptionId);
    const state = sessions.get(sessionId);
    if (!state) return;
    state.subscriptions.delete(subscriptionId);
    if (!state.subscriptions.size) {
      if (state.timer) clearTimeout(state.timer);
      delete state.timer;
      delete state.pending;
    }
    releaseIdle(sessionId, state);
  };

  return {
    apply(event: RunEvent): void {
      if (closed || event.type === 'output-delta') return;
      if (
        event.type === 'context-compaction-updated' &&
        (event.state.sessionId !== event.sessionId || event.state.runId !== event.runId)
      )
        throw new Error('invalid-compaction-projection');
      const state = stateOf(event.sessionId);
      if (state.live && state.live.messageId !== event.messageId)
        flush(event.sessionId, state, false);
      const fresh = !state.live || state.live.messageId !== event.messageId;
      const live = fresh
        ? { messageId: event.messageId, runId: event.runId, parts: [], status: 'partial' as const }
        : state.live!;
      state.live = live;
      const chunks: UIMessageChunk[] = fresh ? [{ type: 'start', messageId: event.messageId }] : [];
      const fromSequence = state.sequence;
      if (event.type === 'context-compaction-updated') {
        if (live.status !== 'partial') return;
        if (live.contextCompaction && event.state.revision <= live.contextCompaction.revision)
          return;
        live.contextCompaction = structuredClone(event.state);
      } else if (event.type === 'model-request-updated') {
        if (live.modelRequest && event.state.revision <= live.modelRequest.revision) return;
        live.modelRequest = structuredClone(event.state);
      } else if (event.type === 'part-started') {
        live.parts.push({ ...event.part });
        if (event.part.kind === 'search')
          chunks.push({ type: 'data-native-search', id: event.part.partId, data: event.part.text });
        else if (event.part.kind === 'tool')
          chunks.push({
            type: 'tool-input-start',
            toolCallId: event.part.partId,
            toolName: event.part.tool!.name,
            dynamic: true,
          });
        else
          chunks.push({
            type: event.part.kind === 'text' ? 'text-start' : 'reasoning-start',
            id: event.part.partId,
          });
      } else if (event.type === 'part-delta') {
        const part = live.parts.find((value) => value.partId === event.partId);
        if (!part || part.state !== 'streaming' || part.text.length !== event.offset)
          throw new Error('invalid-conversation-projection');
        part.text += event.delta;
        if (part.tool) part.tool.inputText = part.text;
        if (part.kind === 'tool')
          chunks.push({
            type: 'tool-input-delta',
            toolCallId: part.partId,
            inputTextDelta: event.delta,
          });
        else
          chunks.push({
            type: part.kind === 'text' ? 'text-delta' : 'reasoning-delta',
            id: part.partId,
            delta: event.delta,
          });
      } else if (event.type === 'part-ended') {
        const index = live.parts.findIndex((value) => value.partId === event.part.partId);
        if (index < 0) throw new Error('invalid-conversation-projection');
        live.parts[index] = { ...event.part };
        if (event.part.kind !== 'tool' && event.part.kind !== 'search')
          chunks.push({
            type: event.part.kind === 'text' ? 'text-end' : 'reasoning-end',
            id: event.part.partId,
          });
      } else if (event.type === 'attempt-output-recovered') {
        for (const recovered of event.parts) {
          const part = live.parts.find((value) => value.partId === recovered.partId);
          if (
            !part ||
            part.kind !== 'reasoning' ||
            part.attemptId !== recovered.attemptId ||
            part.state === 'streaming'
          )
            throw new Error('invalid-conversation-projection');
          part.recoveryExcluded = true;
        }
      } else if (event.type === 'tool-updated') {
        const index = live.parts.findIndex((part) => part.partId === event.part.partId);
        const previous = live.parts[index];
        if (!previous || previous.tool?.executionId !== event.part.tool?.executionId)
          throw new Error('invalid-tool-projection');
        chunks.push(...toolUpdateChunks(event.part, previous));
        live.parts[index] = structuredClone(event.part);
      } else {
        for (const part of event.parts)
          if (part.kind === 'tool')
            chunks.push(
              ...toolUpdateChunks(
                part,
                live.parts.find((value) => value.partId === part.partId),
              ),
            );
        live.parts = structuredClone(event.parts);
        live.unconfirmed = event.type === 'run-unconfirmed';
        live.status =
          event.type === 'run-finished' && event.status === 'completed'
            ? 'complete'
            : 'interrupted';
        if (event.errorCode) live.errorCode = event.errorCode;
        else delete live.errorCode;
        chunks.push(
          event.type === 'run-finished' && event.status === 'cancelled'
            ? { type: 'abort', reason: 'cancelled' }
            : { type: 'finish', finishReason: live.status === 'complete' ? 'stop' : 'error' },
        );
      }
      state.sequence = ++nextSequence;
      publish(event.sessionId, state, fromSequence, chunks);
      releaseIdle(event.sessionId, state);
    },
    async open(input: {
      sessionId: string;
      subscriptionId: string;
      limit?: number;
    }): Promise<ChatConversationSnapshot> {
      const result = openSchema.safeParse(input);
      if (!result.success)
        throw new ChatServiceError('invalid-conversation-subscription', '会话订阅参数无效');
      if (closed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
      const { sessionId, subscriptionId, limit } = result.data;
      if (subscriptions.has(subscriptionId))
        throw new ChatServiceError('subscription-conflict', '会话订阅标识已使用');
      if (subscriptions.size >= MAX_CONVERSATION_SUBSCRIPTIONS)
        throw new ChatServiceError('subscription-limit-exceeded', '会话订阅数量超过上限');
      const state = stateOf(sessionId);
      const token = {};
      state.pendingOpens++;
      state.subscriptions.add(subscriptionId);
      subscriptions.set(subscriptionId, { sessionId, token });
      try {
        const session = await options.store.getSession(sessionId);
        if (!session) throw new ChatServiceError('session-missing', '会话不存在');
        for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt++) {
          const readingMessageId = state.live?.messageId;
          const [page, active] = await Promise.all([
            options.store.listMessages({ sessionId, limit }),
            options.store.getActiveRun(sessionId),
          ]);
          const items: ChatMessage[] = await Promise.all(
            page.items.map(async ({ messageId }) => {
              const value = await options.store.getMessage(messageId);
              if (!value) throw new ChatServiceError('message-missing', '消息不存在');
              return structuredClone(value);
            }),
          );
          // 快速失败可能发生在新订阅建立之前；从持久化的最新运行恢复错误提示。
          const latest = items.at(-1);
          const latestRun =
            latest?.role === 'assistant' && latest.status === 'interrupted'
              ? await options.store.getRun?.(latest.runId)
              : null;
          if (closed || subscriptions.get(subscriptionId)?.token !== token)
            throw new ChatServiceError('subscription-closed', '会话订阅已关闭');
          // 读取途中可能刚产生下一轮。不能声称含有尚未装入消息页的增量。
          const candidate = state.live;
          if (
            (candidate &&
              candidate.messageId !== readingMessageId &&
              !items.some((message) => message.messageId === candidate.messageId)) ||
            (candidate?.status === 'partial' &&
              (!items.some((message) => message.messageId === candidate.messageId) ||
                active?.outputMessageId !== candidate.messageId)) ||
            (active && !items.some((message) => message.messageId === active.outputMessageId))
          )
            continue;
          // 把待发布批次切在快照水位上，接续帧不会横跨快照边界。
          flush(sessionId, state, false);
          if (closed || subscriptions.get(subscriptionId)?.token !== token)
            throw new ChatServiceError('subscription-closed', '会话订阅已关闭');
          const afterFlush = state.live;
          if (
            (afterFlush &&
              afterFlush.messageId !== readingMessageId &&
              !items.some((message) => message.messageId === afterFlush.messageId)) ||
            (afterFlush?.status === 'partial' &&
              (!items.some((message) => message.messageId === afterFlush.messageId) ||
                active?.outputMessageId !== afterFlush.messageId)) ||
            (active && !items.some((message) => message.messageId === active.outputMessageId))
          )
            continue;
          // 此同步捕获点同时取得累计尾部和其实际水位，不能用数据库旧快照加新计数。
          const live = state.live ? structuredClone(state.live) : undefined;
          const saved = live
            ? items.find((message) => message.messageId === live.messageId)
            : undefined;
          if (live?.unconfirmed && saved && saved.status !== 'partial') {
            // 后续核对已有持久终态时，丢弃未确认展示副本，以数据库事实恢复。
            live.parts = structuredClone(saved.parts);
            live.status = saved.status;
            if (saved.modelRequest) live.modelRequest = structuredClone(saved.modelRequest);
            else delete live.modelRequest;
            if (saved.contextCompaction)
              live.contextCompaction = structuredClone(saved.contextCompaction);
            else delete live.contextCompaction;
            live.unconfirmed = false;
            delete live.errorCode;
            state.live = structuredClone(live);
          }
          // A terminal progress write may land after the last metadata frame. Keep
          // the newer database state; never replace it with a stale running card.
          if (
            live &&
            saved?.contextCompaction &&
            (!live.contextCompaction ||
              saved.contextCompaction.revision > live.contextCompaction.revision)
          ) {
            live.contextCompaction = structuredClone(saved.contextCompaction);
            if (state.live?.messageId === live.messageId)
              state.live.contextCompaction = structuredClone(saved.contextCompaction);
          }
          const sequence = state.sequence;
          const messages = items.map((message) => {
            if (!live || live.messageId !== message.messageId) return message;
            const content = live.parts
              .filter((part) => part.kind === 'text')
              .map((part) => part.text)
              .join('');
            return {
              ...message,
              ...(live.modelRequest ? { modelRequest: live.modelRequest } : {}),
              ...(live.contextCompaction ? { contextCompaction: live.contextCompaction } : {}),
              parts: live.parts,
              content,
              contentLength: content.length,
              preview: content.slice(0, 160),
              status: message.status === 'partial' ? live.status : message.status,
            };
          });
          const output = active
            ? messages.find((message) => message.messageId === active.outputMessageId)
            : undefined;
          const recoveredError =
            latest &&
            latestRun?.sessionId === sessionId &&
            latestRun.outputMessageId === latest.messageId &&
            latestRun.status === 'failed'
              ? latestRun.errorCode
              : null;
          return {
            sessionId,
            subscriptionId,
            epoch,
            sequence,
            messages: { items: messages, nextCursor: page.nextCursor },
            activeRun: active && output?.status === 'partial' ? active : null,
            ...(live?.errorCode &&
            (live.unconfirmed ||
              (live.status !== 'partial' && live.messageId === latest?.messageId))
              ? { errorCode: live.errorCode }
              : recoveredError
                ? { errorCode: recoveredError }
                : {}),
          };
        }
        throw new ChatServiceError('snapshot-changed', '会话快照正在变化，请重新打开');
      } catch (error) {
        if (subscriptions.get(subscriptionId)?.token === token) closeSubscription(subscriptionId);
        throw error;
      } finally {
        state.pendingOpens--;
        releaseIdle(sessionId, state);
      }
    },
    close(subscriptionId: string): void {
      if (typeof subscriptionId !== 'string' || subscriptionId.length > 128)
        throw new ChatServiceError('invalid-conversation-subscription', '会话订阅参数无效');
      closeSubscription(subscriptionId);
    },
    isRunUnconfirmed(sessionId: string, runId: string): boolean {
      const live = sessions.get(sessionId)?.live;
      return live?.runId === runId && live.unconfirmed === true;
    },
    dispose(): void {
      closed = true;
      for (const [sessionId, state] of sessions) flush(sessionId, state);
      subscriptions.clear();
      sessions.clear();
    },
  };
}

export type ConversationStream = ReturnType<typeof createConversationStream>;
