import { randomUUID } from 'node:crypto';
import type { ModelMessage } from 'ai';
import type { StartRun } from '../../harness/core/run-types.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ContextArchiveStore } from '../ports/context-archive-store.ts';
import type { createContextArchiveService } from './context-archive-service.ts';
import {
  ContextCompactionError,
  ContextHistoryTooLargeError,
  summarizeContext,
  type ContextCompactionBudget,
} from './context-compaction.ts';

export type HistoryArchive = Pick<ReturnType<typeof createContextArchiveService>, 'compact'> & {
  measureHistory: ContextArchiveStore['measureContextArchiveHistory'];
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
) {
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
    await store.saveContextCompaction({
      attemptId,
      sessionId,
      runId: context.runId,
      throughSequence,
      expectedThroughSequence: stored?.throughSequence ?? 0,
      summary: result.text,
      ...(result.usage ? { usage: result.usage } : {}),
    });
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
