import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

export const READ_MAX_RESULT_BYTES = 256 * 1024;
export const READ_DEFAULT_LINES = 2_000;
export const READ_MAX_SCAN_BYTES = 16 * 1024 * 1024;
export const READ_TIMEOUT_MS = 10_000;
export const TOOL_MAX_INPUT_BYTES = 16 * 1024;
export const READ_ERROR_CODES = [
  'read-approval-denied',
  'read-path-denied',
  'workspace-changed',
  'read-file-missing',
  'read-permission-denied',
  'read-not-regular-file',
  'read-binary-file',
  'read-unsupported-encoding',
  'read-file-changed',
  'read-line-too-large',
  'read-scan-limit',
  'read-timeout',
  'read-cancelled',
  'read-invalid-input',
  'read-io-failed',
  'tool-result-unknown',
] as const;

/** 一份参数结构同时供 SDK 转换与执行前校验；路径授权归读取接口。 */
export function readInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions =
    language === 'zh-CN'
      ? {
          filePath: '相对工作区的文件路径，或受本次运行权限控制的绝对路径',
          offset: '起始行号，从 1 开始计数',
          limit: '最多返回的行数，上限为 2000',
        }
      : {
          filePath:
            'File path relative to the workspace, or an absolute path subject to run permissions',
          offset: 'Starting line, numbered from 1',
          limit: 'Maximum lines to return, up to 2000',
        };
  return z
    .object({
      file_path: z
        .string()
        .min(1)
        .max(4_096)
        .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
        .describe(descriptions.filePath),
      offset: z
        .number()
        .int()
        .min(1)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .describe(descriptions.offset),
      limit: z
        .number()
        .int()
        .min(1)
        .max(READ_DEFAULT_LINES)
        .optional()
        .describe(descriptions.limit),
    })
    .strict();
}
export const readInputSchema = readInputSchemaForLanguage('en-US');
export type ReadInput = z.infer<typeof readInputSchema>;
export const readResultSchema = z
  .object({
    type: z.literal('text'),
    filePath: z.string().min(1).max(4_096),
    content: z.string(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().nonnegative(),
    nextOffset: z.number().int().positive().nullable(),
    truncated: z.boolean(),
    truncationReason: z.enum(['lines', 'bytes']).nullable(),
    isPartialView: z.boolean(),
    sizeBytes: z.number().int().nonnegative(),
    mtimeMs: z.number().nonnegative(),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
  .refine((value) => new TextEncoder().encode(value.content).byteLength <= READ_MAX_RESULT_BYTES);
export type ReadResult = z.infer<typeof readResultSchema>;
export type ReadResultSummary = Omit<ReadResult, 'content' | 'mtimeMs' | 'revision'>;
/**
 * 附加在最新 Read 快照上的服务端、不持久化评估：
 * - `modelViewVisible`：最新一页本身未被模型视图截断或预算降级；
 * - `modelViewComplete`：模型确实通过该页或到此为止的连续 Read(offset) 链看到了完整文件。
 */
export type LatestReadSnapshot = ReadResult & {
  modelViewVisible?: boolean;
  modelViewComplete?: boolean;
};
export type ToolStatus =
  'input-streaming' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export type { ChatToolView } from './tool.ts';
