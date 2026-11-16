import type {
  ModelAttempt,
  ModelAttemptSummary,
  ModelRetryState,
  SaveModelRetryState,
  SessionCacheUsage,
} from '../../shared/contracts/model-attempts.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';

export interface RecoverModelAttempt {
  runId: string;
  attemptId: string;
  revision: number;
  parts: ChatMessagePart[];
  retryState: SaveModelRetryState;
}

/** 尝试结果与调度意图先保存；仅后台持有，详情查询必须核对会话归属。 */
export interface ModelAttemptStore {
  saveModelAttempt(input: ModelAttempt): Promise<ModelAttempt>;
  saveModelRetryState(input: SaveModelRetryState): Promise<ModelRetryState>;
  recoverModelAttempt(input: RecoverModelAttempt): Promise<ModelRetryState>;
  getModelRetryState(runId: string): Promise<ModelRetryState | null>;
  listModelAttempts(input: { sessionId: string; runId: string }): Promise<ModelAttemptSummary[]>;
  getModelAttempt(input: { sessionId: string; attemptId: string }): Promise<ModelAttempt | null>;
  getSessionCacheUsage(input: { sessionId: string }): Promise<SessionCacheUsage | null>;
  pruneModelAttemptBodies(input: { now: number; limit?: number }): Promise<number>;
}
