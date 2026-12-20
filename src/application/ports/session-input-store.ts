import type {
  DeliveredSteer,
  SessionInputModelSelection,
  SessionInputPauseReason,
  SessionInputRequest,
  SessionInputResult,
} from '../../shared/contracts/session-inputs.ts';
import type { MessageInputContext } from '../../shared/contracts/message-input-context.ts';

export interface SessionInputCandidate {
  teamRecipientId?: string;
  inputId: string;
  version: number;
  generation: number;
  sessionId: string;
  requestKey: string;
  content: string;
  inputContext?: MessageInputContext;
  pluginTool?: string;
  reasoningLevel?: string;
  /** 待发项当前的有序附件 ID；派发时与新用户消息同一事务转为绑定。 */
  attachmentIds?: string[];
  modelSelection: SessionInputModelSelection | null;
}

/** 会话输入队列的持久事实；状态转换都以版本条件在单个事务内完成。 */
export interface SessionInputStore {
  sessionInputAction(
    input: SessionInputRequest & {
      modelSelection?: SessionInputModelSelection;
      /** 主进程按调用页面给出；只有入队带附件时才有。 */
      attachmentOwnerKey?: string;
    },
  ): Promise<SessionInputResult>;
  nextSessionInput(input: { sessionId: string }): Promise<SessionInputCandidate | null>;
  pauseSessionInputQueue(input: {
    sessionId: string;
    reason: SessionInputPauseReason;
  }): Promise<void>;
  sessionInputGeneration(sessionId: string): Promise<number>;
  freezeSessionSteers(input: {
    runId: string;
    stepId: string;
    beforePartOrdinal?: number;
  }): Promise<{ inputId: string; content: string }[]>;
  markSessionSteers(input: {
    runId: string;
    stepId: string;
    state: 'requested' | 'delivered';
  }): Promise<number>;
  sessionSteerHistory(
    runId: string,
  ): Promise<{ content: string; beforePartOrdinal: number | null }[]>;
  listSessionSteers(input: { runIds: string[] }): Promise<DeliveredSteer[]>;
}
