import { z } from 'zod';

export const MODEL_TIMEOUT_OPTIONS = [
  60_000, 180_000, 300_000, 600_000, 1_200_000, 1_800_000,
] as const;
export const MODEL_RETRY_LIMIT = 5;
export const DEFAULT_COMPACTION_MODE = 'standard';
export const DEFAULT_COMPACTION_KEEP_TURNS = 3;
export const MAX_COMPACTION_KEEP_TURNS = 10;

export const modelPreferencesSchema = z
  .object({
    timeoutMs: z
      .number()
      .int()
      .refine((value) => MODEL_TIMEOUT_OPTIONS.some((option) => option === value)),
    retryCount: z.number().int().min(0).max(MODEL_RETRY_LIMIT),
    contextCompactionMode: z.enum(['standard', 'index']).optional(),
    contextCompactionKeepTurns: z.number().int().min(1).max(MAX_COMPACTION_KEEP_TURNS).optional(),
    contextCompactThresholdPercent: z.number().int().min(10).max(100).optional(),
    /** null / 旧配置缺省：不额外限制，仍受模型与上下文容量约束。 */
    maxOutputTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  })
  .strict();
export type ModelPreferences = z.infer<typeof modelPreferencesSchema>;
export const DEFAULT_MODEL_PREFERENCES: ModelPreferences = {
  timeoutMs: 300_000,
  retryCount: 2,
  contextCompactionMode: DEFAULT_COMPACTION_MODE,
  contextCompactionKeepTurns: DEFAULT_COMPACTION_KEEP_TURNS,
  contextCompactThresholdPercent: 80,
  maxOutputTokens: null,
};
