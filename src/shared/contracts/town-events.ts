import { z } from 'zod';

export const TOWN_EVENT_DAILY_POLISH_LIMIT_OPTIONS = [0, 1, 3, 5] as const;
export const DEFAULT_TOWN_EVENT_DAILY_POLISH_LIMIT = 3;
export const MAX_TOWN_EVENT_DAILY_POLISH_LIMIT = 5;
export const MAX_TOWN_EVENT_POLISH_TEXT_LENGTH = 200;
export const MAX_TOWN_EVENT_RECENT_COUNT = 2;
export const MAX_TOWN_EVENT_RECENT_LENGTH = 120;

export const townEventSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  dailyPolishLimit: z.int().min(0).max(MAX_TOWN_EVENT_DAILY_POLISH_LIMIT),
  revision: z.int().nonnegative(),
});
export type TownEventSettingsState = z.infer<typeof townEventSettingsSchema>;

export const updateTownEventSettingsSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    dailyPolishLimit: z.int().min(0).max(MAX_TOWN_EVENT_DAILY_POLISH_LIMIT).optional(),
  })
  .refine((value) => value.enabled !== undefined || value.dailyPolishLimit !== undefined, {
    message: 'at least one setting field is required',
  });
export type UpdateTownEventSettingsInput = z.infer<typeof updateTownEventSettingsSchema>;

export const townEventTypeSchema = z.enum([
  'encounter',
  'meal',
  'chitchat',
  'reconcile',
  'festival',
]);
export const townEventAffinityHintSchema = z.enum(['stranger', 'acquaintance', 'friend']);

export const townEventPolishInputSchema = z.strictObject({
  eventKey: z.string().trim().min(1).max(256),
  eventType: townEventTypeSchema,
  scene: z.string().trim().min(1).max(64),
  participants: z
    .array(
      z.strictObject({
        characterId: z.string().trim().min(1).max(128),
        residentGeneration: z.int().positive(),
      }),
    )
    .min(1)
    .max(6),
  templateText: z.string().trim().min(1).max(500),
  recentPublicSummaries: z.array(z.string().trim().min(1).max(200)).max(3),
  affinityHint: townEventAffinityHintSchema.optional(),
});
export type ValidatedTownEventPolishInput = z.infer<typeof townEventPolishInputSchema>;
