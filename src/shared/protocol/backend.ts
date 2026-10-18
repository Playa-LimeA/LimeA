import type {
  ChatEvent,
  ChatMessageCursor,
  ChatSessionCursor,
  ModelApiProtocol,
  ModelReasoningOverride,
  StartChatRunInput,
} from '../contracts/chat';
import type { DatabaseProgress, StorageFailure } from '../contracts/database';
import type { PermissionMode } from '../contracts/workspaces';
import type { UserProfile } from '../contracts/user-profile';

export type BackendOperation =
  | { type: 'get-search-settings' }
  | { type: 'select-search-provider'; providerId: string | null }
  | {
      type: 'save-search-source';
      input: {
        providerId: string;
        endpoint: string;
        options: import('../contracts/web-search').PublicSearchConfig['options'];
        credential?: string | null;
      };
    }
  | { type: 'test-search-provider'; providerId: string }
  | { type: 'import-search-plugin'; directory: string }
  | { type: 'set-search-plugin-enabled'; pluginId: string; enabled: boolean }
  | { type: 'remove-search-plugin'; pluginId: string }
  | { type: 'get-command-settings'; refresh?: boolean }
  | { type: 'save-command-settings'; selected: string }
  | { type: 'save-default-permission'; mode: PermissionMode }
  | { type: 'list-commands'; sessionId: string }
  | {
      type: 'control-command';
      input: { sessionId: string; input: import('../contracts/commands').JobInput };
    }
  | { type: 'list-model-attempts'; input: { sessionId: string; runId: string } }
  | { type: 'get-model-attempt'; input: { sessionId: string; attemptId: string } }
  | { type: 'list-approvals'; sessionId: string }
  | { type: 'decide-approval'; input: { approvalId: string; approved: boolean } }
  | { type: 'get-sandbox-state' }
  | { type: 'retry-sandbox-setup' }
  | { type: 'register-workspace'; path: string }
  | { type: 'get-workspaces' }
  | { type: 'select-workspace'; workspaceId: string }
  | { type: 'remove-workspace'; workspaceId: string }
  | { type: 'set-permission'; input: { sessionId: string; mode: PermissionMode } }
  | { type: 'get-tool-result'; input: { sessionId: string; executionId: string } }
  | {
      type: 'open-conversation';
      input: { sessionId: string; subscriptionId: string; limit?: number };
    }
  | { type: 'close-conversation'; subscriptionId: string }
  | {
      type: 'list-sessions';
      input?: { limit?: number; before?: ChatSessionCursor; archived?: boolean };
    }
  | {
      type: 'update-session-sidebar';
      input: {
        sessionId: string;
        pinned?: boolean;
        title?: string;
        archived?: boolean;
        unread?: boolean;
      };
    }
  | { type: 'set-workspace-archived'; input: { workspaceId: string; archived: boolean } }
  | { type: 'set-workspace-order'; workspaceIds: string[] }
  | {
      type: 'list-messages';
      input: { sessionId: string; limit?: number; before?: ChatMessageCursor };
    }
  | { type: 'list-chat-models' }
  | { type: 'list-model-services' }
  | {
      type: 'start-run';
      input: StartChatRunInput;
      userProfile?: UserProfile;
      connection: {
        offeringId: string;
        apiKey: string;
        protocol?: ModelApiProtocol;
        reasoningOverride?: ModelReasoningOverride;
        nativeWebSearch?: boolean;
        baseURL?: string;
        settings?: { maxOutputTokens?: number; temperature?: number };
      };
    }
  | { type: 'cancel-run'; runId: string };

export type BackendCommand =
  | { type: 'search-credential-response'; id: number; value: string | null }
  | { type: 'shutdown' }
  | { type: 'finish' }
  | { type: 'request'; id: number; operation: BackendOperation };
export type BackendEvent =
  | {
      type: 'search-credential-request';
      id: number;
      request: import('../contracts/web-search').SearchCredentialRequest;
    }
  | { type: 'database-progress'; value: DatabaseProgress }
  | { type: 'ready' }
  | { type: 'fatal'; error: StorageFailure }
  | { type: 'closed'; error?: StorageFailure }
  | { type: 'reply'; id: number; value?: unknown; error?: StorageFailure }
  | { type: 'chat-event'; value: ChatEvent };
