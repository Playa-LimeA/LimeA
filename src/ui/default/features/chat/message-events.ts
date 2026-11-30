import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';
import type {
  ChatConversationSnapshot,
  ChatEvent,
  ChatMessage,
  ChatMessagePart,
  ChatMessageStatus,
  ChatStreamFrame,
} from '../../../../shared/contracts/chat.ts';

import { toolInputMaxBytes } from '../../../../shared/contracts/tools/file-mutation.ts';
import {
  parseToolInput,
  parseToolResult,
  toolNameSchema,
} from '../../../../shared/contracts/tools/tool.ts';
import { modelRetryStateSchema } from '../../../../shared/contracts/model-attempts.ts';
import {
  contextCompactionProgressSchema,
  type ContextCompactionProgress,
} from '../../../../shared/contracts/context-compaction.ts';
import { outputViewsToMarkdown } from '../../../../shared/output-view-markdown.ts';
import type { SkillResultSummary } from '../../../../shared/contracts/tools/skill.ts';
import { popQuizGradesSchema } from '../../../../shared/contracts/tools/pop-quiz.ts';

/** 只缓存当前展示订阅；溢出后重取快照，不丢弃一部分后继续拼接。 */
export const CONVERSATION_FRAME_BUFFER_LIMIT = 64;
export const CONVERSATION_FRAME_BUFFER_BYTES = 1_048_576;
export const REASONING_PREFERENCE_LIMIT = 256;

/** 已结束的消息不能继续展示忙碌态；不把显示兜底写回持久进度或推断成功。 */
export function contextCompactionDisplayStatus(
  progress: ContextCompactionProgress,
  messageStatus: ChatMessageStatus,
): ContextCompactionProgress['status'] {
  return progress.status === 'running' && messageStatus !== 'partial'
    ? 'interrupted'
    : progress.status;
}

/** 有界保留最近的手动选择，既不被流式更新覆盖，也不无限累积会话偏好。 */
export function setReasoningPreference(
  preferences: Map<string, boolean>,
  partId: string,
  open: boolean,
): void {
  preferences.delete(partId);
  preferences.set(partId, open);
  while (preferences.size > REASONING_PREFERENCE_LIMIT) {
    const oldest = preferences.keys().next().value;
    if (oldest !== undefined) preferences.delete(oldest);
  }
}

/** 收起时只给最新非空行预览，不把整段思考塞进标题。 */
export function reasoningSummary(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed
    .slice(trimmed.lastIndexOf('\n') + 1)
    .trim()
    .slice(0, 160);
}

/** 尾部仍是工具、推理或截断内容时，较早的说明不作为最终答复。 */
export function findFinalAnswerIndex(
  parts: readonly ChatMessagePart[],
  steers: readonly { beforePartOrdinal: number | null }[] = [],
): number {
  const index = parts.findLastIndex(
    (part) =>
      part.kind !== 'search' &&
      (part.kind === 'tool' || part.text.trim() || part.state === 'truncated'),
  );
  const part = parts[index];
  if (part?.kind !== 'text' || !part.text.trim()) return -1;
  // 用户调整之后的正文才是最终回复；此前的回复保留为过程内容。
  const lastSteer = steers.reduce(
    (max, steer) => Math.max(max, steer.beforePartOrdinal ?? Infinity),
    -Infinity,
  );
  return part.ordinal >= lastSteer ? index : -1;
}

/** 整轮确认完成后才展示操作；助手时间取持久正文结束时刻，刷新不重新计时。 */
export function completedMessageActions(
  message: ChatMessage,
): { content: string; completedAt: number } | null {
  if (message.status !== 'complete') return null;
  if (message.role === 'user')
    return message.content.trim()
      ? { content: message.content, completedAt: message.createdAt }
      : null;
  const answer = message.parts[findFinalAnswerIndex(message.parts, message.steers)];
  if (!answer || answer.state !== 'complete' || answer.endedAt === null) return null;
  return { content: outputViewsToMarkdown(answer.text), completedAt: answer.endedAt };
}

export class ConversationViewError extends Error {
  readonly code: 'sequence-gap' | 'invalid-stream' | 'buffer-overflow' | 'closed';
  constructor(code: 'sequence-gap' | 'invalid-stream' | 'buffer-overflow' | 'closed') {
    super(code);
    this.code = code;
  }
}

