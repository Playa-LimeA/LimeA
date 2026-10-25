import { z } from 'zod';

/** 差异文本的展示预算；快照本身仍遵循文件改动记录的存储预算。 */
export const FILE_CHANGE_DIFF_MAX_LINES = 2000;
export const FILE_CHANGE_DIFF_MAX_BYTES = 256 * 1024;

export const fileChangeDiffRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(192),
    runId: z.string().min(1).max(192),
    /** 必须匹配该轮卡片的展示路径，不将任意路径解释为磁盘读取请求。 */
    path: z.string().min(1).max(4096),
    /** 仅忽略行内和首尾的空格、制表符，仍比较换行边界。 */
    ignoreWhitespace: z.boolean().default(false),
  })
  .strict();
export type FileChangeDiffRequest = z.input<typeof fileChangeDiffRequestSchema>;

export const FILE_CHANGE_DIFF_REASONS = [
  'run-missing',
  'file-missing',
  'state-unknown',
  'before-missing',
  'after-missing',
  'diff-failed',
] as const;

export const fileChangeDiffHunkSchema = z
  .object({
    oldStart: z.number().int().nonnegative(),
    oldLines: z.number().int().nonnegative(),
    newStart: z.number().int().nonnegative(),
    newLines: z.number().int().nonnegative(),
    /** 保留统一差异格式的空格、加号、减号和无末尾换行标记。 */
    lines: z.array(z.string()).max(FILE_CHANGE_DIFF_MAX_LINES),
  })
  .strict();
export type FileChangeDiffHunk = z.infer<typeof fileChangeDiffHunkSchema>;

export const fileChangeDiffSchema = z
  .object({
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    path: z.string().min(1).max(4096),
    status: z.enum(['ready', 'unavailable']),
    reason: z.enum(FILE_CHANGE_DIFF_REASONS).nullable(),
    hunks: z.array(fileChangeDiffHunkSchema).max(FILE_CHANGE_DIFF_MAX_LINES),
    /** 包含被展示预算截断的部分，始终是当前比较设置下整份快照的净行数。 */
    netAdded: z.number().int().nonnegative().nullable(),
    netDeleted: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
  })
  .strict();
export type FileChangeDiff = z.infer<typeof fileChangeDiffSchema>;
