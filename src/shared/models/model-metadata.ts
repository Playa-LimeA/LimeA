import { z } from 'zod';
import type {
  ChatModelOption,
  ModelCapabilitySupport,
  ModelInputModality,
  ModelJsonObject,
  ModelMetadataOverrides,
  ModelReasoningOverride,
} from '../contracts/chat.ts';

export const inputModalities: ModelInputModality[] = ['text', 'image', 'video', 'audio', 'pdf'];
export const reasoningMappings = [
  'openai-effort',
  'anthropic-adaptive',
  'thinking-type',
  'enable-thinking',
  'custom',
] as const;
const levelSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
  .refine((value) => !['off', '__proto__', 'constructor', 'prototype'].includes(value));
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
// 模型映射只能描述推理字段，不能接管连接、输入、工具及输出预算。
const envelopeKeys = new Set([
  'model',
  'messages',
  'input',
  'instructions',
  'system',
  'tools',
  'tool_choice',
  'toolChoice',
  'stream',
  'apiKey',
  'api_key',
  'baseURL',
  'base_url',
  'headers',
  'authorization',
  'max_tokens',
  'max_output_tokens',
  'max_completion_tokens',
  'maxOutputTokens',
  'temperature',
  'response_format',
]);
// 映射开始参与实际请求后，只接受推理字段，不能绕过 SDK 的会话与工具边界。
const reasoningKeys = new Set([
  'reasoning_effort',
  'reasoning',
  'thinking',
  'enable_thinking',
  'thinking_budget',
  'output_config',
  'chat_template_kwargs',
]);
const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

function isJson(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.length <= 128 && value.every((item) => isJson(item, depth + 1));
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return (
    Object.entries(value).length <= 128 &&
    Object.entries(value).every(([key, item]) => !unsafeKeys.has(key) && isJson(item, depth + 1))
  );
}

const patchSchema = z.custom<ModelJsonObject>((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !isJson(value)) return false;
  return Object.keys(value).every((key) => !envelopeKeys.has(key)) && byteLength(value) <= 8192;
}, 'invalid-reasoning-patch');

/** 运行边界比旧配置保存格式更严格；旧档案仍能读取和编辑，不自动改写。 */
export function isReasoningRequestPatch(patch: ModelJsonObject): boolean {
  return (
    Object.keys(patch).every((key) => reasoningKeys.has(key)) &&
    (!Object.hasOwn(patch, 'chat_template_kwargs') ||
      (patch.chat_template_kwargs !== null &&
        typeof patch.chat_template_kwargs === 'object' &&
        !Array.isArray(patch.chat_template_kwargs) &&
        Object.keys(patch.chat_template_kwargs).every((key) => key === 'enable_thinking') &&
        typeof patch.chat_template_kwargs.enable_thinking === 'boolean')) &&
    (!Object.hasOwn(patch, 'output_config') ||
      (patch.output_config !== null &&
        typeof patch.output_config === 'object' &&
        !Array.isArray(patch.output_config) &&
        Object.keys(patch.output_config).every((key) => key === 'effort')))
  );
}

export const reasoningOverrideSchema = z
  .object({
    protocol: z.enum(['chat-completions', 'anthropic', 'responses']),
    levels: z.array(levelSchema).min(1).max(16),
    defaultLevel: levelSchema,
    allowOff: z.boolean(),
    mapping: z.enum(reasoningMappings),
    patches: z.record(z.string(), patchSchema).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.levels).size !== value.levels.length ||
      !value.levels.includes(value.defaultLevel)
    ) {
      context.addIssue({ code: 'custom', message: 'invalid-reasoning-levels', path: ['levels'] });
    }
    if (
      (value.mapping === 'anthropic-adaptive' && value.protocol !== 'anthropic') ||
      (value.mapping === 'openai-effort' && value.protocol === 'anthropic')
    ) {
      context.addIssue({
        code: 'custom',
        message: 'invalid-reasoning-protocol',
        path: ['mapping'],
      });
    }
    if (value.mapping !== 'custom') {
      if (value.patches !== undefined)
        context.addIssue({ code: 'custom', message: 'invalid-reasoning-patch', path: ['patches'] });
      return;
    }
    const expected = [...value.levels, ...(value.allowOff ? ['off'] : [])];
    if (
      !value.patches ||
      expected.some((level) => !Object.hasOwn(value.patches!, level)) ||
      Object.keys(value.patches).some((level) => !expected.includes(level)) ||
      byteLength(value.patches) > 32768
    ) {
      context.addIssue({ code: 'custom', message: 'invalid-reasoning-patch', path: ['patches'] });
    }
  });

