import type {
  SessionInputModelSelection,
  SessionInputRequest,
  SessionInputResult,
} from '../../shared/contracts/session-inputs.ts';
import { sessionInputRequestSchema } from '../../shared/contracts/session-inputs.ts';
import type { StartChatRunInput, StartChatRunResult } from '../../shared/contracts/chat.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ChatModelConnection } from './chat-service.ts';
import { ChatServiceError } from './errors.ts';

/** 应用层错误带 code，仓储错误带 detail.code。 */
export function errorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  if ('code' in error && typeof error.code === 'string') return error.code;
  const detail = (error as { detail?: { code?: unknown } }).detail;
  return typeof detail?.code === 'string' ? detail.code : '';
}

type Store = Pick<
  ConversationStore,
  | 'sessionInputAction'
  | 'nextSessionInput'
  | 'pauseSessionInputQueue'
  | 'sessionInputGeneration'
  | 'getActiveRun'
  | 'getSession'
>;

/**
 * 会话输入应用服务：校验动作和会话身份，按唤醒信号派发队首。
 * 状态转换都在仓储事务中完成；这里不建立第二个模型循环，也不依据定时器推测状态。
 */
export function createSessionInputService(options: {
  store: Store;
  isInternalSession: (sessionId: string) => Promise<boolean>;
  startQueuedRun: (
    input: StartChatRunInput,
    connection: ChatModelConnection,
    userProfile: UserProfile | undefined,
    queuedInput: { inputId: string; version: number; generation: number },
  ) => Promise<StartChatRunResult>;
  cancelRun: (runId: string) => Promise<void>;
  resolveModelConnection: (
    selection?: SessionInputModelSelection,
    teamCharacterId?: string,
  ) => Promise<{ connection: ChatModelConnection; userProfile: UserProfile } | null>;
  changed?: (sessionId: string) => void;
  onError?: (error: unknown) => void;
}) {
  const dispatching = new Map<string, { again: boolean; done: Promise<void> }>();
  let closed = false;
  let modelRevision = 0;
  const changed = (sessionId: string) => {
    try {
      options.changed?.(sessionId);
    } catch {
      /* 展示通道故障不改变队列事实。 */
    }
  };
  const report = (error: unknown) => {
    try {
      options.onError?.(error);
    } catch {
      /* 诊断不改变派发。 */
    }
  };

  const stillHead = async (candidate: {
    sessionId: string;
    inputId: string;
    version: number;
    generation: number;
  }) => {
    const current = await options.store.nextSessionInput({ sessionId: candidate.sessionId });
    return (
      current?.inputId === candidate.inputId &&
      current.version === candidate.version &&
      current.generation === candidate.generation
    );
  };
  const dispatchOnce = async (sessionId: string): Promise<boolean> => {
    const candidate = await options.store.nextSessionInput({ sessionId });
    if (!candidate || closed) return false;
    const resolvingRevision = modelRevision;
    const context = await options
      .resolveModelConnection(
        candidate.modelSelection ?? undefined,
        candidate.teamRecipientId ?? undefined,
      )
      .catch(() => null);
    if (candidate.teamRecipientId && resolvingRevision !== modelRevision) return true;
    if (
      !context ||
      (candidate.modelSelection &&
        context.connection.offeringId !== candidate.modelSelection.offeringId)
    ) {
      // 排队时选择的模型已不可用：暂停并提示，不静默换模型；候选已变化则重新取队首。
      if (!(await stillHead(candidate))) return true;
      if (candidate.teamRecipientId && resolvingRevision !== modelRevision) return true;
      await options.store.pauseSessionInputQueue({ sessionId, reason: 'model-unavailable' });
      changed(sessionId);
      return false;
    }
    let result: StartChatRunResult;
    try {
      result = await options.startQueuedRun(
        {
          sessionId,
          requestKey: candidate.requestKey,
          content: candidate.content,
          ...(candidate.teamRecipientId ? { characterId: candidate.teamRecipientId } : {}),
          ...(candidate.inputContext ? { inputContext: candidate.inputContext } : {}),
          ...(candidate.pluginTool ? { pluginTool: candidate.pluginTool as never } : {}),
          ...(candidate.reasoningLevel ? { reasoningLevel: candidate.reasoningLevel } : {}),
          ...(candidate.attachmentIds?.length ? { attachmentIds: candidate.attachmentIds } : {}),
        },
        context.connection,
        context.userProfile,
        {
          inputId: candidate.inputId,
          version: candidate.version,
          generation: candidate.generation,
        },
      );
    } catch (error) {
      const code = errorCode(error);
      if (code === 'team-notice-obsolete') return true;
      // 领取冲突或会话忙碌：另一条路径已处理，等待下一次唤醒。
      if (
        code === 'session-input-conflict' ||
        code === 'session-busy' ||
        code === 'chat-service-closed'
      )
        return false;
      const modelUnavailable = code === 'team-work-model-unavailable';
      if (!modelUnavailable) report(error);
      // 准备期间队首可能已变化（移除了附件、删除了旧队首或继续了队列）：只有失败的候选
      // 仍是当前可派发队首时才暂停；否则重新取队首。
      if (!(await stillHead(candidate))) return true;
      if (modelUnavailable && resolvingRevision !== modelRevision) return true;
      await options.store
        .pauseSessionInputQueue({
          sessionId,
          reason: modelUnavailable ? 'model-unavailable' : 'dispatch-failed',
        })
        .catch(report);
      changed(sessionId);
      return false;
    }
    changed(sessionId);
    // 停止先推进调度代次再取消运行；领取后才注册的运行在这里补上取消。
    if ((await options.store.sessionInputGeneration(sessionId)) !== candidate.generation)
      await options.cancelRun(result.run.runId).catch(() => {});
    return false;
  };

  const wake = (sessionId: string): Promise<void> => {
    if (closed) return Promise.resolve();
    const current = dispatching.get(sessionId);
    if (current) {
      current.again = true;
      return current.done;
    }
    const entry = { again: false, done: Promise.resolve() };
    entry.done = (async () => {
      try {
        do {
          entry.again = false;
          if (await dispatchOnce(sessionId)) entry.again = true;
        } while (entry.again && !closed);
      } catch (error) {
        report(error);
      } finally {
        dispatching.delete(sessionId);
      }
    })();
    dispatching.set(sessionId, entry);
    return entry.done;
  };

  return {
    async action(
      raw: SessionInputRequest,
      modelSelection?: SessionInputModelSelection,
      attachmentOwnerKey?: string,
    ): Promise<SessionInputResult> {
      if (closed) throw new ChatServiceError('chat-service-closed', '聊天服务正在关闭');
      const request = sessionInputRequestSchema.parse(raw);
      // 侧聊和子代理会话不开放普通队列；它们各自由侧聊服务与调度入口管理。
      if (await options.isInternalSession(request.sessionId))
        throw new ChatServiceError('session-input-unavailable', '此会话不支持排队消息');
      const result = await options.store.sessionInputAction({
        ...request,
        ...(request.action === 'enqueue' && modelSelection ? { modelSelection } : {}),
        ...(request.action === 'enqueue' && attachmentOwnerKey ? { attachmentOwnerKey } : {}),
      });
      if (request.action !== 'snapshot') changed(request.sessionId);
      if (request.action === 'stop') {
        // 会话级停止：队列已暂停并推进代次，再取消该会话已准入的运行。
        const active = await options.store.getActiveRun(request.sessionId);
        if (active) await options.cancelRun(active.runId).catch(() => {});
      } else if (request.action !== 'snapshot') void wake(request.sessionId);
      return result;
    },
    /** 运行终态已提交；由仓储判定能否继续派发。 */
    onRunFinished(event: { sessionId: string }) {
      changed(event.sessionId);
      void wake(event.sessionId);
    },
    wake,
    onModelChange() {
      modelRevision++;
    },
    async dispose(): Promise<void> {
      closed = true;
      await Promise.allSettled([...dispatching.values()].map((entry) => entry.done));
    },
  };
}

export type SessionInputService = ReturnType<typeof createSessionInputService>;
