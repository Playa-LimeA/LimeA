import { z } from 'zod';
import { searchUrlSchema } from './tools/web-search.ts';
import { jsonValue, type JsonValue } from './json.ts';
import {
  pluginRecordSchema,
  type PluginCommandInput,
  type PluginView,
} from './plugin-management.ts';

export const searchProviderId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
export const publicSearchConfigSchema = z
  .object({
    endpoint: searchUrlSchema.refine((value) => {
      const u = new URL(value);
      return !u.search && !u.hash;
    }),
    credentialConfigured: z.boolean(),
    options: z
      .record(z.string(), jsonValue)
      .refine((v) => new TextEncoder().encode(JSON.stringify(v)).byteLength <= 8192),
  })
  .strict();
export type PublicSearchConfig = z.infer<typeof publicSearchConfigSchema>;
export const searchPlanSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('native'),
      adapterId: z.string().max(128),
      modelId: z.string().max(256),
      protocol: z.string().max(64),
      endpoint: searchUrlSchema,
      routingPolicyVersion: z.literal(1),
    })
    .strict(),
  z
    .object({
      mode: z.literal('external'),
      providerId: searchProviderId,
      providerName: z.string().max(128),
      providerVersion: z.string().max(64),
      configRevision: z.number().int().nonnegative(),
      publicConfig: publicSearchConfigSchema,
      pluginDigest: z.string().max(128),
      language: z.enum(['zh-CN', 'en-US']).optional(),
      routingPolicyVersion: z.literal(1),
    })
    .strict(),
  z
    .object({
      mode: z.literal('disabled'),
      reason: z.string().max(256),
      routingPolicyVersion: z.literal(1),
    })
    .strict(),
]);
export type SearchPlan = z.infer<typeof searchPlanSchema>;
export const storedSearchSourceSchema = z
  .object({
    config: publicSearchConfigSchema,
    credential: z.string().max(32768).nullable(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export const searchStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    selectedProviderId: searchProviderId.nullable(),
    sources: z.record(searchProviderId, storedSearchSourceSchema),
    plugins: z
      .array(pluginRecordSchema)
      .max(64)
      .refine(
        (items) => new Set(items.map((item) => item.manifest.id)).size === items.length,
        '插件标识重复',
      ),
  })
  .strict();
export type SearchState = z.infer<typeof searchStateSchema>;
export const DEFAULT_SEARCH_STATE: SearchState = {
  revision: 0,
  selectedProviderId: 'limea.anysearch',
  sources: {},
  plugins: [],
};
export interface SearchSettingsView {
  revision: number;
  selectedProviderId: string | null;
  providers: {
    id: string;
    name: string;
    status: 'ready' | 'unconfigured' | 'invalid' | 'disabled' | 'missing';
    reason?: string;
    config: PublicSearchConfig;
    revision: number;
  }[];
  plugins: PluginView[];
}
export const saveSearchSourceSchema = z
  .object({
    providerId: searchProviderId,
    endpoint: publicSearchConfigSchema.shape.endpoint,
    options: publicSearchConfigSchema.shape.options,
    apiKey: z.string().max(8192).optional(),
    clearKey: z.boolean().optional(),
  })
  .strict();
export type SaveSearchSourceInput = z.infer<typeof saveSearchSourceSchema>;
export interface SearchSettingsApi {
  getSearchSettings(): Promise<SearchSettingsView>;
  selectSearchProvider(providerId: string | null): Promise<SearchSettingsView>;
  saveSearchSource(input: SaveSearchSourceInput): Promise<SearchSettingsView>;
  testSearchProvider(providerId: string): Promise<{ sourceCount: number }>;
  importSearchPlugin(updatePluginId?: string): Promise<SearchSettingsView | null>;
  setSearchPluginEnabled(input: {
    pluginId: string;
    enabled: boolean;
  }): Promise<SearchSettingsView>;
  removeSearchPlugin(pluginId: string): Promise<SearchSettingsView>;
  /** 触发插件注册的命令（如壁纸插件的选择/清除）。 */
  pluginCommand(input: PluginCommandInput): Promise<{ result: JsonValue }>;
}
export interface SearchCredentialRequest {
  providerId: string;
  endpoint: string;
  ciphertext: string;
}
