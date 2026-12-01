import { z } from 'zod';
import { localAsset } from './plugin-common.ts';
import type { JsonValue, PublicSpeechConfiguration } from '@limea/plugin-api';
import { MIMO_PROVIDER_ID } from './mimo-speech.ts';
export const channelId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9-]+)+$/)
  .max(128);
export const speechLabel = z.union([
  z.string().min(1).max(2048),
  z
    .object({
      default: z.string().min(1).max(2048),
      zh: z.string().max(2048).optional(),
      en: z.string().max(2048).optional(),
    })
    .strict(),
]);
export type SpeechLabel = z.infer<typeof speechLabel>;
export const speechOptions = z
  .record(z.string().min(1).max(128), z.json())
  .refine((v) => new TextEncoder().encode(JSON.stringify(v)).length <= 65536);
const fieldKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
export const speechField = z
  .object({
    key: fieldKey,
    type: z.enum(['text', 'textarea', 'secret', 'number', 'select', 'toggle', 'file']),
    label: speechLabel,
    description: speechLabel.optional(),
    group: speechLabel.optional(),
    default: z.union([z.string().max(8192), z.number().finite(), z.boolean()]).optional(),
    required: z.boolean().default(false),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().positive().optional(),
    maxLength: z.number().int().min(1).max(8192).default(8192),
    choices: z
      .array(z.object({ value: z.string().max(256), label: speechLabel }).strict())
      .max(256)
      .optional(),
    visibleWhen: z
      .object({ field: fieldKey, equals: z.union([z.string(), z.boolean(), z.number()]) })
      .strict()
      .optional(),
  })
  .strict();
const capability = z
  .object({
    streaming: z.boolean().default(false),
    listVoices: z.boolean().default(false),
    listModels: z.boolean().default(false),
    uploadReference: z.boolean().default(false),
    cloneVoice: z.boolean().default(false),
  })
  .strict();
export const speechAction = z
  .object({
    name: fieldKey,
    label: speechLabel,
    readOnly: z.boolean(),
    timeoutMs: z.number().int().min(1).max(60000),
    maxInputBytes: z.number().int().min(1).max(65536),
    maxOutputBytes: z.number().int().min(1).max(4194304),
  })
  .strict();
export const speechDescriptorSchema = z
  .object({
    id: channelId,
    name: speechLabel,
    serviceType: z.enum(['cloud', 'local']),
    serviceIdentity: z.string().min(1).max(2048),
    icon: localAsset.optional(),
    schemaVersion: z.number().int().min(1),
    voiceField: fieldKey.optional(),
    modelField: fieldKey.optional(),
    fields: z.array(speechField).max(64),
    capabilities: capability,
    scopeFields: z.array(fieldKey).max(16).default([]),
    panel: localAsset.refine((v) => v.endsWith('.mjs') || v.endsWith('.js')).optional(),
    actions: z.array(speechAction).max(32).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    const keys = v.fields.map((f) => f.key);
    if (
      v.fields.some((f) => f.type === 'secret' && f.default !== undefined) ||
      new Set(keys).size !== keys.length ||
      [v.voiceField, v.modelField].some(
        (key) =>
          key !== undefined &&
          !v.fields.some((f) => f.key === key && ['text', 'select'].includes(f.type)),
      ) ||
      v.actions.some((a) =>
        ['listVoices', 'listModels', 'uploadReference', 'cloneVoice'].includes(a.name),
      ) ||
      v.fields.filter((f) => f.type === 'secret').length > 16 ||
      new Set(v.actions.map((a) => a.name)).size !== v.actions.length ||
      v.scopeFields.some((key) => !v.fields.some((f) => f.key === key && f.type !== 'secret')) ||
      v.fields.some((f) => f.visibleWhen && !keys.includes(f.visibleWhen.field)) ||
      new TextEncoder().encode(JSON.stringify(v)).length > 131072
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid speech descriptor' });
  });
export type SpeechDescriptor = z.infer<typeof speechDescriptorSchema>;
export const storedSpeechConfigurationSchema = z
  .object({
    configurationId: z.string().min(1).max(192),
    providerId: channelId,
    revision: z.number().int().nonnegative(),
    schemaVersion: z.number().int().positive(),
    options: speechOptions,
    credentials: z
      .record(fieldKey, z.string().max(32768).nullable())
      .refine((v) => Object.keys(v).length <= 16),
  })
  .strict();
export type StoredSpeechConfiguration = z.infer<typeof storedSpeechConfigurationSchema>;
export const speechProfileSchema = z
  .object({
    profileId: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    providerId: channelId,
    revision: z.number().int().positive(),
    schemaVersion: z.number().int().positive(),
    options: speechOptions,
  })
  .strict();
export type SpeechProfile = z.infer<typeof speechProfileSchema>;
export const speechProfileCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('delete'),
      expectedRevision: z.number().int().nonnegative(),
      profileId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal('bind'),
      expectedRevision: z.number().int().nonnegative(),
      characterId: z.string().min(1).max(128),
      profileId: z.string().uuid().nullable(),
    })
    .strict(),
]);
export type SpeechProfileCommand = z.infer<typeof speechProfileCommandSchema>;
export const speechLibrarySchema = z
  .object({
    revision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    autoRead: z.boolean(),
    streaming: z.boolean(),
    selectedProviderId: channelId,
    configurations: z.record(channelId, storedSpeechConfigurationSchema),
    profiles: z.record(z.string().uuid(), speechProfileSchema).default({}),
    characterBindings: z.record(z.string().min(1).max(128), z.string().uuid()).default({}),
  })
  .strict();
