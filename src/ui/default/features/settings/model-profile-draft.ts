import type {
  ChatModelOption,
  ModelApiProtocol,
  ModelProfileModel,
  ModelServiceChannel,
  ModelServiceProfile,
} from '../../../../shared/contracts/chat.ts';
import { modelMetadataSchema } from '../../../../shared/models/model-metadata.ts';

export interface ModelProfileDraft {
  name: string;
  protocol: ModelApiProtocol;
  defaultOfferingId: string;
  models: ModelProfileModel[];
  apiKey: string;
  baseURL: string;
}

export type ProfileDraftIssue =
  | { code: 'models-required' }
  | { code: 'invalid-model-parameters'; offeringId: string }
  | { code: 'output-limit-exceeded'; offeringId: string }
  | { code: 'api-key-required' };

/** 新建档案取渠道默认协议与预设地址；编辑档案沿用已保存值，密钥始终留空。 */
export function createProfileDraft(
  channel: ModelServiceChannel,
  profile: ModelServiceProfile | undefined,
): ModelProfileDraft {
  const initialOfferingId = channel.defaultOfferingId ?? '';
  const protocol = profile?.protocol ?? channel.defaultProtocol;
  return {
    name: profile?.name ?? channel.name,
    protocol,
    apiKey: '',
    baseURL: profile?.baseURL ?? channel.protocolBaseURLs[protocol] ?? '',
    defaultOfferingId: profile?.defaultOfferingId ?? initialOfferingId,
    models:
      profile?.models ??
      (initialOfferingId ? [{ offeringId: initialOfferingId, settings: {} }] : []),
  };
}

/** 切换协议时，空地址或仍是某个协议预设的地址改填新协议预设；自定义地址保持不变。 */
export function switchDraftProtocol(
  draft: ModelProfileDraft,
  channel: ModelServiceChannel,
  protocol: ModelApiProtocol,
): ModelProfileDraft {
  const currentURL = draft.baseURL.trim().replace(/\/+$/, '');
  const isPreset = Object.values(channel.protocolBaseURLs).some(
    (value) => value.replace(/\/+$/, '') === currentURL,
  );
  return {
    ...draft,
    protocol,
    baseURL: !currentURL || isPreset ? (channel.protocolBaseURLs[protocol] ?? '') : draft.baseURL,
  };
}

/** 更新模型清单；默认模型被移除时改用清单第一个。 */
export function replaceDraftModels(
  draft: ModelProfileDraft,
  models: ModelProfileModel[],
): ModelProfileDraft {
  return {
    ...draft,
    models,
    defaultOfferingId: models.some((model) => model.offeringId === draft.defaultOfferingId)
      ? draft.defaultOfferingId
      : (models[0]?.offeringId ?? ''),
  };
}

/** 按目录顺序排列清单，目录外的模型排在最后。 */
export function orderProfileModels(
  models: ModelProfileModel[],
  catalog: ChatModelOption[],
): ModelProfileModel[] {
  const order = new Map(catalog.map((model, index) => [model.offeringId, index]));
  return models.toSorted(
    (left, right) =>
      (order.get(left.offeringId) ?? catalog.length) -
      (order.get(right.offeringId) ?? catalog.length),
  );
}

/** 保存前的本地校验，按用户最需要先处理的问题返回第一项。 */
export function validateProfileDraft(
  draft: ModelProfileDraft,
  channel: ModelServiceChannel,
  hasSavedKey: boolean,
): ProfileDraftIssue | null {
  if (
    !draft.models.length ||
    !draft.models.some((model) => model.offeringId === draft.defaultOfferingId)
  )
    return { code: 'models-required' };
  const invalidModel = draft.models.find(
    ({ settings, metadata }) =>
      (settings.maxOutputTokens !== undefined &&
        (!Number.isSafeInteger(settings.maxOutputTokens) || settings.maxOutputTokens <= 0)) ||
      (settings.temperature !== undefined &&
        (!Number.isFinite(settings.temperature) ||
          settings.temperature < 0 ||
          settings.temperature > 2)) ||
      (metadata !== undefined && !modelMetadataSchema.safeParse(metadata).success),
  );
  if (invalidModel)
    return { code: 'invalid-model-parameters', offeringId: invalidModel.offeringId };
  const outputLimitModel = draft.models.find((selected) => {
    const limit = channel.models.find(
      (candidate) => candidate.offeringId === selected.offeringId,
    )?.maxOutputTokens;
    return (
      selected.settings.maxOutputTokens !== undefined &&
      limit != null &&
      selected.settings.maxOutputTokens > limit
    );
  });
  if (outputLimitModel)
    return { code: 'output-limit-exceeded', offeringId: outputLimitModel.offeringId };
  if (!draft.apiKey.trim() && !hasSavedKey) return { code: 'api-key-required' };
  return null;
}

/** 按协议拼出实际请求地址；地址不是可用的 http(s) 根地址时返回空字符串。 */
export function endpointPreview(baseURL: string, protocol: ModelApiProtocol): string {
  const url = parseEndpoint(baseURL);
  if (!url) return '';
  const path =
    protocol === 'anthropic'
      ? '/messages'
      : protocol === 'responses'
        ? '/responses'
        : '/chat/completions';
  return url.href.replace(/\/+$/, '') + path;
}

/** 列表只展示主机名；无法解析时原样返回。 */
export function endpointHost(baseURL: string): string {
  return parseEndpoint(baseURL)?.host ?? baseURL;
}

function parseEndpoint(baseURL: string): URL | null {
  if (!baseURL.trim()) return null;
  try {
    const url = new URL(baseURL.trim());
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

/** 目录名优先；目录已不收录时去掉渠道前缀，显示调用标识。 */
export function modelDisplayName(
  offeringId: string,
  providerId: string,
  catalogModel: ChatModelOption | undefined,
): string {
  if (catalogModel) return catalogModel.modelName;
  const prefix = providerId + '/';
  return offeringId.startsWith(prefix) ? offeringId.slice(prefix.length) : offeringId;
}
