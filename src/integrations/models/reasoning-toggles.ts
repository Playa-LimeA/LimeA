import type { ModelOffering, ProviderDefinition } from './catalog.ts';
// 独立模型构建入口不依赖应用契约；只返回可序列化的协议字段，应用层校验结构兼容。
type ModelApiProtocol = keyof NonNullable<ProviderDefinition['protocolBaseURLs']>;
type ReasoningPatch = {
  thinking?: { type: 'enabled' | 'adaptive' | 'disabled' };
  reasoning?: { effort: string };
  enable_thinking?: boolean;
  chat_template_kwargs?: { enable_thinking: boolean };
};
interface ModelReasoningToggle {
  defaultLevel: 'on' | 'off';
  on: ReasoningPatch;
  off: ReasoningPatch;
  customEndpointRequired?: string;
}
interface ReasoningView {
  reasoningSupport: ModelOffering['capabilities']['reasoning']['supported'];
  reasoningEfforts: string[];
  reasoningEffortsByProtocol?: Partial<Record<ModelApiProtocol, string[]>>;
  reasoningForms: ModelOffering['capabilities']['reasoning']['forms'];
  reasoningCanDisable: ModelOffering['capabilities']['reasoning']['canDisable'];
  reasoningToggles: Partial<Record<ModelApiProtocol, ModelReasoningToggle>>;
}

const pair = (
  on: ReasoningPatch,
  off: ReasoningPatch,
  defaultLevel: 'on' | 'off' = 'on',
): ModelReasoningToggle => ({ on, off, defaultLevel });
const thinking = (type: 'enabled' | 'adaptive' = 'enabled', defaultLevel: 'on' | 'off' = 'on') =>
  pair({ thinking: { type } }, { thinking: { type: 'disabled' } }, defaultLevel);
const effort = (off = 'none', defaultLevel: 'on' | 'off' = 'on') =>
  pair({ reasoning: { effort: 'high' } }, { reasoning: { effort: off } }, defaultLevel);
const booleanThinking = (defaultLevel: 'on' | 'off' = 'on') =>
  pair({ enable_thinking: true }, { enable_thinking: false }, defaultLevel);

/** 必要厂商参数适配；事实仍以目录为底座，只收紧官方明确不能关闭的例外。 */
export function getCatalogReasoning(
  offering: ModelOffering,
  provider: ProviderDefinition,
): ReasoningView {
  const reasoning = offering.capabilities.reasoning;
  const minimaxForced =
    provider.vendor === 'minimax' &&
    (/^MiniMax-M2(?:[.-]|$)/i.test(offering.apiModelId) ||
      /^MiniMax-M3\.1-Flash-Preview$/i.test(offering.apiModelId));
  const canDisable = minimaxForced ? 'no' : reasoning.canDisable;
  // 模型本身有可调档位时，固定档位的开关映射会盖掉用户选择，不能再用。
  const selectableEfforts =
    reasoning.forms.includes('effort') && (reasoning.efforts?.length ?? 0) > 0;
  const toggles: ReasoningView['reasoningToggles'] = {};
  if (
    reasoning.supported === 'supported' &&
    canDisable === 'yes' &&
    reasoning.forms.includes('toggle')
  ) {
    for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
      if (!provider.protocolBaseURLs?.[protocol]) continue;
      const toggle = toggleFor(offering.apiModelId, provider.vendor, protocol);
      if (selectableEfforts && toggle && 'reasoning' in toggle.on) continue;
      if (toggle && provider.vendor === 'google')
        toggle.customEndpointRequired = provider.protocolBaseURLs[protocol]!;
      if (toggle) toggles[protocol] = toggle;
    }
  }
  return {
    reasoningSupport: reasoning.supported,
    reasoningEfforts: [...(reasoning.efforts ?? [])],
    // Meta Messages 的 output_config.effort 只接受这四档。
    ...(provider.id === 'meta'
      ? {
          reasoningEffortsByProtocol: {
            anthropic: (reasoning.efforts ?? []).filter((level) =>
              ['low', 'medium', 'high', 'xhigh'].includes(level),
            ),
          },
        }
      : {}),
    reasoningForms: [...reasoning.forms],
    reasoningCanDisable: canDisable,
    reasoningToggles: toggles,
  };
}

function toggleFor(
  modelId: string,
  vendor: string,
  protocol: ModelApiProtocol,
): ModelReasoningToggle | undefined {
  if (vendor === 'minimax') {
    if (/^MiniMax-M3$/i.test(modelId)) {
      // 三个端点的控制字段与缺省值不同；不能把 Chat 的 thinking 塞到 Responses。
      return protocol === 'responses'
        ? effort('none', 'off')
        : thinking('adaptive', protocol === 'anthropic' ? 'off' : 'on');
    }
    if (/^DeepSeek-Flash$/i.test(modelId)) {
      // 官方模型参数矩阵：托管在 MiniMax 上的 DeepSeek-Flash thinking 取 adaptive / disabled，默认开启。
      // Responses 只能靠 effort=none 关闭，而该模型有可选档位，开关映射会被丢弃，这里不提供。
      return protocol === 'responses' ? undefined : thinking('adaptive', 'on');
    }
    return undefined;
  }
  if (vendor === 'xiaomi' || vendor === 'glm' || vendor === 'kimi') {
    return protocol === 'responses' ? effort() : thinking();
  }
  if (vendor === 'bytedance') {
    // Ark 的 Responses 用 minimal 关闭；托管 MiniMax 的 Chat/Anthropic 保留 adaptive。
    return protocol === 'responses'
      ? effort('minimal')
      : thinking(/(?:^|\/)minimax-m3$/i.test(modelId) ? 'adaptive' : 'enabled');
  }
  if (vendor === 'alibaba' || vendor === 'qwen') {
    if (protocol === 'responses') return effort();
    if (protocol === 'anthropic') return thinking();
    // 千问与百炼 Chat 通过 enable_thinking；旧版 Qwen 别名及 omni/vl 缺省关闭。
    const defaultLevel = /^qwen(?:-(?:flash|plus|turbo)|3-(?:omni-flash|vl-plus))$/i.test(modelId)
      ? 'off'
      : 'on';
    return booleanThinking(defaultLevel);
  }
  if (vendor === 'google' && protocol === 'chat-completions' && /^gemma-4-/i.test(modelId)) {
    // Gemma 自托管 OpenAI 兼容服务的模板参数，不改写用户消息或插入控制提示词。
    return pair(
      { chat_template_kwargs: { enable_thinking: true } },
      { chat_template_kwargs: { enable_thinking: false } },
    );
  }
  return undefined;
}
