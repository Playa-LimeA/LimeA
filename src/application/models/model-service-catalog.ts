import {
  getModel,
  getOfferingsOfProvider,
  listProviders,
} from '../../integrations/models/catalog.ts';
import {
  getDefaultModelProtocol,
  getRunnableModelProtocols,
} from '../../integrations/models/supported-providers.ts';
import { getCatalogReasoning } from '../../integrations/models/reasoning-toggles.ts';
import type {
  ChatModelOption,
  ModelApiProtocol,
  ModelServiceVendor,
} from '../../shared/contracts/chat.ts';

// 仅补充厂商品牌的显示名，渠道、套餐、模型和接口地址始终以独立目录包为准。
const vendorNames: Readonly<Record<string, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  glm: '智谱',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  bytedance: '火山方舟',
  alibaba: '阿里云百炼',
  xiaomi: '小米 MiMo',
  minimax: 'MiniMax',
  google: 'Google Gemini',
  xai: 'xAI',
  meta: 'Meta',
  siliconflow: '硅基流动',
  opencode: 'OpenCode',
};

/** 按厂商聚合全部目录渠道；保留未接通渠道，让设置页如实展示可选服务。 */
export function listModelServices(): ModelServiceVendor[] {
  const vendors = new Map<string, ModelServiceVendor>();
  for (const provider of listProviders()) {
    let vendor = vendors.get(provider.vendor);
    if (!vendor) {
      vendor = {
        vendorId: provider.vendor,
        ...(provider.aggregator ? { aggregator: true } : {}),
        name: vendorNames[provider.vendor] ?? provider.name,
        channels: [],
      };
      vendors.set(provider.vendor, vendor);
    }
    const candidates = getOfferingsOfProvider(provider.id).flatMap((offering) => {
      if (offering.lifecycle === 'retired' || offering.lifecycle === 'deprecated') return [];
      const model = getModel(offering.modelId);
      return model?.kind === 'language'
        ? [
            {
              option: {
                offeringId: offering.id,
                providerId: provider.id,
                providerName: provider.name,
                modelId: model.id,
                modelName: model.name,
                modelFamily: model.family,
                apiModelId: offering.apiModelId,
                defaultBaseURL:
                  provider.protocolBaseURLs?.[getDefaultModelProtocol(provider)] ?? null,
                maxOutputTokens: offering.limits.maxOutputTokens,
                contextWindow: offering.limits.contextWindow,
                supportsVision: offering.capabilities.input.includes('image'),
                supportsToolCalling: offering.capabilities.tools.calling === 'supported',
                inputModalities: [...offering.capabilities.input],
                nativeWebSearch: offering.capabilities.hostedTools.webSearch,
                structuredOutput: offering.capabilities.structuredOutput.jsonSchema,
                ...getCatalogReasoning(offering, provider),
                temperatureSupport: offering.capabilities.sampling.temperature,
              },
              lifecycle: offering.lifecycle,
              releasedAt: model.releasedAt,
            },
          ]
        : [];
    });
    const activeCandidates = candidates.filter((candidate) => candidate.lifecycle === 'active');
    const latestDatedActive = activeCandidates.reduce<(typeof candidates)[number] | undefined>(
      (latest, candidate) => {
        if (!candidate.releasedAt) return latest;
        const releasedAt = Date.parse(candidate.releasedAt);
        if (!Number.isFinite(releasedAt)) return latest;
        if (!latest?.releasedAt || releasedAt > Date.parse(latest.releasedAt)) return candidate;
        return latest;
      },
      undefined,
    );
    const defaultOfferingId =
      latestDatedActive?.option.offeringId ?? activeCandidates[0]?.option.offeringId ?? null;
    // 使用稳定排序：新发布在前，未知/无效日期在后，同日保留目录原顺序。
    const models: ChatModelOption[] = candidates
      .toSorted((left, right) => {
        const leftDate = left.releasedAt ? Date.parse(left.releasedAt) : Number.NaN;
        const rightDate = right.releasedAt ? Date.parse(right.releasedAt) : Number.NaN;
        if (!Number.isFinite(leftDate)) return Number.isFinite(rightDate) ? 1 : 0;
        if (!Number.isFinite(rightDate)) return -1;
        return rightDate - leftDate;
      })
      .map((candidate) => candidate.option);
    const runnableProtocols = getRunnableModelProtocols();
    const protocolBaseURLs: Partial<Record<ModelApiProtocol, string>> =
      provider.protocolBaseURLs ?? {};
    vendor.channels.push({
      providerId: provider.id,
      name: provider.name,
      runnable: models.length > 0 && runnableProtocols.length > 0,
      defaultOfferingId,
      defaultProtocol: getDefaultModelProtocol(provider),
      runnableProtocols,
      protocolBaseURLs,
      models,
    });
  }
  // 千问是手工补充的渠道，目录中排在末尾，选择厂商时与百炼并排展示。
  const result = [...vendors.values()];
  const alibaba = result.findIndex((vendor) => vendor.vendorId === 'alibaba');
  const qwen = vendors.get('qwen');
  if (qwen && alibaba >= 0) {
    result.splice(result.indexOf(qwen), 1);
    result.splice(alibaba + 1, 0, qwen);
  }
  return result;
}
