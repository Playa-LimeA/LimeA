import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

export const SEARCH_TIMEOUT_MS = 30_000;
export const SEARCH_MAX_RESULT_BYTES = 20 * 1024;
export const GLOB_MAX_VISITED_ENTRIES = 50_000;
export const GLOB_MAX_RESULTS = 100;
export const GREP_DEFAULT_LIMIT = 100;
export const GREP_MAX_LIMIT = 250;
export const GREP_MAX_OFFSET = 10_000;
export const SEARCH_VCS_DIRECTORIES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'] as const;

const text = z.string().refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value));
const pathSchema = text.min(1).max(4_096);
export const searchGlobPatternSchema = text
  .min(1)
  .max(2_048)
  .refine((value) => {
    const pattern = value.replaceAll('\\', '/');
    return (
      !pattern.startsWith('/') && !/^[a-z]:/i.test(pattern) && !pattern.split('/').includes('..')
    );
  });
export function globInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions =
    language === 'zh-CN'
      ? {
          pattern: '相对于 path 的文件 Glob 模式，包含隐藏文件和 Git 忽略文件，例如 **/*.ts',
          path: '工作区内的目录，或已明确批准的绝对路径；省略时搜索整个工作区',
        }
      : {
          pattern:
            'File glob relative to path, including hidden and gitignored files, e.g. **/*.ts',
          path: 'Directory relative to the workspace, or an explicitly approved absolute directory; omit for the workspace',
        };
  return z
    .object({
      pattern: searchGlobPatternSchema.describe(descriptions.pattern),
      path: pathSchema.optional().describe(descriptions.path),
    })
    .strict();
}
export const globInputSchema = globInputSchemaForLanguage('en-US');
export type GlobInput = z.infer<typeof globInputSchema>;

export function grepInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions =
    language === 'zh-CN'
      ? {
          pattern: 'ripgrep 默认正则表达式；字面量花括号需转义；不是 POSIX grep 或 PCRE2',
          path: '文件或目录；省略时搜索整个工作区',
          glob: '按文件路径筛选，例如 **/*.{ts,tsx}',
          outputMode: '默认返回匹配文件路径',
          headLimit: '最多返回的条目数，默认 100，最高 250',
          offset: '跳过的输出条目数，从 0 开始计数',
          caseInsensitive: '忽略大小写进行搜索',
          context: '仅 content 模式有效；返回匹配行前后的行数',
        }
      : {
          pattern:
            'Ripgrep default regular expression; escape literal braces; not POSIX grep or PCRE2',
          path: 'File or directory; omit to search the workspace',
          glob: 'Filter file paths, e.g. **/*.{ts,tsx}',
          outputMode: 'Defaults to paths of matching files',
          headLimit: 'Maximum returned entries, default 100, at most 250',
          offset: 'Skip this many output entries, numbered from zero',
          caseInsensitive: 'Case-insensitive search',
          context: 'Lines before and after a match, content mode only',
        };
  return z
    .object({
      pattern: text.min(1).max(2_048).describe(descriptions.pattern),
      path: pathSchema.optional().describe(descriptions.path),
      glob: searchGlobPatternSchema.optional().describe(descriptions.glob),
      output_mode: z
        .enum(['files_with_matches', 'content', 'count'])
        .optional()
        .describe(descriptions.outputMode),
      head_limit: z
        .number()
        .int()
        .min(1)
        .max(GREP_MAX_LIMIT)
        .optional()
        .describe(descriptions.headLimit),
      offset: z.number().int().min(0).max(GREP_MAX_OFFSET).optional().describe(descriptions.offset),
      '-i': z.boolean().optional().describe(descriptions.caseInsensitive),
      context: z.number().int().min(0).max(3).optional().describe(descriptions.context),
    })
    .strict();
}
export const grepInputSchema = grepInputSchemaForLanguage('en-US');
export type GrepInput = z.infer<typeof grepInputSchema>;

const resultBase = {
  rootPath: pathSchema,
  scanComplete: z.boolean(),
  truncated: z.boolean(),
  truncationReason: z.enum(['entry-limit', 'time-limit', 'result-limit', 'byte-limit']).nullable(),
};
const bounded = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength <= SEARCH_MAX_RESULT_BYTES;
const consistent = (value: {
  scanComplete: boolean;
  truncated: boolean;
  // 宽松空值检查下 refine 的上下文类型会把可空枚举标成可选；参数放宽为可选，两种配置下均兼容。
  truncationReason?: string | null;
}) =>
  value.truncated === (value.truncationReason !== null) && (value.scanComplete || value.truncated);
export const globResultSchema = z
  .object({
    type: z.literal('glob'),
    ...resultBase,
    files: z.array(pathSchema).max(GLOB_MAX_RESULTS),
    visitedEntries: z.number().int().min(0).max(GLOB_MAX_VISITED_ENTRIES),
    matchedFiles: z.number().int().min(0),
  })
  .strict()
  .refine(consistent)
  .refine((value) => value.matchedFiles >= value.files.length)
  .refine(bounded);
export type GlobResult = z.infer<typeof globResultSchema>;
export const grepResultSchema = z
  .object({
    type: z.literal('grep'),
    ...resultBase,
    mode: z.enum(['files_with_matches', 'content', 'count']),
    files: z.array(pathSchema).max(GREP_MAX_LIMIT),
    entries: z
      .array(
        z
          .object({
            path: pathSchema,
            lineNumber: z.number().int().positive().optional(),
            text: text.optional(),
            count: z.number().int().nonnegative().optional(),
            isContext: z.boolean().optional(),
          })
          .strict(),
      )
      .max(GREP_MAX_LIMIT),
    observedMatches: z.number().int().nonnegative(),
    appliedLimit: z.number().int().min(1).max(GREP_MAX_LIMIT),
    appliedOffset: z.number().int().min(0).max(GREP_MAX_OFFSET),
  })
  .strict()
  .refine(consistent)
  .refine(
    (value) =>
      value.files.length + value.entries.length <= value.appliedLimit &&
      (value.mode === 'files_with_matches'
        ? value.entries.length === 0
        : value.files.length === 0 &&
          value.entries.every((row) =>
            value.mode === 'count'
              ? row.count !== undefined &&
                row.lineNumber === undefined &&
                row.text === undefined &&
                row.isContext === undefined
              : row.lineNumber !== undefined &&
                row.text !== undefined &&
                row.isContext !== undefined &&
                row.count === undefined,
          )),
  )
  .refine(bounded);
export type GrepResult = z.infer<typeof grepResultSchema>;
export type SearchResult = GlobResult | GrepResult;
export type SearchResultSummary = Omit<GlobResult, 'files'> | Omit<GrepResult, 'files' | 'entries'>;
export const SEARCH_ERROR_CODES = [
  'glob-invalid-input',
  'grep-invalid-input',
  'glob-io-failed',
  'grep-io-failed',
  'search-invalid-pattern',
  'search-path-denied',
  'search-path-missing',
  'search-not-directory',
  'search-invalid-target',
  'search-path-changed',
  'search-permission-denied',
  'search-timeout',
  'search-cancelled',
  'search-approval-denied',
  'search-engine-unavailable',
  'search-unsupported-encoding',
  'search-io-failed',
] as const;
