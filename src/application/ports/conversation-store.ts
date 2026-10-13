import type { RunRecord, RunStore, SaveOutput } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
export type {
  BeginRun,
  FinishRun,
  RunRecord,
  RunStatus,
  SaveOutput,
} from '../../harness/ports/run-store.ts';
export type MessageStatus = 'partial' | 'complete' | 'interrupted';

export interface SessionSummary {
  sessionId: string;
  workspaceRoot?: string | null;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface MessageSummary {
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
export interface CreateSession {
  sessionId: string;
  title: string;
}
// 业务只依赖此异步接口；连接、SQL、线程和迁移归基础设施所有。
export interface ConversationStore extends RunStore, ToolStore {
  setSessionWorkspace(input: { sessionId: string; workspaceRoot: string }): Promise<SessionSummary>;
  createSession(input: CreateSession): Promise<SessionSummary>;
  getSession(sessionId: string): Promise<SessionSummary | null>;
  listSessions(input: {
    limit?: number;
    before?: SessionCursor;
  }): Promise<Page<SessionSummary, SessionCursor>>;
  getRun(runId: string): Promise<RunRecord | null>;
  getActiveRun(sessionId: string): Promise<RunRecord | null>;
  saveOutput(input: SaveOutput): Promise<MessageSummary>;
  listMessages(input: {
    sessionId: string;
    limit?: number;
    before?: MessageCursor;
  }): Promise<Page<MessageSummary, MessageCursor>>;
  getMessage(messageId: string): Promise<MessageRecord | null>;
}

export type SyncConversationStore = {
  [Key in keyof ConversationStore]: (
    ...args: Parameters<ConversationStore[Key]>
  ) => Awaited<ReturnType<ConversationStore[Key]>>;
};
