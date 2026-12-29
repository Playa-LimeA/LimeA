import { createHash, randomUUID } from 'node:crypto';
import { canAttemptNativeWebSearch } from '../../shared/models/native-web-search.ts';
import {
  isPluginModelId,
  type PluginDynamicModelInfo,
} from '../../shared/contracts/plugin-model-providers.ts';
import { withResponsesReasoning } from './responses-reasoning.ts';
import { withMinimaxToolSchemas } from './minimax-tool-schema.ts';
import {
  createOpenAICompatible,
  type OpenAICompatibleProviderSettings,
} from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import {
  CAPABILITY_PATHS,
  getModel,
  getOffering,
  getProvider,
  readCapability,
  resolveModel,
  type AdapterCapabilities,
  type CapabilityPath,
  type ResolvedModel,
} from '@limea/model-catalog';
import type { CallSettings, LanguageModel, streamText, ToolSet } from 'ai';
import { z } from 'zod';
import { MODEL_API_PROTOCOLS, type ModelApiProtocol } from './supported-providers.ts';

export type ModelCallSettings = Pick<CallSettings, 'maxOutputTokens' | 'temperature'>;

export interface ModelConnection {
  offeringId: string;
  apiKey: string;
  /** 旧连接缺省使用 Chat Completions；不能按渠道猜测后切换协议。 */
  protocol?: ModelApiProtocol;
  baseURL?: string;
  settings?: ModelCallSettings;
  /** 只有用户明确开启才注册托管联网搜索。 */
  nativeWebSearch?: boolean;
  imageInputEnabled?: boolean;
  userDisabled?: readonly CapabilityPath[];
  /** 仅由宿主从已校验的插件模型渠道注入；用于放宽本机回环动态模型的静态目录查表。 */
  dynamicModel?: PluginDynamicModelInfo;
}

export interface ModelFactoryDependencies {
  fetch?: OpenAICompatibleProviderSettings['fetch'];
  /** 宿主会话标识只参与 OpenCode 官方端点的路由摘要，不写进档案、消息或请求正文。 */
  sessionId?: string;
  /**
   * 提示缓存总开关。默认关闭：官方接口实测净输入成本下降前不改变请求。
   * 开启后仍只对官方 Anthropic 渠道的目录地址生效，见 docs/models/prompt-caching-design.md。
   */
  promptCache?: boolean;
}

export interface ModelBinding {
  model: LanguageModel;
  resolved: ResolvedModel;
  settings: ModelCallSettings;
  protocol: 'openai-chat-completions' | 'anthropic-messages' | 'openai-responses';
  /** 由接入层固定的运行策略，不来自用户参数映射。 */
  providerOptions?: NonNullable<Parameters<typeof streamText>[0]['providerOptions']>;
  /** 由供应商托管执行；仅在用户明确开启且当前协议有对应工具格式时提供。 */
  hostedTools?: ToolSet;
  /** 接入层判定可放置的提示缓存断点；驱动只按此声明加标记。 */
  promptCache?: 'anthropic-breakpoints';
}

export type ModelConfigurationErrorCode =
  | 'invalid-config'
  | 'unknown-offering'
  | 'unavailable-provider'
  | 'unavailable-protocol'
  | 'unavailable-model'
  | 'output-limit-exceeded';

export class ModelConfigurationError extends Error {
  readonly code: ModelConfigurationErrorCode;
  readonly fields: readonly string[];
  constructor(code: ModelConfigurationErrorCode, message: string, fields: readonly string[]) {
    super(message);
    this.code = code;
    this.fields = fields;
    this.name = 'ModelConfigurationError';
  }
}

