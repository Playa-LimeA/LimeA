import { z } from 'zod';

export const CONTEXT_ARCHIVE_RESULT_MAX_BYTES = 16 * 1024;
const id = z.string().min(1).max(192);
const cursor = z.string().min(1).max(4096);
const pagination = {
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(20).default(10),
};

/** The owning session is derived from the actual run, never from model arguments. */
export const contextArchiveInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), ...pagination }).strict(),
  z
    .object({
      action: z.literal('search'),
      query: z.string().trim().min(1).max(256),
      ...pagination,
    })
    .strict(),
  z
    .object({
      action: z.literal('read'),
      target: z.enum(['page', 'source']),
      id,
      start: z.number().int().nonnegative().default(0),
      maxBytes: z.number().int().min(256).max(8192).default(4096),
      referencesCursor: cursor.optional(),
    })
    .strict(),
]);
export type ContextArchiveInput = z.infer<typeof contextArchiveInputSchema>;

export const contextArchiveResultSchema = z
  .object({
    type: z.literal('context-archive'),
    action: z.enum(['list', 'search', 'read']),
    summary: z.string().max(1000),
    content: z.string().optional(),
    data: z.json().optional(),
  })
  .strict();
export type ContextArchiveResult = z.infer<typeof contextArchiveResultSchema>;
export type ContextArchiveResultSummary = Omit<ContextArchiveResult, 'content' | 'data'>;

export class ContextArchiveError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = 'ContextArchiveError';
    this.code = code;
  }
}

export function parseContextArchiveResult(value: unknown): ContextArchiveResult {
  const result = contextArchiveResultSchema.parse(value);
  if (
    new TextEncoder().encode(JSON.stringify(result)).byteLength > CONTEXT_ARCHIVE_RESULT_MAX_BYTES
  )
    throw new ContextArchiveError(
      'context-archive-result-budget',
      '归档结果超过本次预算，请减小读取长度或列表条数后继续。',
    );
  return result;
}
