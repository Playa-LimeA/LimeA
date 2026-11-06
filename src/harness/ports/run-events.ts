import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { ModelRetryState } from '../../shared/contracts/model-attempts.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';

interface RunEventIdentity {
  sessionId: string;
  runId: string;
  messageId: string;
}

/** 内核只发布领域内容与事实，不依赖界面 SDK。 */
export type RunEvent = RunEventIdentity &
  (
    | { type: 'model-request-updated'; state: ModelRetryState }
    | { type: 'context-compaction-updated'; state: ContextCompactionProgress }
    | { type: 'part-started'; part: ChatMessagePart }
    | { type: 'part-delta'; partId: string; offset: number; delta: string }
    | { type: 'part-ended'; part: ChatMessagePart }
    | { type: 'attempt-output-recovered'; parts: ChatMessagePart[] }
    | { type: 'tool-updated'; part: ChatMessagePart }
    | { type: 'output-delta'; offset: number; delta: string }
    | {
        type: 'run-unconfirmed';
        errorCode: 'conversation-storage-failed';
        parts: ChatMessagePart[];
      }
    | {
        type: 'run-finished';
        status: 'completed' | 'cancelled' | 'failed';
        errorCode?: string;
        parts: ChatMessagePart[];
      }
  );
