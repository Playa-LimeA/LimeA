import { z } from 'zod';

export const MODEL_TIMEOUT_OPTIONS = [
  60_000, 180_000, 300_000, 600_000, 1_200_000, 1_800_000,
] as const;
export const MODEL_RETRY_LIMIT = 5;

export const modelPreferencesSchema = z
  .object({
    timeoutMs: z
      .number()
      .int()
      .refine((value) => MODEL_TIMEOUT_OPTIONS.some((option) => option === value)),
    retryCount: z.number().int().min(0).max(MODEL_RETRY_LIMIT),
  })
  .strict();
export type ModelPreferences = z.infer<typeof modelPreferencesSchema>;
export const DEFAULT_MODEL_PREFERENCES: ModelPreferences = { timeoutMs: 300_000, retryCount: 2 };
