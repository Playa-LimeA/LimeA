export type RunStatus = 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type MessageStatus = 'partial' | 'complete' | 'interrupted';

export interface SessionSummary {
  sessionId: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface RunRecord {
  runId: string;
  sessionId: string;
  requestKey: string;
  inputMessageId: string;
  outputMessageId: string;
  modelRef: string | null;
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
  errorCode: string | null;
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
export interface BeginRun {
  sessionId: string;
  runId: string;
  requestKey: string;
  inputMessageId: string;
  outputMessageId: string;
  content: string;
  modelRef?: string;
}
export interface SaveOutput {
  runId: string;
  revision: number;
  content: string;
}
export interface FinishRun extends SaveOutput {
  status: 'completed' | 'cancelled' | 'failed';
  errorCode?: string;
}

// 业务只依赖此异步接口；连接、SQL、线程和迁移归基础设施所有。
export interface ConversationStore {
  createSession(input: CreateSession): Promise<SessionSummary>;
  getSession(sessionId: string): Promise<SessionSummary | null>;
  listSessions(input: {
    limit?: number;
    before?: SessionCursor;
  }): Promise<Page<SessionSummary, SessionCursor>>;
  beginRun(input: BeginRun): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord | null>;
  saveOutput(input: SaveOutput): Promise<MessageSummary>;
  finishRun(input: FinishRun): Promise<RunRecord>;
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
