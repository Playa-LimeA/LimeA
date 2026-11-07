import { z } from 'zod';
import { ASK_INPUT_MAX_BYTES } from './ask.ts';
import { POP_QUIZ_INPUT_MAX_BYTES } from './pop-quiz.ts';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

export const FILE_MUTATION_MAX_BYTES = 256 * 1024;

const pathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value));
const textSchema = z
  .string()
  .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
  .refine((value) => new TextEncoder().encode(value).byteLength <= FILE_MUTATION_MAX_BYTES);

function fileMutationDescriptions(language: ToolPromptLanguage) {
  return language === 'zh-CN'
    ? {
        path: '工作区相对路径，或本次运行获准访问的绝对路径',
        content: 'UTF-8 文本，最多 256 KiB',
        oldString: '来自此前 Read 结果的精确文本，区分大小写',
        newString: '替换后的文本',
        replaceAll: '仅当要替换 old_string 的所有匹配项时设为 true',
      }
    : {
        path: 'Workspace-relative path or absolute path allowed by this run',
        content: 'UTF-8 text, up to 256 KiB',
        oldString: 'Exact, case-sensitive text from a previous Read result',
        newString: 'Replacement text',
        replaceAll: 'Set true only when every occurrence of old_string should be replaced',
      };
}

export function writeInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions = fileMutationDescriptions(language);
  return z
    .object({
      file_path: pathSchema.describe(descriptions.path),
      content: textSchema.describe(descriptions.content),
    })
    .strict();
}
export const writeInputSchema = writeInputSchemaForLanguage('en-US');
export type WriteInput = z.infer<typeof writeInputSchema>;

export function editInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions = fileMutationDescriptions(language);
  return z
    .object({
      file_path: pathSchema.describe(descriptions.path),
      old_string: textSchema.refine((value) => value.length > 0).describe(descriptions.oldString),
      new_string: textSchema.describe(descriptions.newString),
      replace_all: z.boolean().optional().describe(descriptions.replaceAll),
    })
    .strict();
}
export const editInputSchema = editInputSchemaForLanguage('en-US');
export type EditInput = z.infer<typeof editInputSchema>;

export const fileMutationResultSchema = z
  .object({
    type: z.literal('file-mutation'),
    action: z.enum(['created', 'overwritten', 'edited']),
    filePath: pathSchema,
    bytesWritten: z.number().int().nonnegative(),
    replacements: z.number().int().positive().optional(),
    lineChanges: z
      .object({ added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() })
      .strict()
      .optional(),
    diffPreview: z
      .object({
        lines: z
          .array(
            z
              .object({
                kind: z.enum(['added', 'removed', 'context', 'hunk', 'meta']),
                lineNumber: z.number().int().nonnegative().nullable(),
                text: z.string().max(512),
              })
              .strict(),
          )
          .max(120),
        truncated: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type FileMutationResult = z.infer<typeof fileMutationResultSchema>;

export const FILE_MUTATION_ERROR_CODES = [
  'edit-invalid-input',
  'write-invalid-input',
  'edit-io-failed',
  'write-io-failed',
  'file-write-approval-denied',
  'file-write-path-denied',
  'file-target-invalid',
  'file-target-symlink',
  'file-parent-missing',
  'file-write-timeout',
  'file-read-required',
  'file-read-partial',
  'file-read-stale',
  'file-read-legacy',
  'file-read-version-unavailable',
  'file-write-too-large',
  'file-unsupported-encoding',
  'file-no-change',
  'file-match-not-found',
  'file-match-ambiguous',
  'file-write-conflict',
  'file-write-path-changed',
  'file-change-record-failed',
  'file-change-duplicate-execution',
  'file-write-cancelled',
  'file-write-io-failed',
] as const;

export const TOOL_INPUT_MAX_BYTES: Record<string, number> = {
  KnowledgeWritePage: 48 * 1024,
  KnowledgeTask: 32 * 1024,
  // 24,000-byte Notion write body plus its JSON envelope.
  plugin_3540bc67aaf4a7ad_request_write: 32 * 1024,
  plugin_3540bc67aaf4a7ad_create_page: 32 * 1024,
  plugin_3540bc67aaf4a7ad_append_blocks: 32 * 1024,
  plugin_3540bc67aaf4a7ad_update_page: 32 * 1024,
  plugin_3540bc67aaf4a7ad_create_comment: 32 * 1024,
  // 子任务和背景各 16000 字符，需容纳 UTF-8 与 JSON 转义，而非默认 16 KiB。
  SpawnAgent: 256 * 1024,
  SendAgent: 128 * 1024,
  Ask: ASK_INPUT_MAX_BYTES,
  PopQuiz: POP_QUIZ_INPUT_MAX_BYTES,
  Read: 16 * 1024,
  shell: 16 * 1024,
  job: 16 * 1024,
  Edit: 2 * 1024 * 1024,
  Write: 2 * 1024 * 1024,
  // 契约极限 100 条 × 500 字；按 UTF-8 最坏情况 3 字节/字算约 150 KiB，
  // 再留 JSON 结构与转义的余量，给到 192 KiB（按 1 字节/字估会错误拦住中文输入）。
  Todo: 192 * 1024,
};

export function toolInputMaxBytes(name: string): number {
  return Object.hasOwn(TOOL_INPUT_MAX_BYTES, name) ? TOOL_INPUT_MAX_BYTES[name]! : 16 * 1024;
}
