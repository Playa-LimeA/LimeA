import type { QuestionStore } from '../../harness/ports/question-store.ts';
import type { TodoStore } from '../../harness/ports/todo-store.ts';
import type { RunRecord, RunStore, SaveOutput } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import type { ApprovalStore } from '../../harness/ports/approval-store.ts';
import type { ModelAttemptStore } from '../../harness/ports/model-attempt-store.ts';
import type { CommandStore } from '../../harness/ports/command-store.ts';
import type { ImageContextStore } from './image-context-store.ts';
import type { ImageUploadStore } from './image-upload-store.ts';
import type { MessageImageStore } from './message-image-store.ts';
import type { ImageAnnotationStore } from './image-annotation-store.ts';
import type { ConversationBranchStore } from './conversation-branch-store.ts';
import type { SideChatStore } from './side-chat-store.ts';
import type { ConversationCommandStore } from './conversation-command-store.ts';
import type { SessionInputStore } from './session-input-store.ts';
import type { AttachmentStore } from './attachment-store.ts';
import type { ModelRetryState } from '../../shared/contracts/model-attempts.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';
import type { ChatMessagePart, WorkSessionAttentionKind } from '../../shared/contracts/chat.ts';
import type {
  PermissionMode,
  Workspace,
  SandboxState,
  ProjectEditorInput,
} from '../../shared/contracts/workspaces.ts';
import type { ActiveConversationMode } from '../../shared/conversation-modes.ts';
export type {
  BeginRun,
  FinishRun,
  RunRecord,
  RunStatus,
  SaveOutput,
} from '../../harness/ports/run-store.ts';
export type MessageStatus = 'partial' | 'complete' | 'interrupted';

export interface SessionSummary {
  conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
  sessionId: string;
  characterId?: string | null;
  characterRevision?: number | null;
  workspaceRoot?: string | null;
  projectRevision?: number | null;
  workspaceId?: string | null;
  workspaceBoundAt?: number | null;
  permissionMode?: PermissionMode;
  reasoningLevel?: string | null;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number | null;
  archivedAt?: number | null;
  isUnread?: boolean;
}

export interface MessageSummary {
  command?: import('../../shared/contracts/conversation-commands.ts').ConversationCommandMessage;
  messageId: string;
  sessionId: string;
  runId: string;
  sequence: number;
  role: 'user' | 'assistant';
  status: MessageStatus;
  revision: number;
  preview: string;
  contentLength: number;
  createdAt: number;
  updatedAt: number;
}

