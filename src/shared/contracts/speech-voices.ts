import { z } from 'zod';

export const SPEECH_MAX_VOICES = 5_000;
/** 角色卡以后保存此引用；不绑定显示名、列表序号或凭据密文。 */
export const speechVoiceReferenceSchema = z.object({
  providerId: z.string().min(1).max(128),
  voiceId: z.string().trim().min(1).max(256),
  configurationId: z.string().min(1).max(192).optional(),
});
export type SpeechVoiceReference = z.infer<typeof speechVoiceReferenceSchema>;
export const speechVoiceSchema = speechVoiceReferenceSchema.extend({
  name: z.string().min(1).max(512),
  kind: z.enum(['system', 'cloned', 'generated', 'other']),
  description: z.array(z.string().max(2048)).max(32),
  createdTime: z.string().max(128).nullable(),
});
export type SpeechVoice = z.infer<typeof speechVoiceSchema>;
export interface SpeechVoiceCatalog {
  providerId: string;
  refreshedAt: number | null;
  voices: SpeechVoice[];
}
export const replaceSpeechVoicesSchema = z
  .object({
    providerId: z.string().min(1).max(128),
    credentialScope: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z.number().int().nonnegative(),
    refreshedAt: z.number().int().nonnegative(),
    voices: z.array(speechVoiceSchema).max(SPEECH_MAX_VOICES),
  })
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    for (const voice of value.voices) {
      if (voice.providerId !== value.providerId || ids.has(voice.voiceId))
        ctx.addIssue({ code: 'custom', message: 'Invalid or duplicate voice identity' });
      ids.add(voice.voiceId);
    }
  });
