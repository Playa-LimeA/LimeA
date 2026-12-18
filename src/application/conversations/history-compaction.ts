import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { StartRun } from '../../harness/core/run-types.ts';
import { estimateContextTokens } from '../../harness/core/context-usage.ts';
import { stepCheckpointMessage } from './step-checkpoint.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../ports/context-archive-store.ts';
import type { createContextArchiveService } from './context-archive-service.ts';
import {
  ContextCompactionError,
  ContextHistoryTooLargeError,
  summarizeContext,
  type ContextCompactionBudget,
} from './context-compaction.ts';

export type HistoryArchive = Pick<ReturnType<typeof createContextArchiveService>, 'compact'> & {
  getHead: ContextArchiveStore['getContextArchiveHead'];
};
export type CompactionContext = Pick<
  Parameters<StartRun['loadHistory']>[1],
  'runId' | 'model' | 'signal' | 'reportContextCompaction' | 'preferences'
> & {
  modelRef: string;
  compactionBudget: ContextCompactionBudget;
};
export type StoredCompaction =
  Awaited<ReturnType<ConversationStore['getContextCompaction']>> | undefined;

export async function compactArchivedHistory(
  archive: HistoryArchive,
  context: CompactionContext,
  throughSequence: number,
  stored: StoredCompaction,
) {
  try {
    await archive.compact({
      runId: context.runId,
      throughSequence,
      expectedThroughSequence: stored?.throughSequence ?? 0,
      model: context.model,
      modelRef: context.modelRef,
      signal: context.signal,
      requestBudget: context.compactionBudget,
      ...(context.reportContextCompaction ? { onProgress: context.reportContextCompaction } : {}),
      ...(context.preferences ? { preferences: context.preferences } : {}),
    });
  } catch (error) {
    const code = (error as { detail?: { code?: string } } | null)?.detail?.code;
    if (code === 'context-archive-limit') throw new ContextHistoryTooLargeError();
    if (code?.startsWith('context-archive-')) throw new ContextCompactionError();
    throw error;
  }
}

export async function compactHistorySummary(
  store: ConversationStore,
  context: CompactionContext,
  sessionId: string,
  throughSequence: number,
  stored: StoredCompaction,
  history: ModelMessage[],
  progressStore?: ContextCompactionProgressStore,
) {
  const progress = await progressStore?.beginContextCompactionProgress({
    runId: context.runId,
    operationId: randomUUID(),
  });
  const notify = (state: ContextCompactionProgress) => {
    try {
      context.reportContextCompaction?.(state);
    } catch {
      /* 持久快照可恢复展示 */
    }
  };
  if (progress) notify(progress);

  let attemptId: string | null = null;
  let completedUsage: ModelTokenUsage | undefined;
  try {
    const result = await summarizeContext({
      model: context.model,
      history,
      ...(stored?.summary ? { previousSummary: stored.summary } : {}),
      signal: context.signal,
      requestBudget: context.compactionBudget,
      ...(context.preferences ? { timeoutMs: context.preferences.timeoutMs } : {}),
      ...(context.preferences ? { retryCount: context.preferences.retryCount } : {}),
      onRetry: async (usage) => {
        if (!attemptId) throw new ContextCompactionError();
        await store.failContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          status: 'failed',
          ...(usage ? { usage } : {}),
        });
        attemptId = null;
      },
      onAttemptStart: async () => {
        if (attemptId) throw new ContextCompactionError();
        attemptId = randomUUID();
        await store.beginContextCompactionAttempt({
          attemptId,
          sessionId,
          runId: context.runId,
          modelId: context.model.modelId ?? context.modelRef,
        });
      },
      onIntermediate: async (usage) => {
        if (!attemptId) throw new ContextCompactionError();
        await store.completeContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          ...(usage ? { usage } : {}),
        });
        attemptId = null;
      },
    });
    completedUsage = result.usage;
    if (context.signal.aborted || !attemptId) throw new ContextCompactionError();
    const completed = await store.saveContextCompaction({
      attemptId,
      sessionId,
      runId: context.runId,
      throughSequence,
      expectedThroughSequence: stored?.throughSequence ?? 0,
      summary: result.text,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(progress ? { progressOperationId: progress.operationId } : {}),
    });
    if (completed) notify(completed);
  } catch (error) {
    const reportedUsage =
      error instanceof ContextCompactionError ? (error.usage ?? completedUsage) : completedUsage;
    if (attemptId)
      await store
        .failContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          status: context.signal.aborted ? 'cancelled' : 'failed',
          ...(reportedUsage ? { usage: reportedUsage } : {}),
        })
        .catch(() => {});
    if (progress && progressStore)
      await progressStore
        .updateContextCompactionProgress({
          runId: progress.runId,
          operationId: progress.operationId,
          status: context.signal.aborted ? 'cancelled' : 'failed',
          phase: progress.phase,
          completedBatches: 0,
          reusedBatches: 0,
        })
        .then(notify)
        .catch(() => {});
    throw error;
  }
}

