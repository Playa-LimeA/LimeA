import { z } from 'zod';

const id = z.string().min(1).max(128);
export const RUN_STEP_CHECKPOINT_POLICY_VERSION = 1;
/** Display metadata only: never included in the model's conversation history. */
export const contextCompactionProgressSchema = z
  .object({
    runId: id,
    sessionId: id,
    operationId: id,
    revision: z.number().int().positive(),
    status: z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']),
    phase: z.enum(['preparing', 'freezing', 'material', 'index', 'publishing']),
    completedBatches: z.number().int().nonnegative(),
    reusedBatches: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    jobId: id.optional(),
  })
  .strict()
  .refine((value) => value.reusedBatches <= value.completedBatches);

export type ContextCompactionProgress = z.infer<typeof contextCompactionProgressSchema>;
