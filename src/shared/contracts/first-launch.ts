import { z } from 'zod';
import { accentColorIdSchema, processAnimationSchema, processDensitySchema } from './appearance.ts';
import type { ChooseAvatarResult } from './avatars.ts';
import { characterMarketSourceSchema } from './character-market.ts';
import { interfaceLanguageSchema, type InterfaceLanguage } from './interface-language.ts';
import { memorySelectionSchema } from './memory.ts';
import { firstLaunchProfileSchema } from './user-profile.ts';
import { permissionModeSchema } from './workspaces.ts';

export type FirstLaunchState =
  | { status: 'existing' | 'pending' | 'skipped' }
  | { status: 'completed'; interfaceLanguage?: InterfaceLanguage | undefined };

export type FirstLaunchSaveResult =
  { ok: true; value: FirstLaunchState } | { ok: false; code: string };

export type ChooseFirstLaunchAvatarResult =
  | Exclude<ChooseAvatarResult, { status: 'selected' }>
  | { status: 'selected'; avatarUrl: string; avatarToken: string };

export const completeFirstLaunchSchema = z.strictObject({
  interfaceLanguage: interfaceLanguageSchema.optional(),
  profile: firstLaunchProfileSchema.optional(),
  appearance: z
    .strictObject({
      accentColorId: accentColorIdSchema.exclude(['custom']).optional(),
      processDensity: processDensitySchema.optional(),
      processAnimation: processAnimationSchema.optional(),
    })
    .optional(),
  permissionMode: permissionModeSchema.optional(),
  marketSource: characterMarketSourceSchema.optional(),
  avatar: z
    .discriminatedUnion('action', [
      z.strictObject({ action: z.literal('use'), token: z.uuid() }),
      z.strictObject({ action: z.literal('clear') }),
    ])
    .optional(),
  memory: z
    .discriminatedUnion('enabled', [
      z.strictObject({ enabled: z.literal(false) }),
      z.strictObject({ enabled: z.literal(true), modelSelection: memorySelectionSchema }),
    ])
    .optional(),
});

export type CompleteFirstLaunchInput = z.infer<typeof completeFirstLaunchSchema>;
