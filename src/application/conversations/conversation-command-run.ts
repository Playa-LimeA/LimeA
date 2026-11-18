import type { StartRun } from '../../harness/core/run-types.ts';
import type { ConversationCommandAttempt } from '../ports/conversation-command-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ContextCompactionBudget } from './context-compaction.ts';
import type { createManualHistoryCompactor } from './chat-history.ts';
import { ChatServiceError } from './errors.ts';

/** 命令持久事实归仓储，普通回答生命周期仍由原运行内核管理。 */
export function createConversationCommandRunStage(options: {
  command: ConversationCommandAttempt;
  conversations: ConversationStore;
  compactor: ReturnType<typeof createManualHistoryCompactor>;
  compactionBudget: ContextCompactionBudget;
  modelRef: string;
  inputContent: string;
}): NonNullable<StartRun['beforeReply']> {
  const { command, conversations } = options;
  return async (run, context) => {
    const read = async () => {
      const receipt = await conversations.getConversationCommand(command.requestKey);
      if (!receipt || receipt.attempt !== command.attempt || receipt.targetRunId !== run.runId)
        throw new ChatServiceError('conversation-command-conflict', '命令运行关联不匹配');
      return receipt;
    };
    let receipt = await read();
    if (receipt.cancelRequestedAt !== null || context.signal.aborted) return { kind: 'cancelled' };
    if (receipt.command !== 'compact') return { kind: 'reply' };

    const compactionContext = {
      ...context,
      inputContent: options.inputContent,
      modelRef: options.modelRef,
      compactionBudget: options.compactionBudget,
    };
    let changed = receipt.compactionCompleted;
    if (!receipt.compactionCompleted) {
      if (receipt.compactionThroughSequence === null) {
        const throughSequence = await options.compactor.boundary(
          run.sessionId,
          run.inputMessageId,
          compactionContext,
        );
        receipt = await conversations.setConversationCommandCompaction({
          ...command,
          throughSequence,
        });
      }
      const throughSequence = receipt.compactionThroughSequence!;
      const stored = await conversations.getContextCompaction(run.sessionId);
      changed = throughSequence > (stored?.throughSequence ?? 0);
      receipt = await read();
      if (receipt.cancelRequestedAt !== null || context.signal.aborted)
        return { kind: 'cancelled' };
      await options.compactor.compact(
        run.sessionId,
        run.inputMessageId,
        compactionContext,
        throughSequence,
      );
      await conversations.setConversationCommandCompaction({
        ...command,
        completed: true,
      });
    }
    receipt = await read();
    if (receipt.cancelRequestedAt !== null || context.signal.aborted) return { kind: 'cancelled' };
    if (!receipt.content) {
      return { kind: 'complete', content: changed ? '上下文已压缩' : '无需压缩' };
    }
    receipt = await conversations.dispatchConversationCommandBody({ ...command, runId: run.runId });
    if (receipt.cancelRequestedAt !== null || context.signal.aborted) return { kind: 'cancelled' };
    return { kind: 'reply' };
  };
}
