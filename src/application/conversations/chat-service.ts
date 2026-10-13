import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { z } from 'zod';
import type { ModelDriver, RunController } from '../../harness/index.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ChatMessage,
  ModelReasoningOverride,
  StartChatRunInput,
  StartChatRunResult,
} from '../../shared/contracts/chat.ts';
import type { ModelConnection } from '../../integrations/models/model-factory.ts';
import { listModelServices } from '../models/model-service-catalog.ts';
import type { ConversationStream } from './conversation-stream.ts';

const MAX_HISTORY_MESSAGES = 64;
const MAX_HISTORY_BYTES = 256_000;
const startInputSchema = z
  .object({
    sessionId: z.string().min(1).max(128).nullable(),
    requestKey: z.string().min(1).max(128),
    content: z.string().refine((value) => value.trim().length > 0 && bytes(value) <= 1_048_576),
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
  })
  .strict();

export class ChatServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ChatServiceError';
  }
}

export type ChatModelConnection = ModelConnection & { reasoningOverride?: ModelReasoningOverride };

function titleFrom(content: string): string {
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return [...firstLine].slice(0, 72).join('') || '新会话';
}

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

export function createChatService(options: {
  conversations: ConversationStore;
  runs: RunController;
  createModelDriver: (
    connection: ChatModelConnection,
    reasoningLevel?: string,
  ) => ModelDriver | Promise<ModelDriver>;
  stream?: ConversationStream;
}) {
  const pendingStarts = new Set<Promise<StartChatRunResult>>();
  let disposed = false;
  let disposal: Promise<void> | undefined;

  const loadMessage = async (messageId: string): Promise<ChatMessage> => {
    const value = await options.conversations.getMessage(messageId);
    if (!value) throw new ChatServiceError('message-missing', '会话消息不存在');
    return value;
  };

  const readHistory = async (
    sessionId: string,
    inputMessageId: string,
  ): Promise<ModelMessage[]> => {
    const page = await options.conversations.listMessages({ sessionId, limit: 100 });
    const selected: typeof page.items = [];
    let totalLength = 0;
    for (const message of [...page.items].reverse()) {
      if (message.status !== 'complete' || message.messageId === inputMessageId) continue;
      // 字符数是字节数的下界，先限制正文读取规模，再按实际 UTF-8 字节数截断。
      if (
        selected.length >= MAX_HISTORY_MESSAGES ||
        totalLength + message.contentLength > MAX_HISTORY_BYTES
      )
        break;
      selected.push(message);
      totalLength += message.contentLength;
    }
    const loaded = await Promise.all(selected.map(({ messageId }) => loadMessage(messageId)));
    const history: ModelMessage[] = [];
    let totalBytes = 0;
    for (const message of loaded) {
      const length = bytes(message.content);
      if (totalBytes + length > MAX_HISTORY_BYTES) break;
      totalBytes += length;
      if (message.content.length > 0)
        history.push({ role: message.role, content: message.content });
    }
    return history.reverse();
  };

  const start = async (
    input: StartChatRunInput,
    connection: ChatModelConnection,
  ): Promise<StartChatRunResult> => {
    const parsed = startInputSchema.safeParse(input);
    if (!parsed.success)
      throw new ChatServiceError('invalid-chat-input', '消息不能为空或超过 1 MiB');
    input = parsed.data;
    // 工厂只校验和创建适配器；网络请求由内核在运行记录提交后发起。
    const model = await options.createModelDriver(connection, input.reasoningLevel);
    if (disposed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
    const sessionId = input.sessionId ?? randomUUID();
    if (!input.sessionId)
      await options.conversations.createSession({ sessionId, title: titleFrom(input.content) });
    const session = await options.conversations.getSession(sessionId);
    if (!session) throw new ChatServiceError('session-missing', '目标会话不存在');
    const run = await options.runs.start({
      sessionId,
      requestKey: input.requestKey,
      content: input.content,
      modelRef: connection.offeringId,
      loadHistory: (inputMessageId) => readHistory(sessionId, inputMessageId),
      model,
    });
    const [inputMessage, outputMessage, currentSession] = await Promise.all([
      loadMessage(run.inputMessageId),
      loadMessage(run.outputMessageId),
      options.conversations.getSession(sessionId),
    ]);
    if (!currentSession) throw new ChatServiceError('session-missing', '目标会话不存在');
    return { session: currentSession, run, inputMessage, outputMessage };
  };

  return {
    openConversation(input: { sessionId: string; subscriptionId: string; limit?: number }) {
      if (disposed || !options.stream)
        return Promise.reject(new ChatServiceError('chat-service-closed', '会话订阅不可用'));
      return options.stream.open(input);
    },
    closeConversation(subscriptionId: string): void {
      options.stream?.close(subscriptionId);
    },
    async listSessions(input?: {
      limit?: number;
      before?: { updatedAt: number; sessionId: string };
    }) {
      return options.conversations.listSessions(input ?? {});
    },
    async listMessages(input: {
      sessionId: string;
      limit?: number;
      before?: { sequence: number; messageId: string };
    }) {
      const page = await options.conversations.listMessages(input);
      const items = await Promise.all(page.items.map(({ messageId }) => loadMessage(messageId)));
      return { ...page, items };
    },
    listChatModels() {
      return listModelServices()
        .flatMap((vendor) => vendor.channels)
        .filter((channel) => channel.runnable)
        .flatMap((channel) => channel.models);
    },
    listModelServices,
    startRun(
      input: StartChatRunInput,
      connection: ChatModelConnection,
    ): Promise<StartChatRunResult> {
      if (disposed)
        return Promise.reject(new ChatServiceError('chat-service-closed', '聊天服务正在关闭'));
      const request = start(input, connection);
      pendingStarts.add(request);
      void request.then(
        () => pendingStarts.delete(request),
        () => pendingStarts.delete(request),
      );
      return request;
    },
    cancelRun(runId: string): void {
      if (!options.runs.cancel(runId))
        throw new ChatServiceError('run-not-active', '当前会话没有可停止的运行');
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      disposed = true;
      // 立即关闭内核准入，再等待应用层已接受的请求，最后才允许装配层关闭数据库。
      const stopping = options.runs.dispose();
      disposal = (async () => {
        const [result] = await Promise.allSettled([stopping, ...pendingStarts]);
        options.stream?.dispose();
        if (result?.status === 'rejected') throw result.reason;
      })();
      return disposal;
    },
  };
}
