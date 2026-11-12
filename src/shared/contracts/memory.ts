import { z } from 'zod';
import type { ModelTokenUsage } from './model-attempts.ts';

export const MEMORY_LIMITS = Object.freeze({
  rulesVersion: 1,
  characters: { profile: 400, workspace: 500, character: 150 },
  entries: 32,
  sourceBytes: 16 * 1024,
  sourceParts: 1000,
  batchSources: 4,
  inputBytes: 32 * 1024,
  inputTokens: 8192,
  outputTokens: 1024,
  outputBytes: 8 * 1024,
  timeoutMs: 60_000,
  attempts: 3,
  dailyCalls: 20,
  dailyUnits: 100_000,
  pendingPerBucket: 256,
  pendingTotal: 2048,
  expiryMs: 7 * 86400_000,
  quietMs: 10_000,
  maxWaitMs: 60_000,
  profileWaitMs: 600_000,
  profileSources: 5,
  pluginCount: 8,
  pluginTimeoutMs: 500,
  pluginsTimeoutMs: 1000,
  pluginBytes: 4096,
  pluginCharacters: 1000,
  pluginsBytes: 8192,
  pluginsCharacters: 2000,
  injectionBytes: 16 * 1024,
  injectionTokens: 2048,
  windowMargin: 512,
});
export const memoryKindSchema = z.enum(['profile', 'workspace', 'character']);
export type MemoryKind = z.infer<typeof memoryKindSchema>;
const id = z.string().min(1).max(128);
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const memorySelectionSchema = z.object({ profileId: id, offeringId: id }).strict();
export type MemorySelection = z.infer<typeof memorySelectionSchema>;
export const memorySettingsInputSchema = z
  .object({
    requestKey: id,
    expectedRevision: version,
    enabled: z.boolean(),
    profileEnabled: z.boolean(),
    workspaceEnabled: z.boolean(),
    characterEnabled: z.boolean(),
    pluginsEnabled: z.boolean(),
    modelSelection: memorySelectionSchema.nullable(),
  })
  .strict();
export type MemorySettingsInput = z.infer<typeof memorySettingsInputSchema>;
export interface MemorySettings extends Omit<
  MemorySettingsInput,
  'requestKey' | 'expectedRevision'
> {
  revision: number;
  dataRevision: number;
  modelFingerprint: string | null;
  rulesVersion: number;
}
export const memoryClassificationSchema = z.enum(['fact', 'preference', 'inference']);
export type MemoryClassification = z.infer<typeof memoryClassificationSchema>;
export interface MemoryEntry {
  entryId: string;
  revision: number;
  text: string;
  classification: MemoryClassification;
  locked: boolean;
  position: number;
  updatedAt: number;
}
export interface MemoryBucket {
  bucketId: string;
  kind: MemoryKind;
  scopeKey: string;
  enabled: boolean;
  epoch: number;
  version: number;
  leaseGeneration: number;
  entries: MemoryEntry[];
}
export const memoryMutationSchema = z
  .object({
    requestKey: id,
    bucketId: id,
    expectedVersion: version,
    target: z.object({ entryId: id, revision: version }).strict().optional(),
    op: z.enum(['add', 'edit', 'delete', 'reset', 'lock', 'unlock', 'enable', 'disable']),
    text: z.string().trim().min(1).max(2000).optional(),
    classification: memoryClassificationSchema.optional(),
  })
  .strict();
export type MemoryMutation = z.infer<typeof memoryMutationSchema>;
export interface MemoryReceipt {
  version: number;
  epoch?: number;
  bucketId?: string;
  entryId?: string;
  jobId?: string;
  skipped?: number;
}
export const memoryDraftSchema = z
  .object({
    keepIds: z.array(id).max(32),
    replace: z
      .array(
        z
          .object({
            entryId: id,
            text: z.string().trim().min(1).max(2000),
            classification: memoryClassificationSchema,
          })
          .strict(),
      )
      .max(32),
    add: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(2000),
            classification: memoryClassificationSchema,
          })
          .strict(),
      )
      .max(32),
    dropIds: z.array(id).max(32),
  })
  .strict();