export interface MessageRecord extends MessageSummary {
  teamReceiptOnly?: true;
  inputContext?: import('../../shared/contracts/message-input-context.ts').MessageInputContext;
  modelRequest?: ModelRetryState;
  contextCompaction?: ContextCompactionProgress;
  steers?: import('../../shared/contracts/session-inputs.ts').DeliveredSteer[];
  attachments?: import('../../shared/contracts/attachments.ts').MessageAttachment[];
  content: string;
  parts: ChatMessagePart[];
}
export interface Page<T, Cursor> {
  items: T[];
  nextCursor: Cursor | null;
}
export interface SessionCursor {
  updatedAt: number;
  sessionId: string;
}
export interface MessageCursor {
  sequence: number;
  messageId: string;
}
export interface WorkSessionAttentionRecord {
  sessionId: string;
  runId: string;
  kind: WorkSessionAttentionKind;
}
export interface CreateSession {
  conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
  sessionId: string;
  title: string;
}
// 业务只依赖此异步接口；连接、SQL、线程和迁移归基础设施所有。
export interface ConversationStore
  extends
    RunStore,
    ToolStore,
    ApprovalStore,
    QuestionStore,
    ModelAttemptStore,
    CommandStore,
    TodoStore,
    ImageContextStore,
    ImageUploadStore,
    MessageImageStore,
    ImageAnnotationStore,
    ConversationBranchStore,
    SideChatStore,
    ConversationCommandStore,
    SessionInputStore,
    AttachmentStore {
  getContextCompaction(sessionId: string): Promise<{
    throughSequence: number;
    summary: string;
    createdAt: number;
  } | null>;
  beginContextCompactionAttempt(input: {
    attemptId: string;
    sessionId: string;
    runId: string;
    modelId: string;
  }): Promise<void>;
  completeContextCompactionAttempt(input: {
    attemptId: string;
    runId: string;
    usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
  }): Promise<void>;
  failContextCompactionAttempt(input: {
    attemptId: string;
    runId: string;
    status: 'failed' | 'cancelled';
    usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
  }): Promise<void>;
  saveContextCompaction(input: {
    attemptId: string;
    sessionId: string;
    runId: string;
    throughSequence: number;
    expectedThroughSequence: number;
    summary: string;
    usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
    progressOperationId?: string;
  }): Promise<ContextCompactionProgress | void>;
  listToolResultPrunes(sessionId: string): Promise<string[]>;
  markToolResultsPruned(input: { sessionId: string; executionIds: string[] }): Promise<void>;
  getRunStepCheckpoint(input: {
    runId: string;
    sessionId: string;
  }): Promise<{ throughPartOrdinal: number; summary: string; createdAt: number } | null>;
  saveRunStepCheckpoint(input: {
    attemptId: string;
    sessionId: string;
    runId: string;
    throughPartOrdinal: number;
    /** 无已有检查点时为 -1。 */
    expectedThroughPartOrdinal: number;
    summary: string;
    usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
  }): Promise<void>;
  registerWorkspace(
    input: {
      workspaceId: string;
      root: string;
      kind: Workspace['kind'];
      selected: boolean;
    },
    conversationMode?: ActiveConversationMode,
  ): Promise<Workspace>;
  getWorkspace(workspaceId: string): Promise<Workspace | null>;
  findProjectByPrimary(root: string): Promise<Workspace | null>;
  getBoundWorkspace(sessionId: string): Promise<{ workspaceId: string; root: string } | null>;
  saveProject(
    input: ProjectEditorInput & { workspaceId: string },
    mode: ActiveConversationMode,
  ): Promise<Workspace>;
  listWorkspaceRoots(): Promise<string[]>;
  listWorkspaces(conversationMode?: ActiveConversationMode): Promise<Workspace[]>;
  selectWorkspace(
    workspaceId: string,
    conversationMode?: ActiveConversationMode,
  ): Promise<Workspace>;
  removeWorkspace(workspaceId: string, conversationMode?: ActiveConversationMode): Promise<void>;
  listArchivedWorkspaces(conversationMode?: ActiveConversationMode): Promise<Workspace[]>;
  setWorkspaceArchived(
    input: { workspaceId: string; archived: boolean },
    conversationMode?: ActiveConversationMode,
  ): Promise<void>;
  setWorkspaceOrder(
    workspaceIds: string[],
    conversationMode?: ActiveConversationMode,
  ): Promise<void>;
  setPermission(input: { sessionId: string; mode: PermissionMode }): Promise<SessionSummary>;
  setReasoningLevel(input: { sessionId: string; level: string }): Promise<SessionSummary>;
  getSandboxSetup(): Promise<{ attempted: boolean; state: SandboxState } | null>;
  saveSandboxSetup(input: { attempted: boolean; state: SandboxState }): Promise<void>;
  setSessionWorkspace(input: { sessionId: string; workspaceRoot: string }): Promise<SessionSummary>;
  createSession(input: CreateSession): Promise<SessionSummary>;
  getSession(sessionId: string): Promise<SessionSummary | null>;
  listTeamDirectChats(): Promise<
    import('../../shared/contracts/team-direct.ts').TeamDirectSummary[]
  >;
  listSessions(input: {
    conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
    limit?: number;
    before?: SessionCursor;
    archived?: boolean;
  }): Promise<Page<SessionSummary, SessionCursor>>;
  listWorkSessionAttention(): Promise<WorkSessionAttentionRecord[]>;
  updateSessionSidebar(input: {
    sessionId: string;
    pinned?: boolean;
    title?: string;
    archived?: boolean;
    unread?: boolean;
  }): Promise<SessionSummary>;
  claimAutoSessionTitle(input: { sessionId: string; inputMessageId: string }): Promise<boolean>;
  commitAutoSessionTitle(input: {
    sessionId: string;
    inputMessageId: string;
    title: string;
  }): Promise<boolean>;
  getRun(runId: string): Promise<RunRecord | null>;
  getActiveRun(sessionId: string): Promise<RunRecord | null>;
  saveOutput(input: SaveOutput): Promise<MessageSummary>;
  listMessages(input: {
    sessionId: string;
    modelHistory?: boolean;
    limit?: number;
    before?: MessageCursor;
  }): Promise<Page<MessageSummary, MessageCursor>>;
  /** 从已压缩边界向后读取最早的完整历史，供超过加载上限的旧会话恢复。 */
  listOldestMessages(input: {
    sessionId: string;
    afterSequence: number;
    beforeSequence: number;
    limit: number;
    includeInterrupted?: boolean;
  }): Promise<MessageSummary[]>;
  getMessage(messageId: string): Promise<MessageRecord | null>;
}

export type SyncConversationStore = {
  [Key in keyof ConversationStore]: (
    ...args: Parameters<ConversationStore[Key]>
  ) => Awaited<ReturnType<ConversationStore[Key]>>;
};