export type SpeechLibrary = z.infer<typeof speechLibrarySchema>;
export const saveSpeechChannelSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    providerId: channelId,
    enabled: z.boolean(),
    autoRead: z.boolean(),
    streaming: z.boolean(),
    options: speechOptions,
    profile: z
      .object({ profileId: z.string().uuid(), name: z.string().trim().min(1).max(80) })
      .strict()
      .optional(),
    secrets: z
      .record(fieldKey, z.string().min(1).max(8192).nullable())
      .refine((v) => Object.keys(v).length <= 16)
      .default({}),
  })
  .strict();
export type SaveSpeechChannelInput = z.infer<typeof saveSpeechChannelSchema>;
export interface SpeechChannelView {
  descriptor: SpeechDescriptor;
  pluginId: string;
  version: string;
  digest: string;
  status: 'ready' | 'unconfigured' | 'invalid' | 'missing' | 'disabled' | 'failed';
  reason?: string;
  fields?: Record<string, string>;
  configuration: PublicSpeechConfiguration;
  resourceBase?: string;
}
export interface SpeechChannelsView {
  revision: number;
  enabled: boolean;
  autoRead: boolean;
  streaming: boolean;
  selectedProviderId: string;
  channels: SpeechChannelView[];
  profiles: SpeechProfile[];
  characterBindings: Record<string, string>;
}
export const speechPreferencesSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    autoRead: z.boolean(),
    streaming: z.boolean(),
  })
  .strict();
export type SaveSpeechPreferencesInput = z.infer<typeof speechPreferencesSchema>;
export const speechSelectionSchema = z
  .object({ providerId: channelId, revision: z.number().int().nonnegative() })
  .strict();
export type SpeechSelection = z.infer<typeof speechSelectionSchema>;
export const mimoReferenceSelectionSchema = z
  .object({
    providerId: z.literal(MIMO_PROVIDER_ID),
    profileId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export type MimoReferenceSelection = z.infer<typeof mimoReferenceSelectionSchema>;
export interface SpeechChannelsApi {
  speechProfileCommand(input: SpeechProfileCommand): Promise<SpeechChannelsView>;
  saveSpeechPreferences(input: SaveSpeechPreferencesInput): Promise<SpeechChannelsView>;
  getSpeechChannels(): Promise<SpeechChannelsView>;
  saveSpeechChannel(input: SaveSpeechChannelInput): Promise<SpeechChannelsView>;
  speechChannelAction(input: {
    requestId?: string;
    providerId: string;
    revision: number;
    name: string;
    input: JsonValue;
  }): Promise<JsonValue>;
  chooseSpeechFile(selection?: SpeechSelection | MimoReferenceSelection): Promise<string | null>;
}
