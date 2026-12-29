import type { ChatModelOption } from '../../../shared/contracts/chat.ts';

export type ModelBrand =
  | 'openai'
  | 'claude'
  | 'glm'
  | 'kimi'
  | 'deepseek'
  | 'doubao'
  | 'qwen'
  | 'xiaomi'
  | 'minimax'
  | 'google'
  | 'gemma'
  | 'grok'
  | 'meta'
  | 'mistral'
  | 'cohere'
  | 'yi';

// 沿用 Lobe Icons modelConfig 的家族别名，收紧为名称开头匹配。
// 不按服务商归属猜品牌：百炼、方舟等渠道同时托管多个开发商的模型。
const nameRules: readonly [ModelBrand, RegExp][] = [
  ['deepseek', /^(?:deepseek)(?=$|[-_.\s\d])/i],
  ['glm', /^(?:glm|chatglm|智谱|z[.-]?ai)(?=$|[-_.\s\d])/i],
  ['claude', /^(?:claude)(?=$|[-_.\s\d])/i],
  ['openai', /^(?:gpt|chatgpt|o[1-9]\d*|codex)(?=$|[-_.\s\d])/i],
  ['kimi', /^(?:kimi|moonshot)(?=$|[-_.\s\d])/i],
  ['minimax', /^(?:minimax|abab)(?=$|[-_.\s\d])/i],
  ['xiaomi', /^(?:mimo|xiaomi[-_.\s]+mimo)(?=$|[-_.\s\d])/i],
  ['google', /^(?:gemini|learnlm)(?=$|[-_.\s\d])/i],
  ['gemma', /^(?:gemma)(?=$|[-_.\s\d])/i],
  ['grok', /^(?:grok)(?=$|[-_.\s\d])/i],
  ['doubao', /^(?:doubao|seed|skylark)(?=$|[-_.\s\d])/i],
  ['qwen', /^(?:qwen|qwq|qvq|tongyi)(?=$|[-_.\s\d])/i],
  ['meta', /^(?:llama|meta[-_.\s]+llama|muse[-_.\s]+(?:wonder|spark|ember))(?=$|[-_.\s\d])/i],
  [
    'mistral',
    /^(?:mistral|mixtral|codestral|mathstral|pixtral|ministral|magistral|devstral|voxtral)(?=$|[-_.\s\d])/i,
  ],
  ['cohere', /^(?:command|cohere)(?=$|[-_.\s\d])/i],
  ['yi', /^(?:yi)(?=$|[-_.\s\d])/i],
];

function matchName(value: string): ModelBrand | null {
  // 聚合平台常用 vendor/model 或 route/vendor/model；先看最内层模型，忽略托管平台名。
  for (const segment of value.trim().split('/').reverse()) {
    const match = nameRules.find(([, rule]) => rule.test(segment.trim()));
    if (match) return match[0];
  }
  return null;
}

/** 只决定展示图标；不推断能力、接口协议或调用参数。 */
export function resolveModelBrand(
  model: Pick<ChatModelOption, 'modelId' | 'apiModelId' | 'modelName' | 'modelFamily'>,
): ModelBrand | null {
  // canonical ID 的首段也可能是聚合平台，取模型部分；蒸馏模型名称优先于基础家族。
  const separator = model.modelId.indexOf('/');
  const canonicalName = separator < 0 ? model.modelId : model.modelId.slice(separator + 1);
  return (
    matchName(canonicalName) ??
    matchName(model.modelFamily ?? '') ??
    matchName(model.modelName) ??
    matchName(model.apiModelId)
  );
}
