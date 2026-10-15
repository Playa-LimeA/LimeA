import { createHash, randomUUID } from 'node:crypto';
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

import type { WorkspaceService } from '../projects/workspaces.ts';
import { permissionModeSchema } from '../../shared/contracts/workspaces.ts';
import { DEFAULT_USER_PROFILE, type UserProfile } from '../../shared/contracts/user-profile.ts';

const MAX_HISTORY_MESSAGES = 64;
const MAX_HISTORY_BYTES = 256_000;
const startInputSchema = z
  .object({
    sessionId: z.string().min(1).max(128).nullable(),
    requestKey: z.string().min(1).max(128),
    workspaceId: z.string().min(1).max(128).optional(),
    permissionMode: permissionModeSchema.optional(),
    content: z.string().refine((value) => value.trim().length > 0 && bytes(value) <= 1_048_576),
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
  })
  .strict();

import { ChatServiceError } from './errors.ts';
export { ChatServiceError } from './errors.ts';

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
    userProfile?: UserProfile,
  ) => ModelDriver | Promise<ModelDriver>;
  stream?: ConversationStream;
  workspaces?: WorkspaceService;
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
    const history: ModelMessage[][] = [];
    let totalBytes = 0;
    for (const message of loaded) {
      const group: ModelMessage[] = [];
      if (message.role === 'user' || !message.parts.some((part) => part.kind === 'tool')) {
        if (message.content) group.push({ role: message.role, content: message.content });
      } else {
        let text = '';
        for (const part of message.parts) {
          if (part.kind === 'text') text += part.text;
          if (part.kind !== 'tool' || !part.tool) continue;
          const record = await options.conversations.getToolExecution(part.tool.executionId);
          if (!record || !['succeeded', 'failed'].includes(record.status)) continue;
          let input: unknown = record.input;
          if (!input) {
            try {
              input = JSON.parse(part.text);
            } catch {
              input = {};
            }
          }
          group.push({
            role: 'assistant',
            content: [
              ...(text ? [{ type: 'text' as const, text }] : []),
              { type: 'tool-call', toolCallId: record.callId, toolName: 'Read', input },
            ],
          });
          text = '';
          group.push({
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: record.callId,
                toolName: 'Read',
                output: record.result
                  ? { type: 'text', value: JSON.stringify(record.result) }
                  : { type: 'error-text', value: record.errorCode ?? 'read-io-failed' },
              },
            ],
          });
        }
        if (text) group.push({ role: 'assistant', content: text });
      }
      const length = group.reduce(
        (sum, item) =>
          sum +
          bytes(typeof item.content === 'string' ? item.content : JSON.stringify(item.content)),
        0,
      );
      // 作为一组保留调用及结果；超过历史预算时不能只留下半个配对。
      if (totalBytes + length > MAX_HISTORY_BYTES) break;
      totalBytes += length;
      history.push(group);
    }
    return history.reverse().flat();
  };

  const start = async (
    input: StartChatRunInput,
    connection: ChatModelConnection,
    userProfile: UserProfile = DEFAULT_USER_PROFILE,
  ): Promise<StartChatRunResult> => {
    const parsed = startInputSchema.safeParse(input);
    if (!parsed.success)
      throw new ChatServiceError('invalid-chat-input', '消息不能为空或超过 1 MiB');
    input = parsed.data;
    // 工厂只校验和创建适配器；网络请求由内核在运行记录提交后发起。
    const model = await options.createModelDriver(connection, input.reasoningLevel, userProfile);
    if (disposed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
    const sessionId =
      input.sessionId ??
      (options.workspaces
        ? `session-${createHash('sha256').update(input.requestKey).digest('hex').slice(0, 40)}`
        : randomUUID());
    if (!input.sessionId && !options.workspaces)
      await options.conversations.createSession({ sessionId, title: titleFrom(input.content) });
    const session = await options.conversations.getSession(sessionId);
    if (input.sessionId && !session)
      throw new ChatServiceError('session-missing', '目标会话不存在');
    const bound = session?.workspaceBoundAt != null;
    if (bound && input.workspaceId && input.workspaceId !== session?.workspaceId)
      throw new ChatServiceError('workspace-bound', '会话工作区已永久绑定');
    if (bound && input.permissionMode && input.permissionMode !== session?.permissionMode)
      throw new ChatServiceError('permission-conflict', '会话权限已变化，请重新提交');
    const workspace = options.workspaces
      ? await options.workspaces.resolve(
          bound
            ? (session?.workspaceId ?? undefined)
            : (input.workspaceId ?? session?.workspaceId ?? undefined),
          !bound,
        )
      : null;
    const mode = bound ? (session?.permissionMode ?? 'request') : (input.permissionMode ?? 'auto');
    const run = await options.runs.start({
      sessionId,
      requestKey: input.requestKey,
      content: input.content,
      modelRef: connection.offeringId,
      title: titleFrom(input.content),
      loadHistory: (inputMessageId) => readHistory(sessionId, inputMessageId),
      model,
      ...(workspace
        ? {
            workspaceId: workspace.workspaceId,
            workspaceRoot: workspace.root,
            permissionMode: mode,
            createSession: !input.sessionId,
          }
        : session?.workspaceRoot
          ? { workspaceRoot: session.workspaceRoot }
          : {}),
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
    getWorkspaces() {
      return options.workspaces!.getSelection();
    },
    registerWorkspace(path: string) {
      return options.workspaces!.register(path);
    },
    selectWorkspace(workspaceId: string) {
      return options.workspaces!.select(workspaceId);
    },
    removeWorkspace(workspaceId: string) {
      return options.workspaces!.remove(workspaceId);
    },
    setWorkspaceArchived(input: { workspaceId: string; archived: boolean }) {
      return options.workspaces!.setArchived(input);
    },
    setWorkspaceOrder(workspaceIds: string[]) {
      return options.workspaces!.setOrder(workspaceIds);
    },
    setPermission(input: {
      sessionId: string;
      mode: import('../../shared/contracts/workspaces.ts').PermissionMode;
    }) {
      return options.conversations.setPermission(input);
    },
    async getToolResult(value: { sessionId: string; executionId: string }) {
      const input = z
        .object({ sessionId: z.string().min(1).max(128), executionId: z.string().min(1).max(192) })
        .strict()
        .parse(value);
      const record = await options.conversations.getToolExecution(input.executionId);
      const run = record ? await options.conversations.getRun(record.runId) : null;
      if (!record || run?.sessionId !== input.sessionId)
        throw new ChatServiceError('tool-missing', '工具记录不存在');
      return record.result;
    },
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
      archived?: boolean;
    }) {
      return options.conversations.listSessions(input ?? {});
    },
    updateSessionSidebar(input: {
      sessionId: string;
      pinned?: boolean;
      title?: string;
      archived?: boolean;
      unread?: boolean;
    }) {
      return options.conversations.updateSessionSidebar(input);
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
      userProfile?: UserProfile,
    ): Promise<StartChatRunResult> {
      if (disposed)
        return Promise.reject(new ChatServiceError('chat-service-closed', '聊天服务正在关闭'));
      const request = start(input, connection, userProfile);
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
