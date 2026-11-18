import type {
  DeliveredSteer,
  SessionInputModelSelection,
  SessionInputPauseReason,
  SessionInputRequest,
  SessionInputResult,
} from '../../shared/contracts/session-inputs.ts';
import type { MessageInputContext } from '../../shared/contracts/message-input-context.ts';

export interface SessionInputCandidate {
  inputId: string;
  version: number;
  generation: number;
  sessionId: string;
  requestKey: string;
  content: string;
  inputContext?: MessageInputContext;
  pluginTool?: string;
  reasoningLevel?: string;
  modelSelection: SessionInputModelSelection | null;
}

/** 会话输入队列的持久事实；状态转换都以版本条件在单个事务内完成。 */
export interface SessionInputStore {
  sessionInputAction(
    input: SessionInputRequest & { modelSelection?: SessionInputModelSelection },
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
  }): Promise<void>;
  sessionSteerHistory(
    runId: string,
  ): Promise<{ content: string; beforePartOrdinal: number | null }[]>;
  listSessionSteers(input: { runIds: string[] }): Promise<DeliveredSteer[]>;
}
