import type {
  ContextArchiveAttemptResult,
  ContextArchiveChunk,
  ContextArchiveHead,
  ContextArchiveJob,
  ContextArchiveLease,
  ContextArchivePage,
  ContextArchivePagePlan,
  ContextArchiveQuery,
  ContextArchiveQueryResult,
} from '../../shared/contracts/context-archive.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';

export interface ContextCompactionProgressStore {
  beginContextCompactionProgress(input: {
    runId: string;
    operationId: string;
  }): Promise<ContextCompactionProgress>;
  updateContextCompactionProgress(
    input: Omit<ContextCompactionProgress, 'sessionId' | 'revision' | 'updatedAt'>,
  ): Promise<ContextCompactionProgress>;
}

export interface ContextArchiveStore {
  measureContextArchiveHistory(input: {
    runId: string;
    afterSequence: number;
    beforeSequence?: number;
  }): Promise<{ bytes: number; messageCount: number; oldestThroughSequence: number | null }>;
  getContextArchiveHead(input: { runId: string }): Promise<ContextArchiveHead | null>;
  prepareContextArchive(input: {
    runId: string;
    throughSequence: number;
    expectedThroughSequence: number;
    ruleVersion: string;
  }): Promise<ContextArchiveJob>;
  /** At most 16 new source chunks (8 KiB each) per call. Repeat until ready. */
  freezeContextArchive(input: ContextArchiveLease): Promise<ContextArchiveJob>;
  listContextArchiveChunks(
    input: ContextArchiveLease & {
      afterOrdinal?: number;
      limit?: number;
    },
  ): Promise<{ items: ContextArchiveChunk[]; nextOrdinal: number | null }>;
  listContextArchivePages(
    input: ContextArchiveLease & {
      cursor?: string;
      limit?: number;
    },
  ): Promise<{ items: ContextArchivePage[]; nextCursor: string | null }>;
  /** Current job pages, or this job's previous published root, only. */
  getContextArchivePage(
    input: ContextArchiveLease & {
      pageId: string;
    },
  ): Promise<ContextArchivePage | null>;
  /** Persists exact supplied ranges before request. Returns prior page on idempotent replay. */
  beginContextArchiveAttempt(
    input: ContextArchivePagePlan & {
      attemptId: string;
      modelId: string;
    },
  ): Promise<ContextArchivePage | null>;
  /** Atomically completes the real compaction attempt and stores immutable page. */
  saveContextArchivePage(input: ContextArchiveAttemptResult): Promise<ContextArchivePage>;
  failContextArchiveAttempt(
    input: ContextArchiveLease & {
      attemptId: string;
      status: 'failed' | 'cancelled';
      usage?: ModelTokenUsage;
    },
  ): Promise<void>;
  publishContextArchive(
    input: ContextArchiveLease & {
      rootPageId: string;
    },
  ): Promise<ContextArchiveHead>;
  queryContextArchive(
    input: { runId: string } & ContextArchiveQuery,
  ): Promise<ContextArchiveQueryResult>;
}