/** 内部元数据仅作读取完成屏障，不存入消息、不从厂商流接受元数据。 */
class ContentReader {
  private controller!: ReadableStreamDefaultController<UIMessageChunk>;
  private reader: ReadableStreamDefaultReader<UIMessage>;
  private barrier = 0;
  private pending: {
    id: number;
    resolve: (message: UIMessage) => void;
    reject: (cause: unknown) => void;
  } | null = null;
  private closed = false;
  private sourceClosed = false;

  constructor() {
    const stream = new ReadableStream<UIMessageChunk>({
      start: (controller) => {
        this.controller = controller;
      },
      cancel: () => {
        this.sourceClosed = true;
      },
    });
    this.reader = readUIMessageStream({ stream, terminateOnError: true }).getReader();
    void this.consume();
  }

  private async consume(): Promise<void> {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        const metadata = value.metadata as { limeaBarrier?: number } | undefined;
        if (metadata?.limeaBarrier === this.pending?.id) {
          this.pending?.resolve(value);
          this.pending = null;
        }
      }
      if (this.pending) this.pending.reject(new ConversationViewError('invalid-stream'));
    } catch (cause) {
      this.pending?.reject(cause);
    } finally {
      this.pending = null;
    }
  }

  write(chunks: UIMessageChunk[]): Promise<UIMessage> {
    if (this.closed || this.sourceClosed || this.pending)
      return Promise.reject(new ConversationViewError('closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.barrier;
      this.pending = { id, resolve, reject };
      for (const chunk of chunks) this.controller.enqueue(structuredClone(chunk));
      this.controller.enqueue({ type: 'message-metadata', messageMetadata: { limeaBarrier: id } });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pending?.reject(new ConversationViewError('closed'));
    this.pending = null;
    if (!this.sourceClosed) {
      this.controller.close();
      this.sourceClosed = true;
    }
    void this.reader.cancel().catch(() => {});
  }
}

function validateParts(parts: Omit<ChatMessagePart, 'text'>[]): void {
  const ids = new Set<string>();
  for (const [index, part] of parts.entries()) {
    if (
      part.recoveryExcluded &&
      (part.kind !== 'reasoning' || !part.attemptId || part.state === 'streaming')
    )
      throw new ConversationViewError('invalid-stream');
    if (
      !part.partId ||
      ids.has(part.partId) ||
      part.ordinal !== index ||
      (part.kind !== 'text' &&
        part.kind !== 'reasoning' &&
        part.kind !== 'tool' &&
        part.kind !== 'search') ||
      !['streaming', 'complete', 'cancelled', 'failed', 'truncated', 'interrupted'].includes(
        part.state,
      )
    )
      throw new ConversationViewError('invalid-stream');
    if (part.kind === 'tool') {
      const tool = part.tool;
      if (
        !tool ||
        !toolNameSchema.safeParse(tool.name).success ||
        !tool.executionId ||
        !tool.callId ||
        !tool.stepId ||
        ![
          'input-streaming',
          'queued',
          'running',
          'succeeded',
          'failed',
          'cancelled',
          'unknown',
        ].includes(tool.status) ||
        typeof tool.inputText !== 'string' ||
        new TextEncoder().encode(tool.inputText).byteLength > toolInputMaxBytes(tool.name)
      )
        throw new ConversationViewError('invalid-stream');
      try {
        if (tool.input) parseToolInput(tool.name, tool.input);
        if (tool.savedAskResult) {
          if (tool.name !== 'Ask') throw new Error('invalid-saved-answer');
          parseToolResult('Ask', tool.savedAskResult);
        }
        if (tool.savedQuizGrades) {
          if (tool.name !== 'PopQuiz') throw new Error('invalid-quiz-review');
          popQuizGradesSchema.parse(tool.savedQuizGrades);
        }
        if (tool.result) {
          if (tool.status !== 'succeeded') throw new Error('invalid-tool-status');
          parseToolResult(
            tool.name,
            tool.name === 'Read'
              ? { ...tool.result, content: '', mtimeMs: 0 }
              : tool.name === 'Glob'
                ? { ...tool.result, files: [] }
                : tool.name === 'Grep'
                  ? { ...tool.result, files: [], entries: [] }
                  : tool.name === 'Ask' ||
                      tool.name === 'PopQuiz' ||
                      tool.name === 'ReadImage' ||
                      tool.name === 'Edit' ||
                      tool.name === 'Write' ||
                      tool.name === 'Todo'
                    ? tool.result
                    : tool.name === 'WebFetch'
                      ? { ...tool.result, content: '', contentBytes: 0 }
                      : tool.name === 'WebSearch'
                        ? (() => {
                            const { sourceCount: _count, ...rest } =
                              tool.result as import('../../../../shared/contracts/tools/web-search.ts').WebSearchResultSummary;
                            return { ...rest, sources: [] };
                          })()
                        : tool.name === 'Skill'
                          ? (() => {
                              const {
                                referenceCount: _referenceCount,
                                scriptCount: _scriptCount,
                                assetCount: _assetCount,
                                ...rest
                              } = tool.result as SkillResultSummary;
                              return {
                                ...rest,
                                content: '',
                                references: [],
                                scripts: [],
                                assets: [],
                              };
                            })()
                          : tool.name === 'shell' || tool.name === 'job'
                            ? { ...tool.result, stdout: '', stderr: '' }
                            : tool.result,
          );
        }
      } catch {
        throw new ConversationViewError('invalid-stream');
      }
    } else if (part.tool) throw new ConversationViewError('invalid-stream');
    ids.add(part.partId);
  }
}

function rebuildChunks(message: ChatMessage): UIMessageChunk[] {
  validateParts(message.parts);
  const chunks: UIMessageChunk[] = [{ type: 'start', messageId: message.messageId }];
  for (const part of message.parts) {
    if (part.kind === 'search') {
      chunks.push({ type: 'data-native-search', id: part.partId, data: part.text });
      continue;
    }
    if (part.kind === 'tool') {
      const view = part.tool!;
      chunks.push({
        type: 'tool-input-start',
        toolCallId: part.partId,
        toolName: view.name,
        dynamic: true,
      });
      if (part.text)
        chunks.push({
          type: 'tool-input-delta',
          toolCallId: part.partId,
          inputTextDelta: part.text,
        });
      if (view.input)
        chunks.push({
          type: 'tool-input-available',
          toolCallId: part.partId,
          toolName: view.name,
          input: view.input,
          dynamic: true,
        });
      if (view.status === 'succeeded')
        chunks.push({
          type: 'tool-output-available',
          toolCallId: part.partId,
          output: view.result,
          dynamic: true,
        });
      else if (['failed', 'cancelled', 'unknown'].includes(view.status) && view.input)
        chunks.push({
          type: 'tool-output-error',
          toolCallId: part.partId,
          errorText: view.errorMessage ?? view.errorCode ?? 'read-io-failed',
          dynamic: true,
        });
      else if (view.status === 'failed')
        chunks.push({
          type: 'tool-input-error',
          toolCallId: part.partId,
          toolName: view.name,
          input: part.text,
          errorText: view.errorCode ?? 'read-invalid-input',
          dynamic: true,
        });
      continue;
    }
    chunks.push({ type: `${part.kind}-start`, id: part.partId });
    if (part.text) chunks.push({ type: `${part.kind}-delta`, id: part.partId, delta: part.text });
    if (part.state !== 'streaming') chunks.push({ type: `${part.kind}-end`, id: part.partId });
  }
  return chunks;
}

function validateChunks(chunks: UIMessageChunk[], messageId: string): void {
  for (const chunk of chunks) {
    switch (chunk.type) {
      case 'start':
        if (chunk.messageId !== messageId) throw new ConversationViewError('invalid-stream');
        break;
      case 'data-native-search':
        if (typeof chunk.data !== 'string' || !chunk.id || chunk.data.length > 8192)
          throw new ConversationViewError('invalid-stream');
        break;
      case 'text-start':
      case 'text-delta':
      case 'text-end':
      case 'reasoning-start':
      case 'reasoning-delta':
      case 'reasoning-end':
      case 'tool-input-start':
      case 'tool-input-delta':
      case 'tool-input-available':
      case 'tool-input-error':
      case 'tool-output-available':
      case 'tool-output-error':
      case 'finish':
      case 'abort':
        break;
      default:
        // 第一阶段只接公开正文和可见推理；元数据、签名、工具不能进入读取器。
        throw new ConversationViewError('invalid-stream');
    }
    if (
      'providerMetadata' in chunk ||
      'messageMetadata' in chunk ||
      'providerExecuted' in chunk ||
      'toolMetadata' in chunk
    )
      throw new ConversationViewError('invalid-stream');
  }
}

function projectMessage(
  message: ChatMessage,
  sdk: UIMessage,
  descriptions: Omit<ChatMessagePart, 'text'>[],
  status: ChatMessage['status'],
): ChatMessage {
  validateParts(descriptions);
  if (sdk.id !== message.messageId || sdk.parts.length !== descriptions.length)
    throw new ConversationViewError('invalid-stream');
  const parts = descriptions.map((description, index): ChatMessagePart => {
    const content = sdk.parts[index];
    if (description.kind === 'search') {
      if (
        !content ||
        content.type !== 'data-native-search' ||
        content.id !== description.partId ||
        typeof content.data !== 'string'
      )
        throw new ConversationViewError('invalid-stream');
      return { ...description, text: content.data };
    }
    if (description.kind === 'tool') {
      if (
        !content ||
        content.type !== 'dynamic-tool' ||
        content.toolCallId !== description.partId ||
        content.toolName !== description.tool?.name
      )
        throw new ConversationViewError('invalid-stream');
      return { ...description, text: description.tool!.inputText };
    }
    if (!content || content.type !== description.kind || !('text' in content))
      throw new ConversationViewError('invalid-stream');
    if (content.type === 'reasoning' && content.id !== description.partId)
      throw new ConversationViewError('invalid-stream');
    return { ...description, text: content.text };
  });
  const content = parts
    .filter((part) => part.kind === 'text')
    .map((part) => part.text)
    .join('');
  return {
    ...message,
    parts,
    content,
    contentLength: content.length,
    preview: content.slice(0, 160),
    status,
    updatedAt: Math.max(message.updatedAt, ...parts.map((part) => part.endedAt ?? part.startedAt)),
  };
}

function validateContextCompaction(
  message: ChatMessage,
  progress: ContextCompactionProgress,
): ContextCompactionProgress {
  const parsed = contextCompactionProgressSchema.safeParse(progress);
  if (
    !parsed.success ||
    message.role !== 'assistant' ||
    parsed.data.runId !== message.runId ||
    parsed.data.sessionId !== message.sessionId
  )
    throw new ConversationViewError('invalid-stream');
  return parsed.data;
}

/** 归并交给 SDK；这里只维护后台身份、连续序号和权威状态的有限关联。 */
export class ConversationView {
  private readers = new Map<string, ContentReader>();
  private messages: ChatMessage[];
  private sequence: number;
  private closed = false;
  private readonly snapshot: ChatConversationSnapshot;

  constructor(snapshot: ChatConversationSnapshot) {
    this.snapshot = snapshot;
    this.messages = structuredClone(snapshot.messages.items);
    this.sequence = snapshot.sequence;
  }

  async initialize(): Promise<void> {
    for (const message of this.messages) {
      validateParts(message.parts);
      if (message.contextCompaction)
        message.contextCompaction = validateContextCompaction(message, message.contextCompaction);
      if (message.role !== 'assistant' || message.status !== 'partial') continue;
      const reader = new ContentReader();
      this.readers.set(message.messageId, reader);
      await reader.write(rebuildChunks(message));
      if (this.closed) throw new ConversationViewError('closed');
    }
  }

  getMessages(): ChatMessage[] {
    return this.messages;
  }

  prepend(messages: ChatMessage[]): void {
    const known = new Set(this.messages.map((message) => message.messageId));
    const older = structuredClone(messages.filter((message) => !known.has(message.messageId)));
    for (const message of older) {
      validateParts(message.parts);
      if (message.contextCompaction)
        message.contextCompaction = validateContextCompaction(message, message.contextCompaction);
    }
    this.messages = [...older, ...this.messages];
  }

  async apply(frame: ChatStreamFrame): Promise<boolean> {
    if (this.closed) throw new ConversationViewError('closed');
    if (
      frame.subscriptionId !== this.snapshot.subscriptionId ||
      frame.sessionId !== this.snapshot.sessionId
    )
      return false;
    if (frame.epoch !== this.snapshot.epoch || frame.version !== 1)
      throw new ConversationViewError('sequence-gap');
    if (frame.toSequence <= this.sequence) return false;
    if (
      frame.fromSequence !== this.sequence ||
      !Number.isSafeInteger(frame.toSequence) ||
      frame.toSequence <= frame.fromSequence
    )
      throw new ConversationViewError('sequence-gap');
    const message = this.messages.find((item) => item.messageId === frame.messageId);
    if (
      !message ||
      message.runId !== frame.runId ||
      message.role !== 'assistant' ||
      message.status !== 'partial'
    )
      throw new ConversationViewError('invalid-stream');
    const compaction = frame.contextCompaction
      ? validateContextCompaction(message, frame.contextCompaction)
      : undefined;
    if (
      compaction &&
      message.contextCompaction &&
      (compaction.revision < message.contextCompaction.revision ||
        (compaction.revision === message.contextCompaction.revision &&
          JSON.stringify(compaction) !== JSON.stringify(message.contextCompaction)))
    )
      throw new ConversationViewError('invalid-stream');
    validateChunks(frame.chunks, frame.messageId);
    // 描述只能追加，不可替换既有身份；SDK 正文输出本身没有 id。
    if (frame.parts.length < message.parts.length)
      throw new ConversationViewError('invalid-stream');
    for (const [index, previous] of message.parts.entries()) {
      const next = frame.parts[index];
      if (
        next?.partId !== previous.partId ||
        next.kind !== previous.kind ||
        next.tool?.executionId !== previous.tool?.executionId ||
        next.tool?.callId !== previous.tool?.callId ||
        next.tool?.stepId !== previous.tool?.stepId
      )
        throw new ConversationViewError('invalid-stream');
    }
    const added = frame.parts.slice(message.parts.length);
    const starts = frame.chunks.filter(
      (chunk) =>
        chunk.type === 'text-start' ||
        chunk.type === 'reasoning-start' ||
        chunk.type === 'tool-input-start' ||
        chunk.type === 'data-native-search',
    );
    if (starts.length !== added.length) throw new ConversationViewError('invalid-stream');
    for (const [index, start] of starts.entries()) {
      const description = added[index];
      if (!description) throw new ConversationViewError('invalid-stream');
      const valid =
        start.type === 'data-native-search'
          ? start.id === description.partId && description.kind === 'search'
          : start.type === 'tool-input-start'
            ? start.toolCallId === description.partId &&
              description.kind === 'tool' &&
              start.toolName === description.tool?.name
            : 'id' in start &&
              start.id === description.partId &&
              start.type === `${description.kind}-start`;
      if (!valid) throw new ConversationViewError('invalid-stream');
    }
    for (const part of frame.parts)
      if (part.kind === 'tool') {
        const previous = message.parts.find((item) => item.partId === part.partId);
        const delta = frame.chunks
          .filter((chunk) => chunk.type === 'tool-input-delta' && chunk.toolCallId === part.partId)
          .map((chunk) => (chunk.type === 'tool-input-delta' ? chunk.inputTextDelta : ''))
          .join('');
        if (part.tool!.inputText !== (previous?.text ?? '') + delta)
          throw new ConversationViewError('invalid-stream');
      }
    let reader = this.readers.get(message.messageId);
    if (!reader) {
      reader = new ContentReader();
      this.readers.set(message.messageId, reader);
      await reader.write(rebuildChunks(message));
    }
    const sdk = await reader.write(frame.chunks);
    if (this.closed) throw new ConversationViewError('closed');
    const next = projectMessage(message, sdk, frame.parts, frame.status);
    if (compaction) next.contextCompaction = compaction;
    if (frame.modelRequest) {
      const state = modelRetryStateSchema.parse(frame.modelRequest);
      if (
        state.runId !== frame.runId ||
        (message.modelRequest && state.revision < message.modelRequest.revision)
      )
        throw new ConversationViewError('invalid-stream');
      next.modelRequest = state;
    }
    this.messages = this.messages.map((item) => (item.messageId === next.messageId ? next : item));
    this.sequence = frame.toSequence;
    if (frame.status !== 'partial') {
      reader.close();
      this.readers.delete(message.messageId);
    }
    return true;
  }

  close(): void {
    this.closed = true;
    for (const reader of this.readers.values()) reader.close();
    this.readers.clear();
  }
}

interface SubscriptionCallbacks {
  onSnapshot: (snapshot: ChatConversationSnapshot, messages: ChatMessage[]) => void;
  onChange: (messages: ChatMessage[], frame: ChatStreamFrame) => void;
  onInvalidate: (code: string) => void;
}

/** 登记后暂存、整体快照替换、按序处理；关闭只释放展示，不取消运行。 */
export class ConversationViewSubscription {
  private view: ConversationView | null = null;
  private pending: { frame: ChatStreamFrame; bytes: number }[] = [];
  private bytes = 0;
  private processing = false;
  private closed = false;
  private ready = false;

  readonly sessionId: string;
  readonly subscriptionId: string;
  private readonly callbacks: SubscriptionCallbacks;

  constructor(sessionId: string, subscriptionId: string, callbacks: SubscriptionCallbacks) {
    this.sessionId = sessionId;
    this.subscriptionId = subscriptionId;
    this.callbacks = callbacks;
  }

  async load(snapshotPromise: Promise<ChatConversationSnapshot>): Promise<void> {
    try {
      const snapshot = await snapshotPromise;
      if (this.closed) return;
      if (snapshot.sessionId !== this.sessionId || snapshot.subscriptionId !== this.subscriptionId)
        throw new ConversationViewError('invalid-stream');
      const view = new ConversationView(snapshot);
      this.view = view;
      await view.initialize();
      if (this.closed) return;
      this.ready = true;
      this.callbacks.onSnapshot(snapshot, view.getMessages());
      void this.drain();
    } catch {
      this.invalidate('messages-load-failed');
    }
  }

  receive(frame: ChatStreamFrame): void {
    if (
      this.closed ||
      frame.sessionId !== this.sessionId ||
      frame.subscriptionId !== this.subscriptionId
    )
      return;
    const bytes = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
    if (
      this.pending.length >= CONVERSATION_FRAME_BUFFER_LIMIT ||
      this.bytes + bytes > CONVERSATION_FRAME_BUFFER_BYTES
    ) {
      this.invalidate('buffer-overflow');
      return;
    }
    this.pending.push({ frame: structuredClone(frame), bytes });
    this.bytes += bytes;
    if (this.ready) void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.processing || this.closed || !this.ready || !this.view) return;
    this.processing = true;
    try {
      while (!this.closed && this.pending.length > 0) {
        const item = this.pending[0]!;
        const applied = await this.view.apply(item.frame);
        if (this.closed) return;
        this.pending.shift();
        this.bytes -= item.bytes;
        if (applied) this.callbacks.onChange(this.view.getMessages(), item.frame);
      }
    } catch {
      this.invalidate('conversation-stream-resync');
    } finally {
      this.processing = false;
    }
  }

  prepend(messages: ChatMessage[]): ChatMessage[] | null {
    if (this.closed || !this.view) return null;
    this.view.prepend(messages);
    return this.view.getMessages();
  }

  private invalidate(code: string): void {
    if (this.closed) return;
    this.close();
    this.callbacks.onInvalidate(code);
  }

  close(): void {
    this.closed = true;
    this.view?.close();
    this.pending = [];
    this.bytes = 0;
  }
}

/** 快照可能已包含提前到达的增量；偏移按 JS 字符串长度去重，不重复拼接正文。 */
export function applyMessageEvent(event: ChatEvent, current: ChatMessage[]): ChatMessage[] {
  if (
    event.type === 'message-stream' ||
    event.type === 'session-title-changed' ||
    event.type === 'session-inputs-changed' ||
    event.type === 'team-letter-delivered' ||
    event.type === 'team-skills-changed' ||
    event.type === 'team-notice-started' ||
    event.type === 'team-office-activity-changed'
  )
    return current;
  return current.map((message) => {
    if (message.messageId !== event.messageId) return message;
    if (event.type === 'output-delta') {
      if (message.status !== 'partial' || event.offset > message.content.length) return message;
      const delta = event.delta.slice(Math.max(0, message.content.length - event.offset));
      if (!delta) return message;
      const content = message.content + delta;
      return {
        ...message,
        content,
        preview: content.slice(0, 160),
        contentLength: content.length,
        updatedAt: Date.now(),
      };
    }
    return {
      ...message,
      status:
        event.type === 'run-finished' && event.status === 'completed' ? 'complete' : 'interrupted',
      updatedAt: Date.now(),
    };
  });
}
