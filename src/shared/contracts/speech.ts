import type { SpeechChannelsApi, SpeechSelection } from './speech-channels.ts';
import { z } from 'zod';
import type { SpeechVoiceCatalog } from './speech-voices.ts';

export const SPEECH_MAX_TEXT_CHARS = 8_000;
export const SPEECH_MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const SPEECH_CACHE_BYTES = 256 * 1024 * 1024;
export const SPEECH_TIMEOUT_MS = 60_000;
export const MINIMAX_PROVIDER_ID = 'limea.minimax';
export const MINIMAX_ENDPOINT = 'https://api.minimaxi.com';
export const speechConfigSchema = z
  .object({
    enabled: z.boolean(),
    autoRead: z.boolean(),
    streaming: z.boolean(),
    voiceId: z.string().trim().max(256),
    model: z.enum(['speech-2.8-turbo', 'speech-2.8-hd']),
    speed: z.number().min(0.5).max(2),
    volume: z.number().min(0).max(2),
    pitch: z.number().int().min(-12).max(12),
    vocalEnhance: z.boolean(),
  })
  .strict();
export type SpeechConfig = z.infer<typeof speechConfigSchema>;
export const DEFAULT_SPEECH_CONFIG: SpeechConfig = {
  enabled: false,
  autoRead: false,
  streaming: true,
  voiceId: '',
  model: 'speech-2.8-turbo',
  speed: 1,
  volume: 1,
  pitch: 0,
  vocalEnhance: true,
};
export const speechStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    config: speechConfigSchema,
    credential: z.string().max(32_768).nullable(),
  })
  .strict();
export type SpeechState = z.infer<typeof speechStateSchema>;
export interface SpeechSettingsView extends SpeechConfig {
  revision: number;
  credentialConfigured: boolean;
}
export const saveSpeechSchema = speechConfigSchema
  .extend({
    expectedRevision: z.number().int().nonnegative(),
    apiKey: z.string().trim().max(8192).optional(),
    clearKey: z.boolean().optional(),
  })
  .strict();
export type SaveSpeechInput = z.infer<typeof saveSpeechSchema>;
export const startSpeechSchema = z
  .object({
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(SPEECH_MAX_TEXT_CHARS),
    sessionId: z.string().min(1).max(192).optional(),
    messageId: z.string().min(1).max(192).optional(),
    /** 指定朗读助手消息中的某个已完成正文段；省略时朗读完整消息的最终答复。 */
    partId: z.string().min(1).max(192).optional(),
    automatic: z.boolean().optional(),
    profileId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.sessionId) === Boolean(v.messageId))
  .refine((v) => !v.partId || Boolean(v.messageId));
export type StartSpeechInput = z.infer<typeof startSpeechSchema>;
export type SpeechTextPreferences = Pick<
  import('./user-profile').UserProfile,
  'nickname' | 'replyLanguage'
>;
export type SpeechEvent =
  | { requestId: string; type: 'progress'; fraction?: number; message?: string }
  | { requestId: string; type: 'chunk'; base64: string }
  | { requestId: string; type: 'complete'; cacheKey: string; cached: boolean }
  | { requestId: string; type: 'cancelled' }
  | { requestId: string; type: 'error'; code: string };
export interface SpeechTask {
  requestId: string;
  kind: 'synthesis' | 'upload' | 'clone' | 'action';
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  input: string;
  result: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface SpeechCacheEntry {
  cacheKey: string;
  bytes: number;
  usedAt: number;
  format?: 'mp3' | 'wav';
}
export const speechCloneSchema = z
  .object({
    requestId: z.string().uuid(),
    fileId: z.string().trim().min(1).max(512),
    voiceId: z.string().trim().min(1).max(256),
    text: z.string().trim().min(1).max(500),
  })
  .strict();
export type SpeechCloneInput = z.infer<typeof speechCloneSchema>;
export interface SpeechApi extends SpeechChannelsApi {
  getSpeechVoices(): Promise<SpeechVoiceCatalog>;
  refreshSpeechVoices(requestId?: string): Promise<SpeechVoiceCatalog>;
  getSpeechSettings(): Promise<SpeechSettingsView>;
  saveSpeechSettings(input: SaveSpeechInput): Promise<SpeechSettingsView>;
  startSpeech(input: StartSpeechInput): Promise<{ requestId: string }>;
  cancelSpeech(requestId: string): Promise<void>;
  getSpeechAudio(cacheKey: string): Promise<{ base64: string; format?: 'mp3' | 'wav' }>;
  uploadSpeechAudio(selection?: SpeechSelection): Promise<{ fileId: string; name: string } | null>;
  cloneSpeechVoice(input: SpeechCloneInput): Promise<{ voiceId: string }>;
  onSpeechEvent(listener: (event: SpeechEvent) => void): () => void;
}
