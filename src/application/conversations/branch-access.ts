import type { ConversationBranchStore } from '../ports/conversation-branch-store.ts';

/**
 * 历史运行对会话可见：运行属于该会话，或是该会话分支历史继承的来源运行。
 * 分支不复制工具执行记录，读取继承的工具结果、图片和知识操作结果时按此授权；
 * 无关会话仍互相隔离。未接入分支存储的调用方只按原始归属判断。
 */
export async function runVisibleToSession(
  store: Partial<Pick<ConversationBranchStore, 'canSessionReadRun'>>,
  run: { runId: string; sessionId: string } | null | undefined,
  sessionId: string,
): Promise<boolean> {
  if (!run) return false;
  if (run.sessionId === sessionId) return true;
  return (await store.canSessionReadRun?.({ sessionId, runId: run.runId })) ?? false;
}