export type MemoryDraft = z.infer<typeof memoryDraftSchema>;
export interface MemorySourceRecord {
  sourceId: string;
  runId: string;
  records: {
    category: 'user' | 'assistant' | 'tool';
    messageId: string;
    partId?: string;
    text: string;
  }[];
}
export type MemoryJobState =
  | 'queued'
  | 'requesting'
  | 'result_ready'
  | 'published'
  | 'noop'
  | 'failed'
  | 'unknown'
  | 'stale'
  | 'blocked_connection';
export interface MemoryLease {
  jobId: string;
  epoch: number;
  baseVersion: number;
  leaseGeneration: number;
  settingsRevision: number;
}
export const memoryRequestSchema = z
  .object({
    prompt: z.string().min(1).max(32768),
    maxOutputTokens: z.literal(1024),
    maxOutputBytes: z.literal(8192),
    timeoutMs: z.literal(60000),
    contextSummary: z.literal(true),
    allowToolCalls: z.literal(false),
    rulesVersion: z.literal(1),
    modelFingerprint: z.string().length(64),
    sourceIds: z.array(id).min(1).max(4),
    baseRevisions: z.array(z.object({ entryId: id, revision: version }).strict()).max(32),
    estimatedInputTokens: z.number().int().min(0).max(8192),
    contextWindow: z.number().int().min(4096),
  })
  .strict();
export type MemoryRequest = z.infer<typeof memoryRequestSchema>;
export interface MemoryJob extends MemoryLease {
  bucketId: string;
  kind: MemoryKind;
  state: MemoryJobState;
  selection: MemorySelection;
  fingerprint: string;
  base: MemoryEntry[];
  sources: MemorySourceRecord[];
  request: MemoryRequest | null;
  errorCode: string | null;
  createdAt: number;
  updatedAt: number;
  attempts: number;
}
export type MemoryConnectionResolution =
  { status: 'resolved'; fingerprint: string } | { status: 'unavailable'; code: string };
export interface MemoryUsageDay {
  day: string;
  reservedCalls: number;
  chargedUnits: number;
  knownTokens: number;
  unknownAttempts: number;
}
export interface MemoryProvenanceNode {
  key: string;
  type: 'revision' | 'job' | 'source' | 'manual';
  data: Record<string, unknown>;
}
export interface MemoryOverview {
  nextCursor: number | null;
  injectionOmissions?: readonly string[];
  settings: MemorySettings;
  buckets: MemoryBucket[];
  jobs: MemoryJob[];
  usage: MemoryUsageDay[];
  skipped: { reason: string; count: number }[];
}
export interface MemoryAttemptResult {
  attemptId: string;
  requestHash: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  result?: MemoryDraft;
  usage?: ModelTokenUsage;
  errorCode?: string;
}
export interface MemoryExportPage {
  dataRevision: number;
  rows: { table: string; record: Record<string, unknown> }[];
  cursor: { table: number; after: number } | null;
}
export interface MemoryApi {
  getOverview(input?: { cursor?: number | undefined }): Promise<MemoryOverview>;
  saveSettings(input: MemorySettingsInput): Promise<MemoryReceipt>;
  ensureBucket(input: { kind: MemoryKind; scopeKey: string }): Promise<MemoryBucket>;
  mutate(input: MemoryMutation): Promise<MemoryReceipt>;
  retry(input: {
    requestKey: string;
    jobId: string;
    expectedState: MemoryJobState;
    acknowledgeUnknown: boolean;
  }): Promise<MemoryReceipt>;
  dismiss(input: {
    requestKey: string;
    jobId: string;
    expectedState: MemoryJobState;
  }): Promise<MemoryReceipt>;
  provenance(input: {
    bucketId: string;
    entryId: string;
    revision: number;
    cursor?: number | undefined;
  }): Promise<{ nodes: MemoryProvenanceNode[]; nextCursor: number | null }>;
  exportPage(input: {
    dataRevision: number;
    cursor?: { table: number; after: number } | undefined;
  }): Promise<MemoryExportPage>;
  purge(input: { requestKey: string; expectedRevision: number }): Promise<MemoryReceipt>;
}