export const modelMetadataSchema = z
  .object({
    contextWindow: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    input: z
      .object({
        text: z.boolean().optional(),
        image: z.boolean().optional(),
        video: z.boolean().optional(),
        audio: z.boolean().optional(),
        pdf: z.boolean().optional(),
      })
      .strict()
      .optional(),
    nativeWebSearch: z.boolean().optional(),
    structuredOutput: z.boolean().optional(),
    reasoning: reasoningOverrideSchema.optional(),
  })
  .strict();

export function normalizeReasoningOverride(
  value: z.infer<typeof reasoningOverrideSchema>,
): ModelReasoningOverride {
  return {
    protocol: value.protocol,
    levels: [...value.levels],
    defaultLevel: value.defaultLevel,
    allowOff: value.allowOff,
    mapping: value.mapping,
    ...(value.patches === undefined ? {} : { patches: structuredClone(value.patches) }),
  };
}

export function normalizeModelMetadata(
  value: z.infer<typeof modelMetadataSchema> | undefined,
): ModelMetadataOverrides | undefined {
  if (!value) return undefined;
  const parsed = modelMetadataSchema.parse(value);
  const result: ModelMetadataOverrides = {};
  if (parsed.contextWindow !== undefined) result.contextWindow = parsed.contextWindow;
  if (parsed.nativeWebSearch !== undefined) result.nativeWebSearch = parsed.nativeWebSearch;
  if (parsed.structuredOutput !== undefined) result.structuredOutput = parsed.structuredOutput;
  if (parsed.reasoning !== undefined)
    result.reasoning = normalizeReasoningOverride(parsed.reasoning);
  const input: ModelMetadataOverrides['input'] = {};
  for (const modality of inputModalities) {
    if (parsed.input?.[modality] !== undefined) input[modality] = parsed.input[modality];
  }
  if (Object.keys(input).length) result.input = input;
  return Object.keys(result).length ? result : undefined;
}

export function effectiveInputSupport(
  model: ChatModelOption,
  metadata: ModelMetadataOverrides | undefined,
  modality: ModelInputModality,
): ModelCapabilitySupport {
  const override = metadata?.input?.[modality];
  // 目录的输入类型是数组；未收录不能据此宣称厂商明确不支持。
  return override === undefined
    ? model.inputModalities.includes(modality)
      ? 'supported'
      : 'unknown'
    : override
      ? 'supported'
      : 'unsupported';
}

/** 百万起显示十进制 M，否则显示 K；截去小数，实际容量保留完整整数。 */
export function formatContextTokens(tokens: number): string {
  return tokens >= 1_000_000
    ? `${Math.floor(tokens / 1_000_000)}M`
    : `${Math.floor(tokens / 1_000)}K`;
}

export function previewReasoningPatch(
  config: ModelReasoningOverride,
  level: string,
  protocol = config.protocol,
): ModelJsonObject | null {
  const parsed = reasoningOverrideSchema.safeParse(config);
  if (
    !parsed.success ||
    config.protocol !== protocol ||
    (!config.levels.includes(level) && !(level === 'off' && config.allowOff))
  )
    return null;
  switch (config.mapping) {
    case 'custom':
      return structuredClone(config.patches![level]!);
    case 'openai-effort':
      return config.protocol === 'responses'
        ? { reasoning: { effort: level === 'off' ? 'none' : level } }
        : { reasoning_effort: level === 'off' ? 'none' : level };
    case 'anthropic-adaptive':
      return level === 'off'
        ? { thinking: { type: 'disabled' } }
        : { thinking: { type: 'adaptive' }, output_config: { effort: level } };
    case 'thinking-type':
      return { thinking: { type: level === 'off' ? 'disabled' : 'enabled' } };
    case 'enable-thinking':
      return { enable_thinking: level !== 'off' };
  }
}
