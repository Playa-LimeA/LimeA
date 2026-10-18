import { z } from 'zod';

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
export const globInputSchema = z
  .object({
    pattern: searchGlobPatternSchema.describe(
      'File glob relative to path, including hidden and gitignored files, e.g. **/*.ts',
    ),
    path: pathSchema
      .optional()
      .describe(
        'Directory relative to the workspace, or an explicitly approved absolute directory; omit for the workspace',
      ),
  })
  .strict();
export type GlobInput = z.infer<typeof globInputSchema>;

export const grepInputSchema = z
  .object({
    pattern: text
      .min(1)
      .max(2_048)
      .describe(
        'Ripgrep default regular expression; escape literal braces; not POSIX grep or PCRE2',
      ),
    path: pathSchema.optional().describe('File or directory; omit to search the workspace'),
    glob: searchGlobPatternSchema.optional().describe('Filter file paths, e.g. **/*.{ts,tsx}'),
    output_mode: z
      .enum(['files_with_matches', 'content', 'count'])
      .optional()
      .describe('Defaults to paths of matching files'),
    head_limit: z
      .number()
      .int()
      .min(1)
      .max(GREP_MAX_LIMIT)
      .optional()
      .describe('Maximum returned entries, default 100, at most 250'),
    offset: z
      .number()
      .int()
      .min(0)
      .max(GREP_MAX_OFFSET)
      .optional()
      .describe('Skip this many output entries, numbered from zero'),
    '-i': z.boolean().optional().describe('Case-insensitive search'),
    context: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .describe('Lines before and after a match, content mode only'),
  })
  .strict();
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
  truncationReason: string | null;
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
