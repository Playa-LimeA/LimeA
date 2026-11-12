import type { SessionSummary } from './conversation-store.ts';

/** 分支来源，仅用于溯源导航；来源会话归档或不可用不影响分支自身。 */
export interface ConversationBranchSource {
  sourceSessionId: string;
  sourceMessageId: string;
  sourceSequence: number;
  /** 来源会话当前标题；来源已不存在时为 null。 */
  sourceTitle: string | null;
  createdAt: number;
}

export interface ConversationBranchStore {
  /**
   * 在单个事务中把来源会话截至锚点消息（含）的运行、消息、分块与图片快照复制为新会话。
   * 工具执行记录不复制，保留原始归属；锚点之后的运行、待审批操作与运行中命令不进入分支。
   */
  createConversationBranch(input: {
    sessionId: string;
    messageId: string;
    branchSessionId: string;
    title: string;
  }): Promise<SessionSummary>;
  getConversationBranch(sessionId: string): Promise<ConversationBranchSource | null>;
  /** 分支运行对应的最初来源运行；非分支运行返回 null。 */
  getBranchSourceRun(runId: string): Promise<string | null>;
  /** 运行属于该会话，或是该会话分支历史继承的来源运行。 */
  canSessionReadRun(input: { sessionId: string; runId: string }): Promise<boolean>;
}
