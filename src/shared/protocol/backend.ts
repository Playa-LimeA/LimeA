import type {
  ChatEvent,
  ChatMessageCursor,
  ChatSessionCursor,
  ModelApiProtocol,
  ModelReasoningOverride,
  StartChatRunInput,
} from '../contracts/chat';
import type { DatabaseProgress, StorageFailure } from '../contracts/database';

export type BackendOperation =
  | { type: 'bind-workspace'; sessionId: string | null; path: string }
  | { type: 'get-tool-result'; input: { sessionId: string; executionId: string } }
  | {
      type: 'open-conversation';
      input: { sessionId: string; subscriptionId: string; limit?: number };
    }
  | { type: 'close-conversation'; subscriptionId: string }
  | { type: 'list-sessions'; input?: { limit?: number; before?: ChatSessionCursor } }
  | {
      type: 'list-messages';
      input: { sessionId: string; limit?: number; before?: ChatMessageCursor };
    }
  | { type: 'list-chat-models' }
  | { type: 'list-model-services' }
  | {
      type: 'start-run';
      input: StartChatRunInput;
      connection: {
        offeringId: string;
        apiKey: string;
        protocol?: ModelApiProtocol;
        reasoningOverride?: ModelReasoningOverride;
        baseURL?: string;
        settings?: { maxOutputTokens?: number; temperature?: number };
      };
    }
  | { type: 'cancel-run'; runId: string };

export type BackendCommand =
  | { type: 'shutdown' }
  | { type: 'finish' }
  | { type: 'request'; id: number; operation: BackendOperation };
export type BackendEvent =
  | { type: 'database-progress'; value: DatabaseProgress }
  | { type: 'ready' }
  | { type: 'fatal'; error: StorageFailure }
  | { type: 'closed'; error?: StorageFailure }
  | { type: 'reply'; id: number; value?: unknown; error?: StorageFailure }
  | { type: 'chat-event'; value: ChatEvent };
