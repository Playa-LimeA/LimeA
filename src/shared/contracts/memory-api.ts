import { z } from 'zod';
import { memoryKindSchema, memoryMutationSchema, memorySettingsInputSchema } from './memory.ts';
const id = z.string().min(1).max(128),
  version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const jobAction = z
  .object({
    requestKey: id,
    jobId: id,
    expectedState: z.enum([
      'queued',
      'requesting',
      'result_ready',
      'published',
      'noop',
      'failed',
      'unknown',
      'stale',
      'blocked_connection',
    ]),
  })
  .strict();
export const memoryUiRequestSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('overview'),
      input: z.object({ cursor: version.optional() }).strict().optional(),
    })
    .strict(),
  z.object({ op: z.literal('settings'), input: memorySettingsInputSchema }).strict(),
  z
    .object({
      op: z.literal('ensure'),
      input: z.object({ kind: memoryKindSchema, scopeKey: id }).strict(),
    })
    .strict(),
  z.object({ op: z.literal('mutate'), input: memoryMutationSchema }).strict(),
  z
    .object({
      op: z.literal('retry'),
      input: jobAction.extend({ acknowledgeUnknown: z.boolean() }),
    })
    .strict(),
  z.object({ op: z.literal('dismiss'), input: jobAction }).strict(),
  z
    .object({
      op: z.literal('provenance'),
      input: z
        .object({ bucketId: id, entryId: id, revision: version, cursor: version.optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      op: z.literal('export'),
      input: z
        .object({
          dataRevision: version,
          cursor: z
            .object({ table: z.number().int().min(0).max(8), after: version })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      op: z.literal('purge'),
      input: z.object({ requestKey: id, expectedRevision: version }).strict(),
    })
    .strict(),
]);
export type MemoryUiRequest = z.infer<typeof memoryUiRequestSchema>;
