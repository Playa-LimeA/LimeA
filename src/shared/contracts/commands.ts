import { z } from 'zod';
import type { PermissionMode } from './workspaces.ts';

export const COMMAND_GLOBAL_CAPACITY = 8;
export const COMMAND_SESSION_CAPACITY = 4;
export const COMMAND_TOTAL_TIMEOUT_MS = 30 * 60_000;
export const COMMAND_FOREGROUND_WAIT_MS = 120_000;
export const COMMAND_MAX_FOREGROUND_WAIT_MS = 600_000;
export const COMMAND_LOG_MAX_BYTES = 64_000_000;
export const COMMAND_MODEL_MAX_BYTES = 48 * 1024;
export const COMMAND_PREVIEW_CHARS = 2_000;
export const COMMAND_PAGE_BYTES = 8_192;
export const COMMAND_TAIL_BYTES = 4_096;
export const COMMAND_STOP_GRACE_MS = 2_000;
export const COMMAND_LOG_RETENTION_MS = 7 * 24 * 60 * 60_000;
const id = z.string().min(1).max(192);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\0'));
export const shellDialectSchema = z.enum(['bash', 'zsh', 'pwsh', 'cmd']);
export type ShellDialect = z.infer<typeof shellDialectSchema>;
export const shellSnapshotSchema = z
  .object({
    id,
    dialect: shellDialectSchema,
    file: path,
    args: z.array(z.string()).max(8),
    name: z.string().min(1).max(128),
    version: z.string().max(128),
    platform: z.string().max(32),
  })
  .strict();
export type ShellSnapshot = z.infer<typeof shellSnapshotSchema>;
export const shellCatalogSchema = z
  .object({
    version: z.literal(1),
    platform: z.string().max(32),
    detectedAt: z.number().int().nonnegative(),
    entries: z
      .array(
        z
          .object({
            shell: shellSnapshotSchema,
            size: z.number().nonnegative(),
            modifiedAt: z.number().nonnegative(),
          })
          .strict(),
      )
      .max(64),
  })
  .strict();
