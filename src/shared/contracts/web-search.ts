import { speechDescriptorSchema, localAsset } from './speech-channels.ts';
import { z } from 'zod';
import { searchUrlSchema } from './tools/web-search.ts';
import { pluginPanelDescriptorSchema, type PluginPanelView } from './plugin-panels.ts';

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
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
// 声明式权限是审计锚点（domain:capability 形态），宿主只校验格式，不做运行时拦截。
const pluginPermissionId = z.string().regex(/^[a-z][a-z0-9-]{0,31}:[a-z][a-z0-9-]{0,63}$/);
const backgroundPluginManifestSchema = legacySearchPluginManifestSchema.extend({
  apiVersion: z.literal(3),
  providers: z.array(legacySearchPluginManifestSchema.shape.providers.element).max(16).default([]),
  speech: z.array(speechDescriptorSchema).max(16).default([]),
  resources: z.array(localAsset).max(2048).default([]),
  background: localAsset,
  permissions: z.array(pluginPermissionId).max(32).default([]),
});
const panelPluginManifestSchema = backgroundPluginManifestSchema
  .extend({
    apiVersion: z.literal(4),
    background: localAsset.optional(),
    panels: z.array(pluginPanelDescriptorSchema).min(1).max(32),
  })
  .refine(
    (v) =>
      new Set(v.panels.map((p) => p.id)).size === v.panels.length &&
      v.panels.every((p) => p.id.startsWith(v.id + '.')),
  );
// 版本 5 标识宿主托管存储能力；允许只注册后台命令的插件。
const storagePluginManifestSchema = backgroundPluginManifestSchema
  .extend({
    apiVersion: z.literal(5),
    background: localAsset.optional(),
    panels: z.array(pluginPanelDescriptorSchema).max(32).default([]),
  })
  .refine(
    (v) =>
      new Set(v.panels.map((p) => p.id)).size === v.panels.length &&
      v.panels.every((p) => p.id.startsWith(v.id + '.')),
  );
const toolPluginManifestBase = backgroundPluginManifestSchema.extend({
  apiVersion: z.literal(6),
  background: localAsset.optional(),
  panels: z.array(pluginPanelDescriptorSchema).max(32).default([]),
  tools: z
    .array(
      z
        .object({
          id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
          name: z.string().min(1).max(128),
          description: z.string().min(1).max(8000),
          inputSchema: z.record(z.string(), jsonValue),
          modes: z
            .array(z.enum(['work', 'chat', 'learn', 'group']))
            .min(1)
            .max(4),
          panelId: z.string().max(128).optional(),
        })
        .strict(),
    )
    .min(1)
    .max(32),
});
const validToolContributions = (
  v: Pick<z.infer<typeof toolPluginManifestBase>, 'id' | 'tools' | 'panels'>,
) =>
  new Set(v.tools.map((t) => t.id)).size === v.tools.length &&
  new Set(v.panels.map((p) => p.id)).size === v.panels.length &&
  v.panels.every((p) => p.id.startsWith(v.id + '.')) &&
  v.tools.every((t) => !t.panelId || v.panels.some((p) => p.id === t.panelId));
const toolPluginManifestSchema = toolPluginManifestBase.refine(validToolContributions);
const settingsPluginManifestSchema = toolPluginManifestBase
  .extend({
    apiVersion: z.literal(7),
    settings: localAsset.refine((value) => /\.m?js$/.test(value)),
    tools: z.array(toolPluginManifestBase.shape.tools.element).max(32).default([]),
  })
  .refine(validToolContributions);
const canvasPluginManifestSchema = toolPluginManifestBase
  .extend({
    apiVersion: z.literal(8),
    settings: localAsset.refine((value) => /\.m?js$/.test(value)).optional(),
  })
  .refine(validToolContributions);
export const searchPluginManifestSchema = z.union([
  legacySearchPluginManifestSchema,
  abilityPluginManifestSchema,
  backgroundPluginManifestSchema,
  panelPluginManifestSchema,
  storagePluginManifestSchema,
  toolPluginManifestSchema,
  settingsPluginManifestSchema,
  canvasPluginManifestSchema,
]);
export type SearchPluginManifest = z.infer<typeof searchPluginManifestSchema>;
/** 背景页资源路径：接口版本 3 及以上可声明。 */
export function pluginBackgroundResource(manifest: SearchPluginManifest): string | undefined {
  return 'background' in manifest ? manifest.background : undefined;
}
/** 声明式权限列表：旧版本插件视为空。 */
export function pluginPermissions(manifest: SearchPluginManifest): string[] {
  return 'permissions' in manifest ? manifest.permissions : [];
}
export function pluginPanels(manifest: SearchPluginManifest) {
  return 'panels' in manifest ? manifest.panels : [];
}
/** 独立于工作区和会话的插件设置界面，接口版本 7 提供。 */
export function pluginSettingsResource(manifest: SearchPluginManifest): string | undefined {
  return 'settings' in manifest ? manifest.settings : undefined;
}
/** 管理页使用清单中首个图片图标；停用时也可展示，不包含可执行资源。 */
export function pluginIconResource(manifest: SearchPluginManifest): string | undefined {
  const candidates = [
    ...pluginPanels(manifest).map((panel) => panel.icon),
    ...('speech' in manifest ? manifest.speech.map((channel) => channel.icon) : []),
  ];
  return candidates.find((path) => path && /\.(?:png|jpe?g|webp|svg)$/i.test(path));
}
export type PluginCapability =
  'search' | 'speech' | 'background' | 'miniGame' | 'miniApp' | 'tools' | 'settings';
// —— 插件命令通道：渲染侧 → 主进程 → 后台插件主进程侧的受控调用 ——
export const pluginMethodName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const pluginCommandInputSchema = z
  .object({
    pluginId: searchProviderId,
    method: pluginMethodName,
    payload: jsonValue.optional(),
  })
  .strict();
export type PluginCommandInput = z.infer<typeof pluginCommandInputSchema>;
// 插件通过宿主对话框选文件的过滤器与结果；路径只能来自用户选择，不经过渲染进程。
export const pluginDialogFiltersSchema = z
  .array(
    z
      .object({
        name: z.string().trim().min(1).max(128),
        extensions: z
          .array(z.string().regex(/^[a-z0-9]{1,16}$/))
          .min(1)
          .max(16),
      })
      .strict(),
  )
  .max(16);
export type PluginFileFilter = z.infer<typeof pluginDialogFiltersSchema>[number];
export type PluginDialogResult = { status: 'canceled' } | { status: 'selected'; path: string };
export interface PluginDialogRequest {
  title?: string;
  filters: PluginFileFilter[];
}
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
    plugins: z
      .array(searchPluginRecordSchema)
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
  plugins: {
    id: string;
    name: string;
    version: string;
    enabled: boolean;
    status: 'active' | 'disabled' | 'failed' | 'pending-restart';
    reason?: string;
    // 由后台拼好的受控资源地址（limea-plugin://），渲染侧不自行拼接。
    backgroundUrl?: string;
    iconUrl?: string;
    capabilities?: PluginCapability[];
    panels?: PluginPanelView[];
    settingsPanel?: { entry: string; resourceBase: string };
    permissions?: string[];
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
