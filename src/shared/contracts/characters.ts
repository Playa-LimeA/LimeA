import { z } from 'zod';
import { AVATAR_IMAGE_MAX_BYTES, type ChooseAvatarResult } from './avatars.ts';

export const CHARACTER_PROMPT_MAX_CHARS = 65_536;
export const CHARACTER_PROMPT_MAX_FILE_BYTES = 256 * 1024;

export interface CharacterPromptSections {
  soul?: string;
  voiceExamples?: string;
}

const prompt = z.string().max(CHARACTER_PROMPT_MAX_CHARS);
export const characterAvatarSchema = z.discriminatedUnion('kind', [
  // Decode historical avatar references; the renderer uses its neutral fallback for them.
  z.object({ kind: z.literal('builtin'), id: z.literal('limia') }).strict(),
  z
    .object({
      kind: z.literal('image'),
      dataUrl: z
        .string()
        .max('data:image/png;base64,'.length + Math.ceil(AVATAR_IMAGE_MAX_BYTES / 3) * 4)
        .regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/),
    })
    .strict(),
]);
export type CharacterAvatar = z.infer<typeof characterAvatarSchema>;
const fields = {
  mode: z.enum(['none', 'custom']),
  soul: prompt,
  voiceExamples: prompt,
};

export const characterStateSchema = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    ...fields,
    avatar: characterAvatarSchema.nullable().default(null),
  })
  .strict();
export const saveCharacterSettingsSchema = z
  .object({
    expectedRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    ...fields,
    avatar: characterAvatarSchema.nullable().optional(),
  })
  .strict();
export type CharacterState = z.infer<typeof characterStateSchema>;
export type SaveCharacterSettingsInput = z.infer<typeof saveCharacterSettingsSchema>;
export interface CharacterSettingsView {
  state: CharacterState;
  /** Legacy response field; the application no longer bundles persona prompts. */
  builtin: Required<CharacterPromptSections>;
}
export interface CharacterApi {
  getCharacterSettings(): Promise<CharacterSettingsView>;
  saveCharacterSettings(input: SaveCharacterSettingsInput): Promise<CharacterSettingsView>;
  chooseCharacterAvatar(): Promise<ChooseAvatarResult>;
}
