import type { JsonValue } from './json.ts';
import { z } from 'zod';
import { jsonValue } from './json.ts';
import {
  pluginCategory,
  pluginId,
  pluginTier,
  type PluginCategory,
  type PluginTier,
} from './plugin-common.ts';
import { pluginManifestSchema } from './plugin-manifest.ts';
import type { PluginPanelView } from './plugin-panels.ts';
import type { ConversationMode } from './conversation-mode.ts';

export type PluginCapability =
  | 'memory'
  | 'search'
  | 'speech'
  | 'background'
  | 'miniGame'
  | 'miniApp'
  | 'tab'
  | 'teamOffice'
  | 'tools'
  | 'window'
  | 'settings';
/** 插件管理页视图偏好；auto 仍按插件数量自适应。 */
export const pluginViewMode = z.enum(['auto', 'list', 'grid']);
export type PluginViewMode = z.infer<typeof pluginViewMode>;
// —— 插件命令通道：渲染侧 → 主进程 → 后台插件主进程侧的受控调用 ——
export const pluginMethodName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const pluginCommandInputSchema = z
  .object({
    pluginId: pluginId,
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
export const pluginRecordSchema = z
  .object({
    manifest: pluginManifestSchema,
    directory: z.string().min(1).max(4096),
    digest: z.string().length(64),
    enabled: z.boolean(),
    tier: pluginTier.optional(),
    category: pluginCategory.optional(),
    installationId: z.uuid().optional(),
    pendingUpdate: z.boolean().default(false),
  })
  .strict();
export type PluginRecord = z.infer<typeof pluginRecordSchema>;
export interface PluginToolPresentation {
  /** 注册表当前接受的模式，省略时只用于展示历史。 */
  registeredModes?: ConversationMode[];
  pluginId: string;
  pluginName: string;
  name: string;
  title: string;
  iconUrl?: string;
  /** 写入级别；接口版本 12 以下未声明时缺省。 */
  access?: 'read' | 'write' | 'local';
}
export interface PluginView {
  skills?: { name: string; title: string }[];
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  /** 仅市场安装的插件带层级；本地导入不显示来源徽标。 */
  tier?: PluginTier;
  /** 市场安装或升级时落库的分类；本地导入缺省时界面按能力推导。 */
  category?: PluginCategory;
  status: 'active' | 'disabled' | 'failed' | 'pending-restart';
  reason?: string;
  // 由后台拼好的受控资源地址（limea-plugin://），渲染侧不自行拼接。
  backgroundUrl?: string;
  iconUrl?: string;
  capabilities?: PluginCapability[];
  windows?: import('./plugin-windows.ts').PluginWindowView;
  panels?: PluginPanelView[];
  /** 声明式聊天展示；停用时保留供历史记录使用，不授予执行能力。 */
  tools?: PluginToolPresentation[];
  settingsPanel?: { entry: string; resourceBase: string };
  page?: {
    entry: string;
    resourceBase: string;
    description: string;
    author?: string;
    illustrationUrl?: string;
  };
  connectionAccess?: {
    installationId: string;
    digest: string;
    permissionLabel: string;
    teamDirectEnabled?: boolean;
  };
  permissions?: string[];
  supportsTownEvents?: boolean;
}

export const pluginStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    viewMode: pluginViewMode.optional(),
    plugins: z
      .array(pluginRecordSchema)
      .max(64)
      .refine(
        (items) => new Set(items.map((item) => item.manifest.id)).size === items.length,
        '插件标识重复',
      ),
  })
  .strict();
export type PluginState = z.infer<typeof pluginStateSchema>;
export const DEFAULT_PLUGIN_STATE: PluginState = { revision: 0, plugins: [] };
export interface PluginSettingsView {
  revision: number;
  viewMode?: PluginViewMode;
  plugins: PluginView[];
}
export const setPluginTeamDirectEnabledSchema = z.discriminatedUnion('enabled', [
  z.strictObject({
    pluginId,
    enabled: z.literal(true),
    expected: z.strictObject({
      installationId: z.uuid(),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      connectionId: z.uuid(),
      generation: z.number().int().nonnegative(),
    }),
  }),
  z.strictObject({ pluginId, enabled: z.literal(false) }),
]);
export type SetPluginTeamDirectEnabledInput = z.infer<typeof setPluginTeamDirectEnabledSchema>;

export interface PluginSubmission {
  content: string;
  sessionId: string | null;
  conversationMode: ConversationMode;
}

export interface PluginManagementApi {
  openPluginWindow(
    input: import('./plugin-windows.ts').PluginWindowRequest,
  ): Promise<import('./plugin-windows.ts').PluginWindowResult>;
  getPluginSettings(): Promise<PluginSettingsView>;
  /** 仅在目录检查的同步回调内允许原消息沿用本次发送操作。 */
  checkPluginSubmission(
    input: PluginSubmission,
    onChecked: (view: PluginSettingsView) => void,
  ): Promise<void>;
  importPlugin(updatePluginId?: string): Promise<PluginSettingsView | null>;
  setPluginEnabled(input: { pluginId: string; enabled: boolean }): Promise<PluginSettingsView>;
  setPluginTeamDirectEnabled(input: SetPluginTeamDirectEnabledInput): Promise<PluginSettingsView>;
  setPluginViewMode(input: { viewMode: PluginViewMode }): Promise<PluginSettingsView>;
  removePlugin(pluginId: string): Promise<PluginSettingsView>;
  pluginCommand(input: PluginCommandInput): Promise<{ result: JsonValue }>;
  getTownEventSettings(): Promise<import('./town-events.ts').TownEventSettingsState>;
  updateTownEventSettings(
    input: import('./town-events.ts').UpdateTownEventSettingsInput,
  ): Promise<import('./town-events.ts').TownEventSettingsState>;
}
