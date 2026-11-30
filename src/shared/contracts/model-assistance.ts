import { z } from 'zod';

export const modelAssistanceSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  selection: z
    .strictObject({
      profileId: z.string().trim().min(1).max(128),
      offeringId: z.string().trim().min(1).max(256),
    })
    .nullable(),
  autoTitle: z.boolean(),
  nextMessageSuggestions: z.boolean(),
});

export type ModelAssistanceSettings = z.infer<typeof modelAssistanceSettingsSchema>;

export const modelAssistanceSettingsPatchSchema = modelAssistanceSettingsSchema
  .partial()
  .refine(
    ({ enabled, selection, autoTitle, nextMessageSuggestions }) =>
      enabled !== undefined ||
      selection !== undefined ||
      autoTitle !== undefined ||
      nextMessageSuggestions !== undefined,
  );

export type ModelAssistanceSettingsPatch = z.infer<typeof modelAssistanceSettingsPatchSchema>;

export const DEFAULT_MODEL_ASSISTANCE_SETTINGS: ModelAssistanceSettings = {
  enabled: false,
  selection: null,
  autoTitle: false,
  nextMessageSuggestions: false,
};
