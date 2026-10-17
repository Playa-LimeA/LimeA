import { z } from 'zod';

export const FILE_MUTATION_MAX_BYTES = 256 * 1024;

const pathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
  .describe('Workspace-relative path or absolute path allowed by this run');
const textSchema = z
  .string()
  .refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
  .refine((value) => new TextEncoder().encode(value).byteLength <= FILE_MUTATION_MAX_BYTES)
  .describe('UTF-8 text, up to 256 KiB');

export const writeInputSchema = z.object({ file_path: pathSchema, content: textSchema }).strict();
export type WriteInput = z.infer<typeof writeInputSchema>;

export const editInputSchema = z
  .object({
    file_path: pathSchema,
    old_string: textSchema
      .refine((value) => value.length > 0)
      .describe('Exact, case-sensitive text from a previous Read result'),
    new_string: textSchema.describe('Replacement text'),
    replace_all: z
      .boolean()
      .optional()
      .describe('Set true only when every occurrence of old_string should be replaced'),
  })
  .strict();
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
  'file-write-cancelled',
  'file-write-io-failed',
] as const;

export const TOOL_INPUT_MAX_BYTES: Record<string, number> = {
  Read: 16 * 1024,
  shell: 16 * 1024,
  job: 16 * 1024,
  Edit: 2 * 1024 * 1024,
  Write: 2 * 1024 * 1024,
};

export function toolInputMaxBytes(name: string): number {
  return Object.hasOwn(TOOL_INPUT_MAX_BYTES, name) ? TOOL_INPUT_MAX_BYTES[name]! : 16 * 1024;
}
