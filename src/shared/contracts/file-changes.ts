import { z } from 'zod';

/** 单个文件的撤销可用性；unknown 表示无法判断是否已写入。 */
export const FILE_CHANGE_AVAILABILITIES = ['available', 'not_undoable', 'unknown'] as const;
export type FileChangeAvailability = (typeof FILE_CHANGE_AVAILABILITIES)[number];

/** diff 与行数是否可算：两端内容都在才 ready。 */
export const FILE_CHANGE_DIFF_AVAILABILITIES = ['ready', 'unavailable'] as const;
export type FileChangeDiffAvailability = (typeof FILE_CHANGE_DIFF_AVAILABILITIES)[number];

/** 整轮卡片的撤销可用性；reverted 表示该轮已撤销成功。 */
export const FILE_CHANGE_CARD_STATUSES = [
  'available',
  'not_undoable',
  'reverted',
  'unknown',
] as const;
export type FileChangeCardStatus = (typeof FILE_CHANGE_CARD_STATUSES)[number];

export const FILE_CHANGE_REASONS = [
  'state-unknown',
  'before-missing',
  'after-missing',
  'diff-failed',
  /** 无法安全回滚：改动前内容或撤销前磁盘内容超过上限，或相关 blob 已被预算驱逐。 */
  'rollback-unavailable',
  'rewind-pending',
] as const;
export type FileChangeReason = (typeof FILE_CHANGE_REASONS)[number];

export const fileChangeCardFileSchema = z.object({
  sourceTasks: z.array(z.string()).optional(),
  /** 展示用路径：工作区内为相对路径，区外为绝对路径。 */
  path: z.string().min(1).max(4096),
  existedBefore: z.boolean(),
  availability: z.enum(FILE_CHANGE_AVAILABILITIES),
  diffAvailability: z.enum(FILE_CHANGE_DIFF_AVAILABILITIES),
  /** 只有 diffAvailability 为 ready 时才有值；合计行只累加这些文件。 */
  netAdded: z.number().int().nonnegative().nullable(),
  netDeleted: z.number().int().nonnegative().nullable(),
  /** 说明文案用；非空不代表不可撤销。判断能否撤销请用 availability。 */
  reason: z.enum(FILE_CHANGE_REASONS).nullable(),
});
export type FileChangeCardFile = z.infer<typeof fileChangeCardFileSchema>;

export const fileChangeCardSchema = z.object({
  sessionId: z.string().min(1),
  runId: z.string().min(1),
  status: z.enum(FILE_CHANGE_CARD_STATUSES),
  rewindId: z.string().nullable(),
  files: z.array(fileChangeCardFileSchema),
  /** 本轮全部列出的文件数，包含被 offset/limit 截断的部分。 */
  total: z.number().int().nonnegative(),
  netAdded: z.number().int().nonnegative(),
  netDeleted: z.number().int().nonnegative(),
  /** 无法计算行数的文件数；大于 0 时合计行需要标注。 */
  diffMissing: z.number().int().nonnegative(),
});
export type FileChangeCard = z.infer<typeof fileChangeCardSchema>;

export const fileChangeCardRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(192),
    runId: z.string().min(1).max(192),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(500).default(500),
  })
  .strict();
export type FileChangeCardRequest = z.input<typeof fileChangeCardRequestSchema>;

export const latestFileChangesRequestSchema = z
  .object({ sessionId: z.string().min(1).max(192) })
  .strict();
export type LatestFileChangesRequest = z.input<typeof latestFileChangesRequestSchema>;

export const FILE_CHANGE_REWIND_ACTIONS = ['restore', 'delete'] as const;
export type FileChangeRewindAction = (typeof FILE_CHANGE_REWIND_ACTIONS)[number];

/** 整轮撤销被拒绝的原因；后三个来自已有撤销记录。 */
export const FILE_CHANGE_PREVIEW_BLOCK_REASONS = [
  'startup_pending',
  'run_missing',
  'run_not_finished',
  'run_in_progress',
  'run_not_latest',
  'no_changes',
  'too_many_files',
  'state_unknown',
  'rewind_pending',
  'rewind_applied',
  'rewind_unknown',
] as const;
export type FileChangePreviewBlockReason = (typeof FILE_CHANGE_PREVIEW_BLOCK_REASONS)[number];

/** 单个文件在撤销前核对失败的原因。 */
export const FILE_CHANGE_UNSAFE_REASONS = [
  'state_unknown',
  /** 无法安全回滚：改动前内容缺失，或撤销前磁盘内容超过上限/已被预算驱逐。 */
  'rollback_unavailable',
  'chain_broken',
  'path_unresolved',
  'file_missing',
  'external_modified',
] as const;
export type FileChangeUnsafeReason = (typeof FILE_CHANGE_UNSAFE_REASONS)[number];

export const fileChangePreviewFileSchema = z
  .object({
    path: z.string().min(1).max(4096),
    action: z.enum(FILE_CHANGE_REWIND_ACTIONS),
    existedBefore: z.boolean(),
    safe: z.boolean(),
    reason: z.enum(FILE_CHANGE_UNSAFE_REASONS).nullable(),
  })
  .strict();
export type FileChangePreviewFile = z.infer<typeof fileChangePreviewFileSchema>;

export const fileChangePreviewSchema = z
  .object({
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    canApply: z.boolean(),
    status: z.enum(FILE_CHANGE_CARD_STATUSES),
    /** 整轮级别的拒绝原因；单个文件的问题看 files[].reason。 */
    reason: z.enum(FILE_CHANGE_PREVIEW_BLOCK_REASONS).nullable(),
    files: z.array(fileChangePreviewFileSchema).max(2000),
  })
  .strict();
export type FileChangePreview = z.infer<typeof fileChangePreviewSchema>;

export const FILE_CHANGE_REWIND_STATUSES = ['pending', 'applied', 'failed', 'unknown'] as const;
export type FileChangeRewindStatus = (typeof FILE_CHANGE_REWIND_STATUSES)[number];

export const FILE_CHANGE_REWIND_ITEM_RESULTS = [
  'pending',
  'restored',
  'deleted',
  'skipped',
  'failed',
  'unknown',
] as const;
export type FileChangeRewindItemResult = (typeof FILE_CHANGE_REWIND_ITEM_RESULTS)[number];

export const fileChangeRewindItemSchema = z
  .object({
    path: z.string().min(1).max(4096),
    action: z.enum(FILE_CHANGE_REWIND_ACTIONS),
    result: z.enum(FILE_CHANGE_REWIND_ITEM_RESULTS),
  })
  .strict();
export type FileChangeRewindItem = z.infer<typeof fileChangeRewindItemSchema>;

export const fileChangeRewindSchema = z
  .object({
    rewindId: z.string().min(1).max(64),
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    status: z.enum(FILE_CHANGE_REWIND_STATUSES),
    /** 失败原因码；成功与进行中为 null。 */
    reason: z.string().max(512).nullable(),
    files: z.array(fileChangeRewindItemSchema),
  })
  .strict();
export type FileChangeRewind = z.infer<typeof fileChangeRewindSchema>;

export const fileChangePreviewRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(192),
    runId: z.string().min(1).max(192),
  })
  .strict();
export type FileChangePreviewRequest = z.input<typeof fileChangePreviewRequestSchema>;

export const fileChangeRewindRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(192),
    runId: z.string().min(1).max(192),
    /** 同一次尝试的重试复用同一个 id；失败后的业务重试必须换新 id。 */
    rewindId: z.string().min(1).max(64),
  })
  .strict();
export type FileChangeRewindRequest = z.input<typeof fileChangeRewindRequestSchema>;
