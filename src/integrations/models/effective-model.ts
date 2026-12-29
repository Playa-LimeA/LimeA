import { getModel, getOffering, getProvider } from '@limea/model-catalog';
import type { ChatModelOption } from '../../shared/contracts/chat.ts';
import type { PluginDynamicModelInfo } from '../../shared/contracts/plugin-model-providers.ts';
import { getCatalogReasoning } from './reasoning-toggles.ts';
import type { ModelConnection } from './model-factory.ts';

/** Public recipient for desktop observations. Keep credentials, paths and query strings local. */
export function computerModelRoute(
  connection: ModelConnection,
  model = resolveEffectiveModelInfo(connection),
) {
  const protocol = connection.protocol ?? 'chat-completions';
  const url = connection.baseURL ?? model.provider?.protocolBaseURLs?.[protocol];
  if (!url || !URL.canParse(url)) return undefined;
  return [
    model.provider?.name ?? model.providerId ?? '自定义渠道',
    connection.offeringId,
    protocol,
    new URL(url).origin,
  ].join(' · ');
}

export type EffectiveCatalogReasoning = Pick<
  ChatModelOption,
  | 'reasoningSupport'
  | 'reasoningEfforts'
  | 'reasoningEffortsByProtocol'
  | 'reasoningForms'
  | 'reasoningCanDisable'
  | 'reasoningToggles'
>;

export interface EffectiveModelInfo {
  providerId: string | undefined;
  displayName: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  imageInputSupported: boolean;
  catalogReasoning: EffectiveCatalogReasoning | undefined;
  isDynamic: boolean;
  provider: ReturnType<typeof getProvider>;
  offering: ReturnType<typeof getOffering>;
}

export function dynamicModelToCatalogReasoning(
  dynamicModel: PluginDynamicModelInfo,
): EffectiveCatalogReasoning {
  return {
    reasoningSupport: dynamicModel.reasoning.supported ? 'supported' : 'unsupported',
    reasoningEfforts: [...dynamicModel.reasoning.efforts],
    reasoningForms: dynamicModel.reasoning.efforts.length > 0 ? ['effort'] : [],
    reasoningCanDisable:
      dynamicModel.reasoning.canDisable === true
        ? 'yes'
        : dynamicModel.reasoning.canDisable === false
          ? 'no'
          : 'unknown',
    reasoningToggles: {},
  };
}

/** 统一解析静态目录模型与插件动态模型的元数据，避免各消费点直接假设 getOffering() 非空。 */
export function resolveEffectiveModelInfo(connection: {
  offeringId: string;
  dynamicModel?: PluginDynamicModelInfo;
}): EffectiveModelInfo {
  if (connection.dynamicModel) {
    const dm = connection.dynamicModel;
    return {
      providerId: dm.providerId,
      displayName: dm.displayName || dm.apiModelId,
      contextWindow: dm.contextWindow,
      maxOutputTokens: dm.maxOutputTokens,
      imageInputSupported: dm.imageInput === true,
      catalogReasoning: dynamicModelToCatalogReasoning(dm),
      isDynamic: true,
      provider: undefined,
      offering: undefined,
    };
  }
  const offering = getOffering(connection.offeringId);
  const provider = offering ? getProvider(offering.providerId) : undefined;
  const model = offering ? getModel(offering.modelId) : undefined;
  return {
    providerId: offering?.providerId,
    displayName: model?.name ?? connection.offeringId,
    contextWindow: offering?.limits.contextWindow ?? null,
    maxOutputTokens: offering?.limits.maxOutputTokens ?? null,
    imageInputSupported: offering?.capabilities.input.includes('image') === true,
    catalogReasoning: offering && provider ? getCatalogReasoning(offering, provider) : undefined,
    isDynamic: false,
    provider,
    offering,
  };
}

/**
 * 本机回环网关直连包装：绕过 Electron net.fetch 的系统代理，确保探测与聊天推理走同一网络栈，
 * 同时保持 credentials: 'omit' 与 redirect: 'error' 的安全约束。
 */
export const loopbackModelFetch: typeof globalThis.fetch = (input, init) =>
  globalThis.fetch(input, {
    ...init,
    credentials: 'omit',
    redirect: 'error',
  });
