import type {
  MemorySettings,
  MemorySettingsInput,
  MemoryReceipt,
  MemoryBucket,
  MemoryMutation,
  MemoryKind,
  MemoryOverview,
  MemoryJob,
  MemoryLease,
  MemoryConnectionResolution,
  MemorySelection,
  MemoryRequest,
  MemoryAttemptResult,
  MemoryApi,
} from '../../shared/contracts/memory.ts';

import type {
  MemoryWriteResult,
  MemoryWriteTarget,
  MemoryWriteTool,
} from '../../shared/contracts/tools/memory.ts';

export interface MemoryStore {
  getMemoryWriteTool(runId: string): Promise<MemoryWriteTool | null>;
  executeMemoryWrite(input: {
    executionId: string;
    targetInStep?: MemoryWriteTarget & { stepId: string };
  }): Promise<MemoryWriteResult>;

  trimMemoryJob(input: MemoryLease & { sourceCount: number }): Promise<MemoryJob>;
  deferMemoryJob(input: MemoryLease & { reason: string }): Promise<void>;
  failMemoryJob(input: MemoryLease & { reason: string }): Promise<void>;
  getMemorySettings(): Promise<MemorySettings>;
  findMemoryMutation(input: {
    requestKey: string;
    request: unknown;
  }): Promise<MemoryReceipt | null>;
  updateMemorySettings(
    input: MemorySettingsInput & { fingerprint: string | null },
  ): Promise<MemoryReceipt>;
  ensureMemoryBucket(input: { kind: MemoryKind; scopeKey: string }): Promise<MemoryBucket>;
  getMemoryOverview(input?: { cursor?: number | undefined }): Promise<MemoryOverview>;
  getMemorySnapshot(input: {
    runId: string;
    teamProfileOnly?: boolean;
  }): Promise<{ settings: MemorySettings; buckets: MemoryBucket[] }>;
  mutateMemory(input: MemoryMutation): Promise<MemoryReceipt>;
  claimMemoryJob(input: {
    now: number;
    expectedSettingsRevision: number;
    selection: MemorySelection;
    resolution: MemoryConnectionResolution;
  }): Promise<MemoryJob | null>;
  getMemoryJob(input: { jobId: string }): Promise<MemoryJob>;
  resumeBlockedMemoryJob(
    input: MemoryLease & { resolution: MemoryConnectionResolution },
  ): Promise<MemoryJob>;
  startMemoryAttempt(
    input: MemoryLease & { requestHash: string; request?: MemoryRequest },
  ): Promise<{ attemptId: string; request: MemoryRequest }>;
  settleMemoryAttempt(input: MemoryAttemptResult): Promise<void>;
  publishMemoryJob(input: MemoryLease): Promise<void>;
  skipMemoryJob(input: MemoryLease & { reason: string }): Promise<void>;
  retryMemoryJob(input: Parameters<MemoryApi['retry']>[0]): Promise<MemoryReceipt>;
  dismissMemoryJob(input: Parameters<MemoryApi['dismiss']>[0]): Promise<MemoryReceipt>;
  getMemoryProvenance(
    input: Parameters<MemoryApi['provenance']>[0],
  ): ReturnType<MemoryApi['provenance']>;
  exportMemoryPage(
    input: Parameters<MemoryApi['exportPage']>[0],
  ): ReturnType<MemoryApi['exportPage']>;
  purgeMemory(input: Parameters<MemoryApi['purge']>[0]): Promise<MemoryReceipt>;
  recoverMemoryJobs(): Promise<void>;
  cleanMemory(input: { now: number }): Promise<void>;
}
export type SyncMemoryStore = {
  [K in keyof MemoryStore]: (
    ...args: Parameters<MemoryStore[K]>
  ) => Awaited<ReturnType<MemoryStore[K]>>;
};