export type ShellCatalogCache = z.infer<typeof shellCatalogSchema>;
export interface ShellInstallation extends ShellSnapshot {
  available: boolean;
  reason?: string;
}
export interface CommandSettings {
  selected: string;
  selectedDialect?: ShellDialect;
  defaultPermissionMode?: PermissionMode;
  installations: ShellInstallation[];
  resolved: ShellSnapshot | null;
  restrictionReason?: string;
  detectedAt?: number;
  refreshFailed?: boolean;
}
export const shellInputSchema = z
  .object({
    command: z
      .string()
      .trim()
      .min(1)
      .max(12_000)
      .refine((value) => !value.includes('\0')),
    cwd: path.optional(),
    shell: z.enum(['auto', 'bash', 'pwsh', 'cmd']).optional(),
    completion_policy: z.enum(['required', 'detached']).optional(),
    timeout_ms: z
      .number()
      .finite()
      .int()
      .positive()
      .min(1000)
      .max(COMMAND_TOTAL_TIMEOUT_MS)
      .nullable()
      .optional(),
    foreground_wait_ms: z
      .number()
      .finite()
      .int()
      .nonnegative()
      .transform((value) =>
        value === 0 ? 0 : Math.max(1000, Math.min(value, COMMAND_MAX_FOREGROUND_WAIT_MS)),
      )
      .optional(),
    run_in_background: z.boolean().optional(),
    wait_for_output_ms: z.number().finite().int().min(0).max(60_000).optional(),
    access: z
      .object({
        directories: z
          .array(z.object({ path, mode: z.enum(['read', 'write']) }).strict())
          .max(8)
          .optional(),
        domains: z
          .array(
            z
              .string()
              .min(1)
              .max(253)
              .regex(/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?)(?::[0-9]{1,5})?$/),
          )
          .max(8)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ShellInput = z.infer<typeof shellInputSchema>;
export const jobInputSchema = z
  .object({
    job_id: id.optional(),
    execution_id: id.optional(),
    action: z.enum(['status', 'stop', 'output', 'detach']).optional(),
    stream: z.enum(['stdout', 'stderr']).optional(),
    cursor: z.union([z.literal(0), z.string().min(1).max(1024)]).optional(),
    max_bytes: z.number().int().min(1).max(COMMAND_PAGE_BYTES).optional(),
    reason: z.string().trim().min(1).max(1000).optional(),
    wait_ms: z.number().int().min(0).max(60_000).optional(),
  })
  .strict()
  .refine((input) => {
    if (Boolean(input.job_id) === Boolean(input.execution_id)) return false;
    const action = input.action ?? 'status';
    if ((action === 'detach') !== Boolean(input.reason)) return false;
    if (
      action !== 'output' &&
      (input.execution_id ||
        input.stream ||
        input.cursor !== undefined ||
        input.max_bytes !== undefined)
    )
      return false;
    return action === 'status' || input.wait_ms === undefined;
  });
export type JobInput = z.infer<typeof jobInputSchema>;
export const commandStatusSchema = z.enum([
  'prepared',
  'running',
  'stopping',
  'exited',
  'timed_out',
  'stopped',
  'failed',
  'unknown',
]);
export type CommandStatus = z.infer<typeof commandStatusSchema>;
export const cleanupStateSchema = z.enum([
  'pending',
  'verified',
  'failed',
  'unknown',
  'not-required',
]);
export const commandResultSchema = z
  .object({
    type: z.literal('command'),
    completionPolicy: z.enum(['required', 'detached']).optional(),
    resultVersion: id.optional(),
    executionId: id,
    jobId: id.nullable(),
    status: z.union([commandStatusSchema, z.literal('backgrounded')]),
    exitCode: z.number().int().nullable(),
    terminationReason: z.string().max(128).nullable(),
    cleanupState: cleanupStateSchema,
    shell: shellSnapshotSchema,
    stdout: z.string(),
    stderr: z.string(),
    stdoutBytes: z.number().nonnegative(),
    stderrBytes: z.number().nonnegative(),
    persistedBytes: z.number().nonnegative(),
    captureTruncated: z.boolean(),
    viewTruncated: z.boolean(),
    stdoutPath: path.nullable(),
    stderrPath: path.nullable(),
    logVersion: id,
    startedAt: z.number().nonnegative(),
    finishedAt: z.number().nonnegative().nullable(),
    deadlineAt: z.number().nonnegative().nullable(),
    notice: z.string().max(2048).optional(),
  })
  .strict();
export type CommandResult = z.infer<typeof commandResultSchema>;
export const jobResultSchema = z
  .object({
    type: z.literal('job'),
    completionPolicy: z.enum(['required', 'detached']).optional(),
    resultVersion: id.optional(),
    action: z.enum(['status', 'stop', 'output', 'detach']),
    executionId: id,
    jobId: id.nullable(),
    status: commandStatusSchema,
    exitCode: z.number().int().nullable(),
    terminationReason: z.string().max(128).nullable(),
    cleanupState: cleanupStateSchema,
    stdout: z.string(),
    stderr: z.string(),
    totalBytes: z.number().nonnegative(),
    persistedBytes: z.number().nonnegative(),
    captureTruncated: z.boolean(),
    viewTruncated: z.boolean(),
    nextCursor: z.string().max(1024).nullable(),
    startByte: z.number().nonnegative(),
    endByte: z.number().nonnegative(),
    more: z.boolean(),
    logVersion: id,
  })
  .strict();
export type JobResult = z.infer<typeof jobResultSchema>;
export interface CommandRecord {
  executionId: string;
  sessionId: string;
  originRunId: string;
  workspaceId: string | null;
  cwd: string;
  permissionMode: 'request' | 'auto' | 'full';
  command: string;
  shell: ShellSnapshot;
  status: CommandStatus;
  jobId: string | null;
  pid: number | null;
  processIdentity: string | null;
  stdoutPath: string;
  stderrPath: string;
  logVersion: string;
  stdoutIdentity: string | null;
  stderrIdentity: string | null;
  stdoutBytes: number;
  stderrBytes: number;
  stdoutSaved: number;
  stderrSaved: number;
  captureTruncated: boolean;
  cleanupState: z.infer<typeof cleanupStateSchema>;
  exitCode: number | null;
  terminationReason: string | null;
  startedAt: number;
  finishedAt: number | null;
  deadlineAt: number | null;
  completionPolicy?: 'required' | 'detached';
  resultVersion?: string;
  noticeReadAt?: number | null;
  legacyNotice?: boolean;
  foregroundWaitMs: number;
  policyVersion: string;
  environment: {
    path: string | null;
    account: string;
    profile: 'enabled' | 'disabled' | 'unknown';
    profileObserved: 'unknown';
  };
  revision: number;
  notification: 'none' | 'pending' | 'delivered' | 'suppressed';
  deliveryRunId: string | null;
  logsClearedAt?: number | null | undefined;
  recovery?:
    | {
        kind: 'system-restart';
        bootedAt: number;
        verifiedAt: number;
        executionResult: 'unknown';
      }
    | undefined;
}
/** 从命令文本推断出的工作区外路径候选；只用于填写批准卡，不是安全边界。 */
export interface InferredCommandPath {
  path: string;
  mode: 'read' | 'write';
  evidence: string;
}
export interface BlockedAccessTarget {
  path: string;
  mode: 'read' | 'write';
}
/** 沙箱拦截后请求补充授权的结果；批准后的目录对本轮后续命令生效。 */
export interface BlockedAccessOutcome {
  status: 'approved' | 'denied' | 'cancelled' | 'none' | 'too-many';
  approved: readonly BlockedAccessTarget[];
  denied: readonly BlockedAccessTarget[];
}
export interface CommandScope {
  sessionId: string;
  runId: string;
  executionId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
  projectRoots?: readonly string[];
  permissionMode: 'request' | 'auto' | 'full';
  signal: AbortSignal;
  shellSnapshot?: ShellSnapshot;
  hasTemporaryGrants?: boolean;
  readPaths?: readonly string[];
  writePaths?: readonly string[];
  domains?: readonly string[];
  /** Host-only scope for the reserved skill resource tree. Never persisted or model-controlled. */
  skillResources?: {
    reservedRoot: string;
    readRoots: readonly string[];
    recheck(): Promise<void>;
  };
  /** 受限档位由授权方提供：命令被沙箱拦截后，为推断出的路径出批准卡。 */
  requestBlockedAccess?: (paths: readonly InferredCommandPath[]) => Promise<BlockedAccessOutcome>;
}
export class CommandError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
    this.name = 'CommandError';
  }
}

/** Linux 完全访问在 bubblewrap 不可用时退回进程组；清理只覆盖进程组，见 sandbox-linux-design.md §7.2。 */
export const PROCESS_GROUP_POLICY_VERSION = 'process-group:v1';
