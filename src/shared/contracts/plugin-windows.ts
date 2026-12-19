import { z } from 'zod';
import { localAsset, pluginId } from './plugin-common.ts';
import type { JsonValue } from './json.ts';

export const unsafeTitleCharacter = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;
export const pluginWindowSchema = z.strictObject({
  id: pluginId,
  title: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((s) => !unsafeTitleCharacter.test(s)),
  entry: localAsset.refine((s) => /\.m?js$/.test(s) && !/[?#%]/.test(s)),
  width: z.number().int().min(320).max(3840).default(960),
  height: z.number().int().min(240).max(2160).default(680),
  resizable: z.boolean().default(true),
});
export type PluginWindowDescriptor = z.infer<typeof pluginWindowSchema>;
export interface PluginWindowView {
  items: Pick<PluginWindowDescriptor, 'id' | 'title'>[];
  activationId?: string;
}
export const pluginWindowTarget = z.strictObject({
  pluginId,
  windowId: pluginId,
  activationId: z.uuid(),
});
export type PluginWindowTarget = z.infer<typeof pluginWindowTarget>;
export const pluginWindowRequest = pluginWindowTarget.extend({
  language: z.enum(['zh-CN', 'en-US']),
  theme: z.enum(['light', 'dark']),
});
export type PluginWindowRequest = z.infer<typeof pluginWindowRequest>;
export type PluginWindowResult =
  | { ok: true; value: 'opened' | 'focused' }
  | {
      ok: false;
      code: 'unavailable' | 'gesture-required' | 'limit-reached' | 'load-failed' | 'canceled';
    };
export type PluginWindowInvalidation =
  { type: 'revoke'; activationId: string } | { type: 'remove'; installationId: string };
/** Only exchanged between backend and main. */
export interface PluginWindowBinding extends PluginWindowTarget {
  installationId: string;
  name: string;
  digest: string;
  directory: string;
  descriptor: PluginWindowDescriptor;
}
export interface PluginWindowInit {
  windowId: string;
  language: string;
  theme: 'light' | 'dark';
  entry: string;
}
export type PluginWindowEvent = 'visible' | 'hidden' | 'dispose';
export interface PluginWindowBridge {
  initialize(): Promise<PluginWindowInit>;
  command(method: string, payload?: JsonValue): Promise<JsonValue>;
  ready(success: boolean): void;
  close(): Promise<void>;
  disposed(): void;
  listen(listener: (event: PluginWindowEvent) => void): () => void;
}