const dynamicModelSchema = z
  .object({
    offeringId: z.string().trim().min(1).max(256),
    providerId: z.string().trim().min(1).max(128),
    apiModelId: z.string().trim().min(1).max(256),
    displayName: z.string().trim().min(1).max(128),
    ownedBy: z.string().trim().max(64).optional(),
    contextWindow: z.number().int().positive().nullable(),
    maxOutputTokens: z.number().int().positive().nullable(),
    imageInput: z.boolean(),
    reasoning: z
      .object({
        supported: z.boolean(),
        efforts: z.array(z.string().trim().min(1).max(32)),
        canDisable: z.boolean().nullable(),
      })
      .strict(),
  })
  .strict();

const connectionSchema = z
  .object({
    offeringId: z.string().trim().min(1),
    apiKey: z
      .string()
      .trim()
      .min(1)
      .regex(/^[\x21-\x7e]+$/),
    protocol: z.enum(MODEL_API_PROTOCOLS).default('chat-completions'),
    baseURL: z.string().trim().url().optional(),
    settings: z
      .object({
        maxOutputTokens: z.number().int().positive().optional(),
        temperature: z.number().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
    nativeWebSearch: z.boolean().optional(),
    imageInputEnabled: z.boolean().optional(),
    userDisabled: z.array(z.enum(CAPABILITY_PATHS)).optional(),
    dynamicModel: dynamicModelSchema.optional(),
  })
  .strict();

// 只声明当前接通的协议能力；其他路径由目录解析器保持为 unknown。
// 搜索工具的显式用户选择与实际服务端支持分开处理，不因目录声明支持而自动启用。
const adapterCapabilities = {
  streaming: 'supported',
  'tools.calling': 'supported',
  'tools.choice.auto': 'supported',
  'tools.choice.required': 'supported',
  'tools.choice.none': 'supported',
  'tools.choice.specific': 'supported',
  'reasoning.supported': 'supported',
  'structuredOutput.jsonSchema': 'unsupported',
  'hostedTools.webSearch': 'unsupported',
  'hostedTools.codeExecution': 'unsupported',
} as const satisfies AdapterCapabilities;

function normalizeBaseURL(value: string | undefined): string {
  if (value === undefined) {
    throw new ModelConfigurationError('invalid-config', '当前渠道缺少接口地址', ['baseURL']);
  }
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ModelConfigurationError(
      'invalid-config',
      '接口地址需为 HTTP 或 HTTPS 根路径，凭据通过密钥字段传入',
      ['baseURL'],
    );
  }
  return url.href.replace(/\/+$/, '');
}

function normalizeLoopbackBaseURL(value: string | undefined): string {
  if (typeof value === 'string' && (value.includes('?') || value.includes('#'))) {
    throw new ModelConfigurationError('invalid-config', '接口地址不能包含查询参数或片段', [
      'baseURL',
    ]);
  }
  const normalized = normalizeBaseURL(value);
  const url = new URL(normalized);
  if (url.protocol !== 'http:' || (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')) {
    throw new ModelConfigurationError(
      'invalid-config',
      '插件动态模型仅允许连接本机回环 HTTP 网关',
      ['baseURL'],
    );
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

function createDynamicResolvedModel(
  dynamicModel: PluginDynamicModelInfo,
  userDisabled: ReadonlySet<CapabilityPath>,
): ResolvedModel {
  const capability = (
    path: CapabilityPath,
    status: 'supported' | 'unsupported' | 'unknown',
    reason: string,
  ) => {
    if (userDisabled.has(path)) {
      return { status: 'unsupported' as const, reason: '用户已关闭该能力' };
    }
    return { status, reason };
  };
  return {
    offeringId: dynamicModel.offeringId,
    providerId: dynamicModel.providerId,
    modelId: dynamicModel.apiModelId,
    apiModelId: dynamicModel.apiModelId,
    capabilities: {
      streaming: capability('streaming', 'supported', '插件动态网关支持流式输出'),
      'tools.calling': capability('tools.calling', 'supported', '插件动态网关支持工具调用'),
      'tools.choice.auto': capability('tools.choice.auto', 'supported', '协议适配器支持'),
      'tools.choice.required': capability('tools.choice.required', 'supported', '协议适配器支持'),
      'tools.choice.none': capability('tools.choice.none', 'unknown', '网关渠道未核验 none 约束'),
      'tools.choice.specific': capability('tools.choice.specific', 'supported', '协议适配器支持'),
      'reasoning.supported': capability(
        'reasoning.supported',
        dynamicModel.reasoning.supported ? 'supported' : 'unsupported',
        dynamicModel.reasoning.supported ? '网关声明支持推理' : '网关未声明推理能力',
      ),
      'structuredOutput.jsonSchema': capability(
        'structuredOutput.jsonSchema',
        'unsupported',
        '当前未开放结构化输出',
      ),
      'hostedTools.webSearch': capability(
        'hostedTools.webSearch',
        'unsupported',
        '插件动态模型不开放厂商托管联网搜索',
      ),
      'hostedTools.codeExecution': capability(
        'hostedTools.codeExecution',
        'unsupported',
        '当前未开放托管代码执行',
      ),
    },
  } as unknown as ResolvedModel;
}

/** SDK 会覆盖供应商设置中的 User-Agent，在最终发送前标明客户端和不透明的会话标识。 */
function withOpenCodeSession(
  fetch: NonNullable<ModelFactoryDependencies['fetch']>,
  providerId: string,
  sessionId: string = randomUUID(),
): NonNullable<ModelFactoryDependencies['fetch']> {
  const digest = createHash('sha256')
    .update(`limea:${providerId}:`)
    .update(sessionId)
    .digest('hex');
  return (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set('user-agent', 'LimeA');
    headers.set('x-opencode-session', `ses_${digest.slice(0, 32)}`);
    return fetch(input, { ...init, headers });
  };
}

/** 创建单渠道模型及有效能力；配置由调用方注入，创建过程不发送请求。 */
export function createModelBinding(
  input: ModelConnection,
  dependencies: ModelFactoryDependencies = {},
): ModelBinding {
  const parsed = connectionSchema.safeParse(input);
  if (!parsed.success) {
    // 只报告字段路径，避免校验错误携带密钥、地址或整个配置对象。
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'config')),
    ];
    throw new ModelConfigurationError('invalid-config', '模型配置无效，请检查对应字段', fields);
  }
  const config = parsed.data;
  if (config.dynamicModel) {
    if (
      !isPluginModelId(config.offeringId) ||
      config.dynamicModel.offeringId !== config.offeringId
    ) {
      throw new ModelConfigurationError('invalid-config', '动态模型标识不匹配', ['offeringId']);
    }
    const baseURL = normalizeLoopbackBaseURL(config.baseURL);
    const settings: ModelCallSettings = {};
    if (
      config.settings?.temperature !== undefined &&
      !config.userDisabled?.includes('sampling.temperature')
    ) {
      settings.temperature = config.settings.temperature;
    }
    if (config.settings?.maxOutputTokens !== undefined) {
      const limit = config.dynamicModel.maxOutputTokens;
      if (limit !== null && config.settings.maxOutputTokens > limit) {
        throw new ModelConfigurationError(
          'output-limit-exceeded',
          '输出预算超过当前模型记录的输出上限',
          ['settings.maxOutputTokens'],
        );
      }
      settings.maxOutputTokens = config.settings.maxOutputTokens;
    }
    let model: LanguageModel;
    let protocol: ModelBinding['protocol'];
    if (config.protocol === 'anthropic') {
      const anthropicProvider = createAnthropic({
        baseURL,
        apiKey: config.apiKey,
        ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
      });
      model = anthropicProvider.languageModel(config.dynamicModel.apiModelId);
      protocol = 'anthropic-messages';
    } else if (config.protocol === 'responses') {
      const provider = createOpenAI({
        baseURL,
        apiKey: config.apiKey,
        ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
      });
      model = provider.responses(config.dynamicModel.apiModelId);
      protocol = 'openai-responses';
    } else {
      const provider = createOpenAICompatible({
        name: config.dynamicModel.providerId,
        baseURL,
        apiKey: config.apiKey,
        includeUsage: true,
        supportsStructuredOutputs: false,
        ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
      });
      model = provider.chatModel(config.dynamicModel.apiModelId);
      protocol = 'openai-chat-completions';
    }
    const userDisabled = new Set(config.userDisabled ?? []);
    userDisabled.add('hostedTools.webSearch');
    const resolved = createDynamicResolvedModel(
      {
        offeringId: config.dynamicModel.offeringId,
        providerId: config.dynamicModel.providerId,
        apiModelId: config.dynamicModel.apiModelId,
        displayName: config.dynamicModel.displayName,
        ...(config.dynamicModel.ownedBy !== undefined
          ? { ownedBy: config.dynamicModel.ownedBy }
          : {}),
        contextWindow: config.dynamicModel.contextWindow ?? null,
        maxOutputTokens: config.dynamicModel.maxOutputTokens ?? null,
        imageInput: config.dynamicModel.imageInput,
        reasoning: {
          supported: config.dynamicModel.reasoning.supported,
          efforts: [...config.dynamicModel.reasoning.efforts],
          canDisable: config.dynamicModel.reasoning.canDisable ?? null,
        },
      },
      userDisabled,
    );
    return {
      model,
      resolved,
      settings,
      protocol,
      ...(config.protocol === 'responses' ? { providerOptions: { openai: { store: false } } } : {}),
    };
  }
  const offering = getOffering(config.offeringId);
  if (!offering) {
    throw new ModelConfigurationError('unknown-offering', '所选模型已从目录移除，请重新选择模型', [
      'offeringId',
    ]);
  }
  const channel = getProvider(offering.providerId);
  if (!channel) {
    throw new ModelConfigurationError('unavailable-provider', '当前渠道尚未接通模型工厂', [
      'offeringId',
    ]);
  }
  const definition = getModel(offering.modelId);
  if (
    definition?.kind !== 'language' ||
    offering.lifecycle === 'retired' ||
    offering.lifecycle === 'deprecated'
  ) {
    throw new ModelConfigurationError('unavailable-model', '当前调用记录不可用于语言模型', [
      'offeringId',
    ]);
  }
  const settings: ModelCallSettings = {};
  if (
    config.settings?.temperature !== undefined &&
    offering.capabilities.sampling.temperature !== 'unsupported' &&
    !config.userDisabled?.includes('sampling.temperature')
  )
    settings.temperature = config.settings.temperature;
  if (config.settings?.maxOutputTokens !== undefined) {
    const limit = offering.limits.maxOutputTokens;
    if (limit !== null && config.settings.maxOutputTokens > limit) {
      throw new ModelConfigurationError(
        'output-limit-exceeded',
        '输出预算超过当前渠道记录的模型上限',
        ['settings.maxOutputTokens'],
      );
    }
    settings.maxOutputTokens = config.settings.maxOutputTokens;
  }
  const baseURL = normalizeBaseURL(config.baseURL ?? channel.protocolBaseURLs?.[config.protocol]);
  let vendorFetch = dependencies.fetch ?? globalThis.fetch;
  // MiniMax 的工具参数不接受顶层联合 schema，三个协议共用同一处修正。
  if (channel.vendor === 'minimax') vendorFetch = withMinimaxToolSchemas(vendorFetch);
  // Zen 与 Go 各自匹配本渠道的官方地址，跨渠道或自定义地址不附带会话标识。
  if (channel.vendor === 'opencode' && baseURL === channel.protocolBaseURLs?.[config.protocol])
    vendorFetch = withOpenCodeSession(vendorFetch, channel.id, dependencies.sessionId);
  let model: LanguageModel;
  let protocol: ModelBinding['protocol'];
  let responsesProvider: ReturnType<typeof createOpenAI> | undefined;
  let anthropicProvider: ReturnType<typeof createAnthropic> | undefined;
  if (config.protocol === 'anthropic') {
    // 部分官方 Messages 端点使用 Bearer，自定义网关继续用 Anthropic 的 x-api-key。
    const bearerMessages =
      ['meta', 'openrouter', 'siliconflow-cn', '302ai'].includes(channel.id) &&
      baseURL === channel.protocolBaseURLs?.anthropic;
    anthropicProvider = createAnthropic({
      baseURL,
      ...(bearerMessages ? { authToken: config.apiKey } : { apiKey: config.apiKey }),
      fetch: vendorFetch,
    });
    model = anthropicProvider.languageModel(offering.apiModelId);
    protocol = 'anthropic-messages';
  } else if (config.protocol === 'responses') {
    const provider = createOpenAI({
      baseURL,
      apiKey: config.apiKey,
      fetch: ['deepseek', 'minimax'].includes(channel.vendor)
        ? withResponsesReasoning(vendorFetch)
        : vendorFetch,
    });
    responsesProvider = provider;
    model = provider.responses(offering.apiModelId);
    protocol = 'openai-responses';
  } else {
    const provider = createOpenAICompatible({
      name: channel.id,
      baseURL,
      apiKey: config.apiKey,
      includeUsage: true,
      supportsStructuredOutputs: false,
      fetch: vendorFetch,
    });
    model = provider.chatModel(offering.apiModelId);
    protocol = 'openai-chat-completions';
  }
  const canAttemptNativeSearch = canAttemptNativeWebSearch(config.protocol);
  const userDisabled = new Set(config.userDisabled ?? []);
  const nativeSearchEnabled =
    config.nativeWebSearch === true &&
    canAttemptNativeSearch &&
    !userDisabled.has('hostedTools.webSearch');
  if (!nativeSearchEnabled) userDisabled.add('hostedTools.webSearch');
  const resolved = resolveModel({
    offeringId: offering.id,
    adapter: {
      ...adapterCapabilities,
      'hostedTools.webSearch': canAttemptNativeSearch ? 'supported' : 'unsupported',
    },
    ...(userDisabled.size === 0 ? {} : { userDisabled: [...userDisabled] }),
  });
  // 适配器能编码某个参数，不足以证明渠道支持它；保留渠道侧的未知结论。
  for (const capability of CAPABILITY_PATHS) {
    const conclusion = resolved.capabilities[capability];
    if (
      conclusion.status === 'supported' &&
      readCapability(offering.capabilities, capability) === 'unknown'
    ) {
      conclusion.status = 'unknown';
      conclusion.reason = '适配器已实现，但当前渠道缺少该能力的可核验依据';
    }
  }
  // 显式开启表示按协议尝试调用；目录中的服务端能力结论不阻止发送工具。
  const hostedTools = nativeSearchEnabled
    ? config.protocol === 'responses' && responsesProvider
      ? { web_search: responsesProvider.tools.webSearch() }
      : config.protocol === 'anthropic' && anthropicProvider
        ? { web_search: anthropicProvider.tools.webSearch_20250305() }
        : undefined
    : undefined;
  return {
    model,
    resolved,
    settings,
    protocol,
    ...(config.protocol === 'responses' ? { providerOptions: { openai: { store: false } } } : {}),
    ...(hostedTools ? { hostedTools } : {}),
    // 只对官方渠道的目录地址加缓存标记；代理等自定义地址可能拒绝新增字段。
    ...(dependencies.promptCache === true &&
    config.protocol === 'anthropic' &&
    channel.vendor === 'anthropic' &&
    channel.protocolBaseURLs?.anthropic !== undefined &&
    baseURL === normalizeBaseURL(channel.protocolBaseURLs.anthropic)
      ? { promptCache: 'anthropic-breakpoints' as const }
      : {}),
  };
}
