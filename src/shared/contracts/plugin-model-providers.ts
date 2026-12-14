import { z } from 'zod';
import { localAsset, pluginId } from './plugin-common.ts';

export const MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION = 'model-provider:local-gateway';
export const PLUGIN_MODEL_PREFIX = 'plugin:';
export const MAX_MODEL_PROVIDER_DECLARED_ID_LENGTH = 96;
export const MAX_MODEL_OFFERING_ID_LENGTH = 256;

export const modelProviderProtocolSchema = z.enum(['chat-completions', 'anthropic', 'responses']);
export type PluginModelApiProtocol = z.infer<typeof modelProviderProtocolSchema>;

const pluginImageAsset = localAsset.refine((value) => /\.(png|jpe?g|webp|svg)$/i.test(value));

export const modelProviderDescriptorSchema = z
  .object({
    id: pluginId.refine(
      (id) => !id.startsWith('limea.') && id.length <= MAX_MODEL_PROVIDER_DECLARED_ID_LENGTH,
    ),
    name: z.string().trim().min(1).max(64),
    icon: pluginImageAsset.optional(),
    managedProfile: z.boolean().default(true),
  })
  .strict();
export type ModelProviderDescriptor = z.infer<typeof modelProviderDescriptorSchema>;

export function isPluginModelId(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith(PLUGIN_MODEL_PREFIX);
}

/** 统一口径：ModelServiceChannel.providerId、ModelServiceProfile.providerId/profileId 均为 `plugin:<declaredId>`。 */
export function pluginModelProviderId(declaredId: string): string {
  return `${PLUGIN_MODEL_PREFIX}${declaredId}`;
}

export function pluginModelOfferingId(declaredId: string, apiModelId: string): string {
  return `${PLUGIN_MODEL_PREFIX}${declaredId}:${apiModelId}`;
}

export function parsePluginModelOfferingId(
  offeringId: string,
): { declaredId: string; providerId: string; apiModelId: string } | null {
  if (!offeringId.startsWith(PLUGIN_MODEL_PREFIX)) return null;
  const rest = offeringId.slice(PLUGIN_MODEL_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep === rest.length - 1) return null;
  const declaredId = rest.slice(0, sep);
  const apiModelId = rest.slice(sep + 1);
  if (!declaredId || !apiModelId) return null;
  return { declaredId, providerId: pluginModelProviderId(declaredId), apiModelId };
}

export interface PluginDynamicModelInfo {
  offeringId: string;
  providerId: string;
  apiModelId: string;
  displayName: string;
  ownedBy?: string | undefined;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  imageInput: boolean;
  reasoning: {
    supported: boolean;
    efforts: string[];
    canDisable: boolean | null;
  };
}

export interface PluginModelConnectionSnapshot {
  status: 'loading' | 'ready' | 'offline' | 'error';
  baseURL: string | null;
  protocol: PluginModelApiProtocol;
  supportedProtocols: PluginModelApiProtocol[];
  version?: string;
  reason?: string;
}

export interface PluginModelProviderSnapshot {
  pluginId: string;
  declaredId: string;
  /** 统一为 `plugin:<declaredId>`。 */
  providerId: string;
  /** 与 providerId 一致，托管档案直接复用该标识。 */
  profileId: string;
  name: string;
  /** 插件包内图标相对路径；界面经插件资源协议拼接显示。 */
  iconResource?: string;
  /** 宿主可直接渲染的插件图标地址（limea-plugin://<digest>/<iconResource>）。 */
  iconUrl?: string;
  managedProfile: boolean;
  connection: PluginModelConnectionSnapshot;
  models: PluginDynamicModelInfo[];
  updatedAt: number;
}

export interface ResolvedPluginModelConnection {
  pluginId: string;
  providerId: string;
  profileId: string;
  offeringId: string;
  baseURL: string;
  apiKey: string;
  protocol: PluginModelApiProtocol;
  dynamicModel: PluginDynamicModelInfo;
}
