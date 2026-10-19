import { speechDescriptorSchema, localAsset } from './speech-channels.ts';
import { z } from 'zod';
import { searchUrlSchema } from './tools/web-search.ts';

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);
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
const legacySearchPluginManifestSchema = z
  .object({
    id: searchProviderId.refine((id) => !id.startsWith('limea.')),
    name: z.string().trim().min(1).max(128),
    version: z.string().min(1).max(64),
    apiVersion: z.literal(1),
    hostVersion: z.string().min(1).max(128),
    entry: z.string().min(1).max(512),
    providers: z
      .array(
        z
          .object({
            id: searchProviderId.refine((id) => !id.startsWith('limea.')),
            name: z.string().trim().min(1).max(128),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();
const abilityPluginManifestSchema = legacySearchPluginManifestSchema
  .extend({
    apiVersion: z.literal(2),
    providers: z
      .array(legacySearchPluginManifestSchema.shape.providers.element)
      .max(16)
      .default([]),
    speech: z.array(speechDescriptorSchema).max(16).default([]),
    resources: z.array(localAsset).max(2048).default([]),
  })
  .refine((v) => v.providers.length + v.speech.length > 0);
export const searchPluginManifestSchema = z.union([
  legacySearchPluginManifestSchema,
  abilityPluginManifestSchema,
]);
export type SearchPluginManifest = z.infer<typeof searchPluginManifestSchema>;
export const searchPluginRecordSchema = z
  .object({
    manifest: searchPluginManifestSchema,
    directory: z.string().min(1).max(4096),
    digest: z.string().length(64),
    enabled: z.boolean(),
    pendingUpdate: z.boolean().default(false),
  })
  .strict();
export type SearchPluginRecord = z.infer<typeof searchPluginRecordSchema>;
export const searchStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    selectedProviderId: searchProviderId.nullable(),
    sources: z.record(searchProviderId, storedSearchSourceSchema),
    plugins: z.array(searchPluginRecordSchema).max(64),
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
  plugins: {
    id: string;
    name: string;
    version: string;
    enabled: boolean;
    status: 'active' | 'disabled' | 'failed' | 'pending-restart';
    reason?: string;
  }[];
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
  importSearchPlugin(): Promise<SearchSettingsView | null>;
  setSearchPluginEnabled(input: {
    pluginId: string;
    enabled: boolean;
  }): Promise<SearchSettingsView>;
  removeSearchPlugin(pluginId: string): Promise<SearchSettingsView>;
}
export interface SearchCredentialRequest {
  providerId: string;
  endpoint: string;
  ciphertext: string;
}
