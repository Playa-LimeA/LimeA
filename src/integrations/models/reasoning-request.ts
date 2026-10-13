import type { ModelBinding, ModelFactoryDependencies } from './model-factory.ts';

type ModelFetch = NonNullable<ModelFactoryDependencies['fetch']>;

/** 仅编码业务层已确认属于当前模型的目录档位，保留已有适配器运行策略。 */
export function withModelReasoningEffort(
  binding: ModelBinding,
  providerId: string,
  level: string,
): ModelBinding {
  const key =
    binding.protocol === 'anthropic-messages'
      ? 'anthropic'
      : binding.protocol === 'openai-responses'
        ? 'openai'
        : providerId;
  const options =
    binding.protocol === 'anthropic-messages'
      ? level === 'none'
        ? { thinking: { type: 'disabled' } }
        : { effort: level }
      : {
          reasoningEffort: level,
          // 目录确认兼容模型的推理能力，不能让 SDK 的名称识别丢弃强度。
          ...(binding.protocol === 'openai-responses'
            ? { reasoningSummary: null, forceReasoning: true }
            : {}),
        };
  return {
    ...binding,
    providerOptions: {
      ...binding.providerOptions,
      [key]: { ...binding.providerOptions?.[key], ...options },
    },
  };
}

/** 业务层已校验的推理映射补入 SDK 编码结果；不改 URL、认证、消息和响应解析。 */
export function withReasoningRequestPatch(
  patch: Record<string, unknown>,
  fetch: ModelFetch = globalThis.fetch,
): ModelFetch {
  const captured = structuredClone(patch);
  return (url, init) => {
    if (init?.method !== 'POST' || typeof init.body !== 'string')
      throw new Error('invalid-reasoning-request');
    const body = JSON.parse(init.body) as Record<string, unknown>;
    for (const [key, value] of Object.entries(captured)) {
      // 只合并 effort，保留 SDK 管理的 output_config 与 reasoning 中其他字段。
      body[key] =
        (key === 'output_config' || key === 'reasoning') &&
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        body[key] !== null &&
        typeof body[key] === 'object' &&
        !Array.isArray(body[key])
          ? { ...(body[key] as Record<string, unknown>), ...value }
          : value;
    }
    return fetch(url, { ...init, body: JSON.stringify(body) });
  };
}