/** 将当前运行的一段已结束步骤摘要为持久检查点，成功时原子提交尝试与检查点。 */
export async function compactRunStepCheckpoint(
  store: ConversationStore,
  context: CompactionContext,
  sessionId: string,
  input: {
    throughPartOrdinal: number;
    expectedThroughPartOrdinal: number;
    history: ModelMessage[];
  },
): Promise<{ summary: string; message: ModelMessage }> {
  let attemptId: string | null = null;
  let completedUsage: ModelTokenUsage | undefined;
  try {
    const before = estimateContextTokens(input.history);
    if (before <= 0) throw new ContextCompactionError();
    const result = await summarizeContext({
      model: context.model,
      history: input.history,
      signal: context.signal,
      requestBudget: context.compactionBudget,
      ...(context.preferences ? { timeoutMs: context.preferences.timeoutMs } : {}),
      ...(context.preferences ? { retryCount: context.preferences.retryCount } : {}),
      onRetry: async (usage) => {
        if (!attemptId) throw new ContextCompactionError();
        await store.failContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          status: 'failed',
          ...(usage ? { usage } : {}),
        });
        attemptId = null;
      },
      onAttemptStart: async () => {
        if (attemptId) throw new ContextCompactionError();
        attemptId = randomUUID();
        await store.beginContextCompactionAttempt({
          attemptId,
          sessionId,
          runId: context.runId,
          modelId: context.model.modelId ?? context.modelRef,
        });
      },
      onIntermediate: async (usage) => {
        if (!attemptId) throw new ContextCompactionError();
        await store.completeContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          ...(usage ? { usage } : {}),
        });
        attemptId = null;
      },
    });
    completedUsage = result.usage;
    if (context.signal.aborted || !attemptId) throw new ContextCompactionError();
    const message = stepCheckpointMessage(result.text);
    if (estimateContextTokens(message) >= before)
      throw new ContextCompactionError(false, result.usage);
    await store.saveRunStepCheckpoint({
      attemptId,
      sessionId,
      runId: context.runId,
      throughPartOrdinal: input.throughPartOrdinal,
      expectedThroughPartOrdinal: input.expectedThroughPartOrdinal,
      summary: result.text,
      ...(result.usage ? { usage: result.usage } : {}),
    });
    return { summary: result.text, message };
  } catch (error) {
    const reportedUsage =
      error instanceof ContextCompactionError ? (error.usage ?? completedUsage) : completedUsage;
    if (attemptId)
      await store
        .failContextCompactionAttempt({
          attemptId,
          runId: context.runId,
          status: context.signal.aborted ? 'cancelled' : 'failed',
          ...(reportedUsage ? { usage: reportedUsage } : {}),
        })
        .catch(() => {});
    throw error;
  }
}
