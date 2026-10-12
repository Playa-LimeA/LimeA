import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import { z } from 'zod';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ChatEvent,
  ChatMessage,
  StartChatRunInput,
  StartChatRunResult,
} from '../../shared/contracts/chat.ts';
import type { ModelBinding, ModelConnection } from '../../integrations/models/model-factory.ts';
import { listModelServices } from '../models/model-service-catalog.ts';

const MAX_HISTORY_MESSAGES = 64;
const MAX_HISTORY_BYTES = 256_000;
const PERSIST_INTERVAL_MS = 250;
const startInputSchema = z
  .object({
    sessionId: z.string().min(1).max(128).nullable(),
    requestKey: z.string().min(1).max(128),
    content: z.string().refine((value) => value.trim().length > 0 && bytes(value) <= 1_048_576),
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

function titleFrom(content: string): string {
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return [...firstLine].slice(0, 72).join('') || '新会话';
}

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code;
  return 'chat-request-failed';
}

export function createChatService(options: {
  conversations: ConversationStore;
  emit: (event: ChatEvent) => void;
}) {
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let disposed = false;

  const loadMessage = async (messageId: string): Promise<ChatMessage> => {
    const value = await options.conversations.getMessage(messageId);
    if (!value) throw new ChatServiceError('message-missing', '会话消息不存在');
    return value;
  };

  const readHistory = async (sessionId: string): Promise<ModelMessage[]> => {
    const page = await options.conversations.listMessages({ sessionId, limit: 100 });
    const selected: typeof page.items = [];
    let totalBytes = 0;
    for (const message of [...page.items].reverse()) {
      if (message.status !== 'complete') continue;
      if (
        selected.length >= MAX_HISTORY_MESSAGES ||
        totalBytes + message.contentLength > MAX_HISTORY_BYTES
      )
        break;
      selected.push(message);
      totalBytes += message.contentLength;
    }
    selected.reverse();
    const messages = await Promise.all(
      selected.map(({ messageId }) => options.conversations.getMessage(messageId)),
    );
    return messages.flatMap((message) =>
      message && message.content.length > 0
        ? [{ role: message.role, content: message.content } as ModelMessage]
        : [],
    );
  };

  const executeRun = async (input: {
    sessionId: string;
    runId: string;
    outputMessageId: string;
    binding: ModelBinding;
    messages: ModelMessage[];
    currentInput: string;
    controller: AbortController;
  }): Promise<void> => {
    let content = '';
    let persistedContent = '';
    let revision = 0;
    let persistFailure: unknown;
    let persistQueue: Promise<void> = Promise.resolve();
    let status: 'completed' | 'cancelled' | 'failed' = 'failed';
    let finalErrorCode: string | undefined = 'invalid-response';
    const persist = (): Promise<void> => {
      if (persistFailure || content === persistedContent) return persistQueue;
      const snapshot = content;
      const nextRevision = revision + 1;
      revision = nextRevision;
      persistedContent = snapshot;
      persistQueue = persistQueue.then(async () => {
        await options.conversations.saveOutput({
          runId: input.runId,
          revision: nextRevision,
          content: snapshot,
        });
      });
      return persistQueue;
    };
    const timer = setInterval(() => {
      void persist().catch((error: unknown) => {
        persistFailure ??= error;
        input.controller.abort();
      });
    }, PERSIST_INTERVAL_MS);

    try {
      const messages = [
        ...input.messages,
        { role: 'user', content: input.currentInput } as ModelMessage,
      ];
      // beginRun 已持久化输入；模型上下文以该用户消息的实际内容收尾。
      const { streamModelText } = await import('../../integrations/models/text-stream.ts');
      for await (const event of streamModelText({
        binding: input.binding,
        messages,
        signal: input.controller.signal,
      })) {
        if (event.type === 'text-delta') {
          content += event.delta;
          options.emit({
            type: 'output-delta',
            sessionId: input.sessionId,
            runId: input.runId,
            messageId: input.outputMessageId,
            delta: event.delta,
          });
          continue;
        }
        if (event.type === 'finish') {
          status = 'completed';
          finalErrorCode = undefined;
          continue;
        }
        if (event.type === 'aborted') {
          status = event.reason === 'cancelled' ? 'cancelled' : 'failed';
          finalErrorCode = event.reason === 'timeout' ? 'model-timeout' : undefined;
          continue;
        }
        if (event.type === 'error') {
          status = 'failed';
          finalErrorCode = event.code;
        }
      }
    } catch (error) {
      status = 'failed';
      finalErrorCode = errorCode(error);
    } finally {
      clearInterval(timer);
      try {
        await persist();
      } catch (error) {
        persistFailure ??= error;
      }

      if (persistFailure) {
        status = 'failed';
        finalErrorCode = 'conversation-storage-failed';
      }
      try {
        await options.conversations.finishRun({
          runId: input.runId,
          revision: Math.max(1, revision),
          content,
          status,
          ...(finalErrorCode === undefined ? {} : { errorCode: finalErrorCode }),
        });
      } catch {
        status = 'failed';
        finalErrorCode = 'conversation-storage-failed';
      }
      options.emit({
        type: 'run-finished',
        sessionId: input.sessionId,
        runId: input.runId,
        messageId: input.outputMessageId,
        status,
        ...(finalErrorCode === undefined ? {} : { errorCode: finalErrorCode }),
      });
      active.delete(input.runId);
    }
  };

  return {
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
    async startRun(
      input: StartChatRunInput,
      connection: ModelConnection,
    ): Promise<StartChatRunResult> {
      if (disposed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
      const parsed = startInputSchema.safeParse(input);
      if (!parsed.success)
        throw new ChatServiceError('invalid-chat-input', '消息不能为空或超过 1 MiB');
      input = parsed.data;
      const { createModelBinding } = await import('../../integrations/models/model-factory.ts');
      const binding = createModelBinding({
        ...connection,
        settings: connection.settings ?? { maxOutputTokens: 4096 },
      });
      const sessionId = input.sessionId ?? randomUUID();
      if (!input.sessionId)
        await options.conversations.createSession({ sessionId, title: titleFrom(input.content) });
      const session = await options.conversations.getSession(sessionId);
      if (!session) throw new ChatServiceError('session-missing', '目标会话不存在');
      const history = await readHistory(sessionId);
      const runId = randomUUID();
      const inputMessageId = randomUUID();
      const outputMessageId = randomUUID();
      const run = await options.conversations.beginRun({
        sessionId,
        runId,
        requestKey: input.requestKey,
        inputMessageId,
        outputMessageId,
        content: input.content,
        modelRef: connection.offeringId,
      });
      const inputMessage = await loadMessage(run.inputMessageId);
      const outputMessage = await loadMessage(run.outputMessageId);
      const currentSession = await options.conversations.getSession(sessionId);
      if (!currentSession) throw new ChatServiceError('session-missing', '目标会话不存在');

      if (run.status === 'running' && !active.has(run.runId)) {
        const controller = new AbortController();
        const task = new Promise<void>((resolve) => {
          setImmediate(() => {
            void executeRun({
              sessionId,
              runId: run.runId,
              outputMessageId: run.outputMessageId,
              binding,
              messages: history,
              currentInput: input.content,
              controller,
            }).finally(resolve);
          });
        });
        active.set(run.runId, { controller, done: task });
      }
      return { session: currentSession, run, inputMessage, outputMessage };
    },
    cancelRun(runId: string): void {
      const running = active.get(runId);
      if (!running) throw new ChatServiceError('run-not-active', '当前会话没有可停止的运行');
      running.controller.abort();
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const runs = [...active.values()];
      for (const run of runs) run.controller.abort();
      await Promise.all(runs.map((run) => run.done));
    },
  };
}
