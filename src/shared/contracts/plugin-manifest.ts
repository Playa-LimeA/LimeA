import { z } from 'zod';
import { pluginWindowSchema, unsafeTitleCharacter } from './plugin-windows.ts';
import { memoryDeclarationSchema } from './plugin-memory.ts';
import { jsonValue } from './json.ts';
import { pluginId, localAsset, pluginPermissionId } from './plugin-common.ts';
import { speechDescriptorSchema } from './speech-channels.ts';
import {
  MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION,
  modelProviderDescriptorSchema,
  type ModelProviderDescriptor,
} from './plugin-model-providers.ts';
import {
  pluginPanelDescriptorSchema,
  workspaceTabPanelDescriptorSchema,
  teamOfficePanelDescriptorSchema,
} from './plugin-panels.ts';

const legacySearchPluginManifestSchema = z
  .object({
    id: pluginId.refine((id) => !id.startsWith('limea.')),
    name: z.string().trim().min(1).max(128),
    version: z.string().min(1).max(64),
    apiVersion: z.literal(1),
    hostVersion: z.string().min(1).max(128),
    entry: z.string().min(1).max(512),
    providers: z
      .array(
        z
          .object({
            id: pluginId.refine((id) => !id.startsWith('limea.')),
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
const backgroundPluginManifestSchema = legacySearchPluginManifestSchema.extend({
  apiVersion: z.literal(3),
  providers: z.array(legacySearchPluginManifestSchema.shape.providers.element).max(16).default([]),
  speech: z.array(speechDescriptorSchema).max(16).default([]),
  resources: z.array(localAsset).max(2048).default([]),
  background: localAsset,
  permissions: z.array(pluginPermissionId).max(32).default([]),
  skills: z
    .array(localAsset.refine((value) => value.endsWith('/SKILL.md')))
    .max(16)
    .default([]),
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
/** read：只读；local：只写插件自身存储；write：可能写外部服务，需按档位授权。 */
export const toolAccessSchema = z.enum(['read', 'write', 'local']);
const toolPluginManifestBase = backgroundPluginManifestSchema.extend({
  apiVersion: z.literal(6),
  background: localAsset.optional(),
  toolPresentation: z
    .object({
      name: z.string().trim().min(1).max(64).optional(),
      icon: localAsset.refine((value) => /\.(png|jpe?g|webp|svg)$/i.test(value)).optional(),
    })
    .strict()
    .optional(),
  panels: z.array(pluginPanelDescriptorSchema).max(32).default([]),
  tools: z
    .array(
      z
        .object({
          id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
          name: z.string().min(1).max(128),
          description: z.string().min(1).max(8000),
          access: toolAccessSchema.optional(),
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
const validToolContributions = (v: {
  id: string;
  tools: readonly { id: string; panelId?: string | undefined }[];
  panels: readonly { id: string }[];
}) =>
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
const canvasPluginManifestBase = toolPluginManifestBase.extend({
  apiVersion: z.literal(8),
  settings: localAsset.refine((value) => /\.m?js$/.test(value)).optional(),
});
const canvasPluginManifestSchema = canvasPluginManifestBase.refine(validToolContributions);
const appearancePluginManifestSchema = toolPluginManifestBase
  .extend({
    apiVersion: z.literal(9),
    settings: localAsset.refine((value) => /\.m?js$/.test(value)).optional(),
    tools: z.array(toolPluginManifestBase.shape.tools.element).max(32).default([]),
  })
  .refine(validToolContributions);
const pluginPageSchema = z
  .object({
    entry: localAsset.refine((value) => /\.m?js$/.test(value)),
    description: z.string().trim().min(1).max(1000),
    author: z.string().trim().min(1).max(128).optional(),
    illustration: localAsset.refine((value) => /\.(png|jpe?g|webp|svg)$/i.test(value)).optional(),
  })
  .strict();
const connectionDeclarationSchema = z
  .array(
    z.discriminatedUnion('provider', [
      z.strictObject({
        provider: z.literal('notion'),
        permissionSet: z.enum(['notion-read', 'notion-read-write']),
      }),
      z.strictObject({
        provider: z.literal('google'),
        permissionSet: z.literal('gmail-modify'),
      }),
      z.strictObject({
        provider: z.literal('github'),
        permissionSet: z.literal('github-repository'),
      }),
      z.strictObject({
        provider: z.literal('todoist'),
        permissionSet: z.literal('todoist-read-write'),
      }),
      z.strictObject({
        provider: z.literal('dida365'),
        permissionSet: z.literal('dida365-read-write'),
      }),
      z.strictObject({
        provider: z.literal('baidu-netdisk'),
        permissionSet: z.literal('baidu-netdisk-read-write'),
      }),
    ]),
  )
  .max(1)
  .default([]);
const connectionPluginManifestSchema = toolPluginManifestBase
  .extend({
    apiVersion: z.literal(10),
    page: pluginPageSchema.optional(),
    tools: z.array(toolPluginManifestBase.shape.tools.element).max(32).default([]),
    connections: connectionDeclarationSchema,
  })
  .refine(validToolContributions);
const pageToolPluginManifestSchema = canvasPluginManifestBase
  .extend({
    apiVersion: z.literal(11),
    page: pluginPageSchema.optional(),
    tools: z.array(toolPluginManifestBase.shape.tools.element).max(32).default([]),
  })
  .refine(validToolContributions);
/** 接口版本 12 起，插件必须为每个工具显式声明写入级别。 */
const toolAccessPluginManifestSchema = canvasPluginManifestBase
  .extend({
    apiVersion: z.literal(12),
    page: pluginPageSchema.optional(),
    tools: z
      .array(toolPluginManifestBase.shape.tools.element.extend({ access: toolAccessSchema }))
      .max(32)
      .default([]),
  })
  .refine(validToolContributions);
/** 接口版本 13 允许面板以 tab 注册独立的右侧工作区标签；其余字段与版本 12 相同。 */
const workspaceTabPluginManifestSchema = canvasPluginManifestBase
  .extend({
    apiVersion: z.literal(13),
    page: pluginPageSchema.optional(),
    panels: z.array(workspaceTabPanelDescriptorSchema).max(32).default([]),
    tools: z
      .array(toolPluginManifestBase.shape.tools.element.extend({ access: toolAccessSchema }))
      .max(32)
      .default([]),
  })
  .refine(validToolContributions);
/** Version 14 retains every version 13 field and adds optional memory contributions. */
const memoryPluginManifestSchema = canvasPluginManifestBase
  .extend({
    ...workspaceTabPluginManifestSchema.shape,
    apiVersion: z.literal(14),
    memory: memoryDeclarationSchema.optional(),
  })
  .refine(validToolContributions);
const noTeamOfficeToolBinding = ({
  tools,
  panels,
}: {
  tools: readonly { panelId?: string | undefined }[];
  panels: readonly { id: string; placement: string }[];
}) =>
  tools.every(
    (tool) =>
      !panels.some((panel) => panel.id === tool.panelId && panel.placement === 'teamOffice'),
  );
export { MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION };
export const TOWN_EVENTS_PERMISSION = 'character:town-events';
const forbidTownEventsPermission = (value: { permissions?: readonly string[] }) =>
  !(value.permissions ?? []).includes(TOWN_EVENTS_PERMISSION);
const townEventsPermissionIssue = {
  path: ['permissions'],
  message: `${TOWN_EVENTS_PERMISSION} requires apiVersion 16 or higher`,
};
const forbidModelProviderPermission = (value: { permissions?: readonly string[] }) =>
  !(value.permissions ?? []).includes(MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION);
const modelProviderPermissionIssue = {
  path: ['permissions'],
  message: `${MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION} requires apiVersion 17 or higher`,
};
const teamOfficePluginManifestBase = canvasPluginManifestBase.extend({
  ...memoryPluginManifestSchema.shape,
  apiVersion: z.literal(15),
  panels: z.array(teamOfficePanelDescriptorSchema).max(32).default([]),
});
const teamOfficePluginManifestSchema = teamOfficePluginManifestBase
  .refine(validToolContributions)
  .refine(noTeamOfficeToolBinding, {
    path: ['tools'],
    message: 'tools cannot bind to teamOffice panels',
  })
  .refine(forbidTownEventsPermission, townEventsPermissionIssue)
  .refine(forbidModelProviderPermission, modelProviderPermissionIssue);
/** 接口版本 16 允许 chat.town 声明 character:town-events 并获得受限事件润色扩展点。 */
const townEventsPluginManifestSchema = canvasPluginManifestBase
  .extend({
    ...teamOfficePluginManifestBase.shape,
    apiVersion: z.literal(16),
  })
  .refine(validToolContributions)
  .refine(noTeamOfficeToolBinding, {
    path: ['tools'],
    message: 'tools cannot bind to teamOffice panels',
  })
  .refine(forbidModelProviderPermission, modelProviderPermissionIssue);
/** 接口版本 17 新增本机模型渠道扩展点（modelProviders），需显式声明 model-provider:local-gateway 权限。 */
const modelProviderBase = canvasPluginManifestBase
  .extend({
    ...teamOfficePluginManifestBase.shape,
    apiVersion: z.union([z.literal(17), z.literal(18), z.literal(19)]),
    modelProviders: z.array(modelProviderDescriptorSchema).max(4).default([]),
  })
  .refine(validToolContributions)
  .refine(noTeamOfficeToolBinding, {
    path: ['tools'],
    message: 'tools cannot bind to teamOffice panels',
  })
  .refine(
    (v) =>
      new Set(v.modelProviders.map((provider) => provider.id)).size === v.modelProviders.length &&
      v.modelProviders.every((provider) => provider.id.startsWith(v.id + '.')),
    {
      path: ['modelProviders'],
      message: 'modelProviders ids must be unique and prefixed with plugin id',
    },
  )
  .refine(
    (v) =>
      v.modelProviders.length === 0 ||
      v.permissions.includes(MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION),
    {
      path: ['permissions'],
      message: `modelProviders requires ${MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION} permission`,
    },
  );
const modelProviderPluginManifestSchema = modelProviderBase.safeExtend({
  apiVersion: z.literal(17),
});
function validatePluginWindows(
  v: { id: string; name: string; entry: string; windows: readonly { id: string; entry: string }[] },
  ctx: z.RefinementCtx,
) {
  if (v.windows.length && unsafeTitleCharacter.test(v.name))
    ctx.addIssue({ code: 'custom', path: ['name'], message: 'invalid window title' });
  const ids = new Set<string>();
  for (const [i, w] of v.windows.entries()) {
    if (!w.id.startsWith(v.id + '.') || w.id.length <= v.id.length + 1 || ids.has(w.id))
      ctx.addIssue({
        code: 'custom',
        path: ['windows', i, 'id'],
        message: 'window ids must be unique and prefixed with plugin id',
      });
    if (w.entry === v.entry)
      ctx.addIssue({
        code: 'custom',
        path: ['windows', i, 'entry'],
        message: 'window cannot use backend entry',
      });
    ids.add(w.id);
  }
}
const windowPluginManifestSchema = modelProviderBase
  .safeExtend({
    apiVersion: z.literal(18),
    windows: z.array(pluginWindowSchema).max(4).default([]),
  })
  .superRefine(validatePluginWindows);
/** 接口版本 19 统一支持账号连接、显式工具访问级别以及部门群聊工具声明（modes: ['group'] 与可选 groupNote）。 */
const groupToolSchema = toolPluginManifestBase.shape.tools.element.extend({
  access: toolAccessSchema,
  groupNote: z.string().trim().min(1).max(300).optional(),
});
const teamGroupPluginManifestSchema = modelProviderBase
  .safeExtend({
    apiVersion: z.literal(19),
    windows: z.array(pluginWindowSchema).max(4).default([]),
    tools: z.array(groupToolSchema).max(32).default([]),
    connections: connectionDeclarationSchema,
  })
  .superRefine(validatePluginWindows);
const legacyManifests = [
  legacySearchPluginManifestSchema,
  abilityPluginManifestSchema,
  backgroundPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  panelPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  storagePluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  toolPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  settingsPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  canvasPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  appearancePluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  connectionPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  pageToolPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  toolAccessPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  workspaceTabPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  memoryPluginManifestSchema
    .refine(forbidTownEventsPermission, townEventsPermissionIssue)
    .refine(forbidModelProviderPermission, modelProviderPermissionIssue),
  teamOfficePluginManifestSchema,
  townEventsPluginManifestSchema,
  modelProviderPluginManifestSchema,
  windowPluginManifestSchema,
  teamGroupPluginManifestSchema,
] as const;
export const pluginManifestSchema = z.union(legacyManifests);
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

const manifestSchemasByVersion = new Map<number, typeof pluginManifestSchema>(
  legacyManifests.map((schema, index) => [
    index + 1,
    schema as unknown as typeof pluginManifestSchema,
  ]),
);

/**
 * 清单解析入口：先按 apiVersion 选分支再校验，避免联合类型把错误折叠成根节点，
 * 失败时抛出带字段路径的 `plugin-manifest-field`，便于插件作者定位。
 */
export function parsePluginManifest(value: unknown): PluginManifest {
  const version =
    typeof value === 'object' && value !== null && 'apiVersion' in value
      ? Number((value as { apiVersion: unknown }).apiVersion)
      : Number.NaN;
  const parsed = (manifestSchemasByVersion.get(version) ?? pluginManifestSchema).safeParse(value);
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.message}`)
    .join('; ')
    .slice(0, 600);
  throw new Error(`plugin-manifest-field: ${detail}`);
}
export function isConnectorPluginManifest(
  manifest: PluginManifest,
): manifest is Extract<PluginManifest, { apiVersion: 10 | 19 }> {
  return (
    (manifest.apiVersion === 10 || manifest.apiVersion === 19) && manifest.connections.length > 0
  );
}

export function pluginToolPresentation(manifest: PluginManifest) {
  const declared = 'toolPresentation' in manifest ? manifest.toolPresentation : undefined;
  return {
    name: declared?.name ?? manifest.name,
    icon: declared?.icon ?? pluginIconResource(manifest),
  };
}
export function pluginPage(manifest: PluginManifest) {
  return 'page' in manifest ? manifest.page : undefined;
}
/** 背景页资源路径：接口版本 3 及以上可声明。 */
export function pluginBackgroundResource(manifest: PluginManifest): string | undefined {
  return 'background' in manifest ? manifest.background : undefined;
}
/** 声明式权限列表：旧版本插件视为空。 */
export function pluginPermissions(manifest: PluginManifest): string[] {
  return 'permissions' in manifest ? manifest.permissions : [];
}
export function pluginWindows(manifest: PluginManifest) {
  return 'windows' in manifest ? manifest.windows : [];
}
export function pluginPanels(manifest: PluginManifest) {
  return 'panels' in manifest ? manifest.panels : [];
}
export function pluginModelProviders(manifest: PluginManifest): ModelProviderDescriptor[] {
  return 'modelProviders' in manifest ? manifest.modelProviders : [];
}
/** 独立于工作区和会话的插件设置界面，接口版本 7 提供。 */
export function pluginSettingsResource(manifest: PluginManifest): string | undefined {
  return 'settings' in manifest ? manifest.settings : undefined;
}
/** 优先复用面板、语音、模型渠道图标，再读取资源中名为 icon 的图片；停用时也可展示。 */
export function pluginIconResource(manifest: PluginManifest): string | undefined {
  const candidates = [
    ...pluginPanels(manifest).map((panel) => panel.icon),
    ...('speech' in manifest ? manifest.speech.map((channel) => channel.icon) : []),
    ...pluginModelProviders(manifest).map((provider) => provider.icon),
    ...('resources' in manifest
      ? manifest.resources.filter((path) => /(?:^|\/)icon\.(?:png|jpe?g|webp|svg)$/i.test(path))
      : []),
  ];
  return candidates.find((path) => path && /\.(?:png|jpe?g|webp|svg)$/i.test(path));
}
