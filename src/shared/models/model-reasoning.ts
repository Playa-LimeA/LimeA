import type {
  ChatModelOption,
  ModelApiProtocol,
  ModelReasoningOverride,
} from '../contracts/chat.ts';
import { isReasoningRequestPatch, reasoningOverrideSchema } from './model-metadata.ts';

export interface ModelReasoningControls {
  levels: string[];
  defaultLevel?: string;
  toggle?: boolean;
  source: 'catalog' | 'custom';
  status:
    | 'ready'
    | 'unknown'
    | 'unsupported'
    | 'fixed'
    | 'mapping-required'
    | 'protocol-mismatch'
    | 'invalid';
}

/** 组合目录档位、已核实的协议开关和显式映射，不推导未确认的预算或关闭能力。 */
export function getModelReasoningControls(
  model:
    | (Pick<
        ChatModelOption,
        'reasoningSupport' | 'reasoningEfforts' | 'reasoningForms' | 'reasoningCanDisable'
      > &
        Pick<Partial<ChatModelOption>, 'reasoningToggles'>)
    | undefined,
  protocol: ModelApiProtocol,
  override?: ModelReasoningOverride,
  baseURL?: string | null,
): ModelReasoningControls {
  if (model?.reasoningSupport === 'unsupported')
    return { levels: [], source: 'catalog', status: 'unsupported' };
  if (model?.reasoningCanDisable === 'no')
    return { levels: [], source: 'catalog', status: 'fixed' };
  const configuredToggle = model?.reasoningToggles?.[protocol];
  const normalizeURL = (value: string | null | undefined) => value?.trim().replace(/\/+$/, '');
  const toggle =
    configuredToggle?.customEndpointRequired &&
    (!normalizeURL(baseURL) ||
      normalizeURL(baseURL) === normalizeURL(configuredToggle.customEndpointRequired))
      ? undefined
      : configuredToggle;
  if (override) {
    if (!reasoningOverrideSchema.safeParse(override).success)
      return { levels: [], source: 'custom', status: 'invalid' };
    if (override.protocol !== protocol && !toggle)
      return { levels: [], source: 'custom', status: 'protocol-mismatch' };
    if (
      override.mapping === 'custom' &&
      override.protocol === protocol &&
      Object.values(override.patches!).some((patch) => !isReasoningRequestPatch(patch))
    )
      return { levels: [], source: 'custom', status: 'invalid' };
    if (override.protocol === protocol)
      return {
        levels: [...new Set([...override.levels, ...(override.allowOff ? ['off'] : [])])],
        defaultLevel: override.defaultLevel,
        source: 'custom',
        status: 'ready',
      };
  }
  if (toggle)
    return {
      levels: ['on', 'off'],
      defaultLevel: toggle.defaultLevel,
      toggle: true,
      source: 'catalog',
      status: 'ready',
    };
  if (model?.reasoningSupport === 'supported' && !model.reasoningForms.includes('effort'))
    return {
      levels: [],
      source: 'catalog',
      status: model.reasoningForms.length ? 'mapping-required' : 'fixed',
    };
  // Anthropic effort 有明确枚举；其他两个适配器接收厂商原始字符串。
  const allowed = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  const levels =
    model?.reasoningSupport === 'supported'
      ? [
          ...new Set(
            model.reasoningEfforts.filter(
              (level) =>
                /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(level) &&
                !(model.reasoningCanDisable === 'no' && ['none', 'off'].includes(level)) &&
                (protocol !== 'anthropic' || allowed.includes(level)),
            ),
          ),
        ]
      : [];
  return { levels, source: 'catalog', status: levels.length ? 'ready' : 'unknown' };
}

/** 输入框只展示实际可调控件，缺少推理能力和强制思考不占位置。 */
export function isModelReasoningVisible(
  model: Pick<ChatModelOption, 'reasoningSupport' | 'reasoningCanDisable'> | undefined,
  controls: ModelReasoningControls,
): boolean {
  return Boolean(
    model &&
    model.reasoningSupport !== 'unsupported' &&
    model.reasoningCanDisable !== 'no' &&
    (controls.levels.length ||
      controls.status === 'invalid' ||
      controls.status === 'protocol-mismatch'),
  );
}
