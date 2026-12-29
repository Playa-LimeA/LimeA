import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { generateText, tool } from 'ai';
import type { ToolChoice } from 'ai';
import electronPath from 'electron';
import { z } from 'zod';
import {
  CATALOG,
  createModelBinding,
  getOffering,
  getModel,
  getOfferingsOfProvider,
  getProvider,
  listProviders,
  ModelConfigurationError,
} from './index.ts';
import type { ModelConnection } from './index.ts';
import { listModelServices } from '../../application/models/model-service-catalog.ts';
import { getModelReasoningControls } from '../../shared/models/model-reasoning.ts';
import { resolveModelBrand } from '../../ui/default/components/model-brand.ts';
import { withModelReasoningEffort } from './reasoning-request.ts';

const offering = required(
  getOfferingsOfProvider('deepseek').find((record) => record.lifecycle === 'active'),
  '目录需要收录一个可用的 DeepSeek 模型',
);
const connection = { offeringId: offering.id, apiKey: 'test-only-key' };

/** 目录查询返回可选值，用例要求命中后再继续断言；命中值本身可能为 0 等合法 falsy 值。 */
function required<T>(value: T | undefined, message?: string): T {
  assert.ok(value !== undefined, message);
  return value;
}

/** OpenAI 兼容编码下的工具请求体，只读取断言实际检查的字段。 */
interface ToolRequestBody {
  tool_choice: unknown;
  tools: {
    function: { name: string; parameters: { properties: Record<string, { type: string }> } };
  }[];
}

/** 兼容数组的末项一定存在，避免可选链改变断言语义。 */
function last<T>(values: readonly T[]): T {
  return required(values.at(-1));
}

function completionResponse(
  message: Record<string, unknown> = { role: 'assistant', content: '模拟完成' },
  finishReason = 'stop',
) {
  return Response.json({
    id: 'test-completion',
    object: 'chat.completion',
    created: 1,
    model: offering.apiModelId,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
  });
}

test('目录离线读取，创建模型无需网络；实际能力保留未知和未开放状态', () => {
  assert.ok(CATALOG.snapshotVersion);
  assert.ok(listProviders().some((channel) => channel.id === 'deepseek'));
  let requests = 0;
  const binding = createModelBinding(connection, {
    fetch: async () => {
      requests += 1;
      throw new Error('不应请求');
    },
  });
  assert.equal(requests, 0);
  const bound = binding.model;
  assert.ok(typeof bound === 'object', '绑定返回具体语言模型实例');
  assert.equal(bound.modelId, offering.apiModelId);
  assert.equal(bound.specificationVersion, 'v4');
  const resolvedProvider = binding.resolved.provider;
  assert.ok(resolvedProvider);
  assert.equal(resolvedProvider.id, 'deepseek');
  assert.equal(binding.resolved.capabilities['tools.calling'].status, 'supported');
  assert.equal(binding.resolved.capabilities['tools.choice.none'].status, 'unknown');
  assert.equal(binding.resolved.capabilities['tools.parallel'].status, 'unknown');
  assert.equal(binding.resolved.capabilities['structuredOutput.jsonSchema'].status, 'unsupported');
  assert.equal(last(binding.resolved.capabilities['tools.calling'].layers).layer, 'adapter');
  const disabled = createModelBinding({ ...connection, userDisabled: ['tools.calling'] });
  assert.equal(disabled.resolved.capabilities['tools.calling'].status, 'unsupported');
  assert.equal(binding.resolved.capabilities['tools.calling'].status, 'supported');
});

test('渠道协议默认值和实际可调用范围分开，模型摘要直接取当前调用记录', () => {
  const vendors = listModelServices();
  const channels = vendors.flatMap((vendor) => vendor.channels);
  assert.equal(channels.length, listProviders().length);
  let visionModels = 0;
  for (const channel of channels) {
    const provider = required(getProvider(channel.providerId));
    assert.equal(
      channel.defaultProtocol,
      provider.aggregator
        ? 'chat-completions'
        : provider.vendor === 'anthropic'
          ? 'anthropic'
          : provider.protocolBaseURLs?.responses
            ? 'responses'
            : 'chat-completions',
      '聚合平台用 Chat，Anthropic 用 Messages，其余优先 Responses，缺失时回落 Chat',
    );
    assert.deepEqual(channel.runnableProtocols, ['chat-completions', 'anthropic', 'responses']);
    assert.equal(
      channel.runnable,
      channel.models.length > 0 && channel.runnableProtocols.length > 0,
    );
    for (const model of channel.models) {
      const source = required(getOffering(model.offeringId));
      const definition = required(getModel(source.modelId));
      assert.equal(model.modelFamily, definition.family);
      assert.equal(model.contextWindow, source.limits.contextWindow);
      assert.equal(model.maxOutputTokens, source.limits.maxOutputTokens);
      assert.equal(model.supportsVision, source.capabilities.input.includes('image'));
      assert.deepEqual(model.inputModalities, source.capabilities.input);
      assert.notEqual(
        model.inputModalities,
        source.capabilities.input,
        '可编辑视图不能共享目录输入数组',
      );
      assert.equal(model.nativeWebSearch, source.capabilities.hostedTools.webSearch);
      assert.equal(model.structuredOutput, source.capabilities.structuredOutput.jsonSchema);
      assert.equal(model.reasoningSupport, source.capabilities.reasoning.supported);
      assert.deepEqual(model.reasoningEfforts, source.capabilities.reasoning.efforts ?? []);
      assert.deepEqual(model.reasoningForms, source.capabilities.reasoning.forms);
      assert.notEqual(model.reasoningForms, source.capabilities.reasoning.forms);
      if (model.reasoningCanDisable !== source.capabilities.reasoning.canDisable) {
        assert.equal(provider.vendor, 'minimax');
        assert.equal(model.reasoningCanDisable, 'no', '接入层只允许收紧已核实的关闭能力');
      }
      assert.equal(model.temperatureSupport, source.capabilities.sampling.temperature);
      if (model.supportsVision) visionModels += 1;
    }
  }
  assert.ok(channels.some((channel) => channel.defaultProtocol === 'anthropic'));
  assert.ok(visionModels > 0);
});

test('模型图标按模型来源匹配，聚合渠道不会冒用托管平台或基础模型图标', () => {
  const channels = listModelServices().flatMap((vendor) => vendor.channels);
  const volcano = required(
    channels.find((channel) => channel.providerId === 'volcengine-agent-plan'),
  );
  const brands = new Set(volcano.models.map(resolveModelBrand));
  assert.deepEqual(brands, new Set(['deepseek', 'doubao', 'glm', 'kimi', 'minimax']));
  const alibaba = required(channels.find((channel) => channel.providerId === 'alibaba-cn'));
  const hosted = required(
    alibaba.models.find((model) => model.apiModelId === 'deepseek-v4.1-flash'),
  );
  assert.equal(
    hosted.modelFamily,
    'deepseek-flash',
    '上游把托管 DeepSeek 的家族标为 deepseek-flash',
  );
  assert.equal(resolveModelBrand(hosted), 'deepseek', '聚合渠道上的第三方模型应保留原厂品牌');
  const tongyi = required(
    alibaba.models.find((model) => model.apiModelId === 'tongyi-intent-detect-v3'),
  );
  assert.equal(resolveModelBrand(tongyi), 'qwen', 'Tongyi 不能被家族字段里的 yi 误归为零一万物');
  assert.ok(
    channels
      .flatMap((channel) => channel.models)
      .every((model) => resolveModelBrand(model) !== null),
    '当前目录中的所有可选语言模型都应有对应图标',
  );
});

test('新目录已排除的调用无法选用或创建请求，不按模型名回退到其他渠道', () => {
  const available = listModelServices()
    .flatMap((vendor) => vendor.channels)
    .flatMap((channel) => channel.models);
  for (const id of [
    'alibaba/qwen3-vl-235b-a22b',
    'alibaba/qwen3-vl-30b-a3b',
    'alibaba-cn/qwen3-vl-235b-a22b',
    'alibaba-cn/qwen3-vl-30b-a3b',
  ]) {
    assert.equal(getOffering(id), undefined);
    assert.equal(
      available.some((model) => model.offeringId === id),
      false,
    );
    assert.throws(
      () =>
        createModelBinding(
          { offeringId: id, apiKey: 'removed-test-only' },
          {
            fetch: async () => {
              assert.fail('已移除的模型不得发请求');
            },
          },
        ),
      { code: 'unknown-offering' },
    );
  }
});

test('温度参数跟随渠道能力和显式关闭，创建绑定不修改目录或传入设置', () => {
  const settings = { maxOutputTokens: 128, temperature: 0.6 };
  assert.equal(createModelBinding({ ...connection, settings }).settings.temperature, 0.6);
  assert.equal(
    createModelBinding({ ...connection, settings, userDisabled: ['sampling.temperature'] }).settings
      .temperature,
    undefined,
  );
  const record = required(
    getOfferingsOfProvider('anthropic').find((entry) => entry.apiModelId === 'claude-fable-5-1'),
  );
  const binding = createModelBinding({
    offeringId: record.id,
    apiKey: 'temperature-test-only',
    protocol: 'anthropic',
    settings,
  });
  assert.equal(binding.settings.temperature, undefined);
  assert.equal(binding.resolved.capabilities['sampling.temperature'].status, 'unsupported');
  assert.equal(settings.temperature, 0.6);
  assert.equal(record.capabilities.sampling.temperature, 'unsupported');
});

test('模型图标识别聚合路径、大小写和家族信息，无法识别的别名使用通用图标', () => {
  const model = (overrides: Record<string, unknown> = {}) => ({
    modelId: 'aggregator/private-deployment',
    apiModelId: 'private-deployment',
    modelName: 'Private deployment',
    modelFamily: null,
    ...overrides,
  });
  for (const [apiModelId, brand] of [
    ['openrouter/anthropic/claude-sonnet-4', 'claude'],
    ['route/z-ai/GLM-5.3:free', 'glm'],
    ['google/gemma-4-31b-it', 'gemma'],
    ['moonshotai/Kimi-K3', 'kimi'],
    ['meta-llama/Llama-4-Maverick', 'meta'],
    ['mistralai/magistral-medium-latest', 'mistral'],
    ['cohere/command-r-plus', 'cohere'],
    ['Qwen3.6-Plus', 'qwen'],
    ['o3', 'openai'],
  ])
    assert.equal(resolveModelBrand(model({ apiModelId })), brand, apiModelId);
  assert.equal(resolveModelBrand(model({ modelFamily: 'glm-flash', apiModelId: 'custom' })), 'glm');
  assert.equal(
    resolveModelBrand(model({ modelFamily: 'gemini-pro', apiModelId: 'qwen-alias' })),
    'google',
    '目录家族优先于调用别名',
  );
  assert.equal(resolveModelBrand(model({ modelName: 'Xiaomi MiMo Pro' })), 'xiaomi');
  for (const apiModelId of [
    'unknown-model',
    'not-gpt-4',
    'qwenish',
    'myglm-5',
    'ep-202610111234',
  ]) {
    assert.equal(
      resolveModelBrand(model({ apiModelId })),
      null,
      '不能因任意子串或方舟端点 ID 猜品牌',
    );
  }
});

test('渠道模型按发布日期从新到旧排列，日期相同或未知时保持目录原顺序', () => {
  let datedModels = 0;
  for (const channel of listModelServices().flatMap((vendor) => vendor.channels)) {
    const source = getOfferingsOfProvider(channel.providerId).filter(
      (offering) =>
        !['retired', 'deprecated'].includes(offering.lifecycle) &&
        getModel(offering.modelId)?.kind === 'language',
    );
    const sourceOrder = new Map(source.map((offering, index) => [offering.id, index]));
    assert.deepEqual(
      new Set(channel.models.map((model) => model.offeringId)),
      new Set(sourceOrder.keys()),
      '排序不能漏掉可选模型',
    );
    let previousDate = Number.POSITIVE_INFINITY;
    let previousIndex = -1;
    for (const model of channel.models) {
      const rawDate = required(getModel(model.modelId)).releasedAt;
      const timestamp = rawDate ? Date.parse(rawDate) : Number.NaN;
      const date = Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
      const index = required(sourceOrder.get(model.offeringId));
      assert.ok(
        date <= previousDate,
        `新模型应排在旧模型和未知日期之前：${channel.providerId}/${model.apiModelId}`,
      );
      if (date === previousDate)
        assert.ok(index > previousIndex, `相同日期应保持目录原顺序：${channel.providerId}`);
      if (Number.isFinite(timestamp)) datedModels += 1;
      previousDate = date;
      previousIndex = index;
    }
  }
  assert.ok(datedModels > 0);
});

test('新档案默认选择发布时间最新的 active 模型', () => {
  const channels = listModelServices().flatMap((vendor) => vendor.channels);
  for (const channel of channels) {
    const activeModels = channel.models.filter(
      (model) => getOffering(model.offeringId)?.lifecycle === 'active',
    );
    const eligible = channel.models.flatMap((model) => {
      const offering = getOffering(model.offeringId);
      const definition = getModel(model.modelId);
      const releasedAt = definition?.releasedAt ? Date.parse(definition.releasedAt) : Number.NaN;
      return offering?.lifecycle === 'active' && Number.isFinite(releasedAt)
        ? [{ model, releasedAt }]
        : [];
    });
    if (eligible.length === 0) {
      assert.equal(
        channel.defaultOfferingId,
        activeModels[0]?.offeringId ?? null,
        `缺少发布时间时按目录顺序回退，且不自动选 preview：${channel.providerId}`,
      );
      continue;
    }
    const newestRelease = Math.max(...eligible.map((candidate) => candidate.releasedAt));
    const selected = channel.models.find((model) => model.offeringId === channel.defaultOfferingId);
    assert.ok(selected, `渠道必须为新档案提供默认模型：${channel.providerId}`);
    const selectedDefinition = required(getModel(selected.modelId));
    assert.ok(selectedDefinition.releasedAt);
    assert.equal(
      Date.parse(selectedDefinition.releasedAt),
      newestRelease,
      `默认项应为该渠道最新 active 模型：${channel.providerId}`,
    );
  }
});

test('各渠道只投影目录已收录且明确匹配协议的接口地址', () => {
  const channels = listModelServices().flatMap((vendor) => vendor.channels);
  for (const provider of listProviders()) {
    const channel = channels.find((candidate) => candidate.providerId === provider.id);
    assert.ok(channel, `渠道不能在协议地址投影中丢失：${provider.id}`);
    assert.deepEqual(
      channel.protocolBaseURLs,
      provider.protocolBaseURLs ?? {},
      'LimeA 直接读取维护包按协议记录的端点',
    );
    assert.ok(channel.protocolBaseURLs, '渠道必须记录协议地址表');
    assert.equal(
      channel.protocolBaseURLs.responses,
      provider.protocolBaseURLs?.responses,
      '未记录的 Responses 地址不能猜测',
    );
    for (const model of channel.models) {
      assert.equal(
        model.defaultBaseURL,
        provider.protocolBaseURLs?.[channel.defaultProtocol] ?? null,
        '模型默认地址只投影渠道默认协议的预设',
      );
    }
  }
  assert.equal(
    required(required(channels.find((channel) => channel.providerId === 'openai')).protocolBaseURLs)
      .anthropic,
    undefined,
  );
  assert.equal(
    required(
      required(channels.find((channel) => channel.providerId === 'anthropic')).protocolBaseURLs,
    ).responses,
    undefined,
  );
  for (const protocol of ['anthropic', 'responses'] as const) {
    assert.equal(
      required(
        required(channels.find((channel) => channel.providerId === 'google')).protocolBaseURLs,
      )[protocol],
      undefined,
    );
  }
  assert.equal(
    required(required(channels.find((channel) => channel.providerId === 'xai')).protocolBaseURLs)
      .anthropic,
    undefined,
  );
});

test('Meta 入口默认使用 Responses，Muse 图标与推理档位随模型和协议生效', () => {
  const vendor = required(listModelServices().find((item) => item.vendorId === 'meta'));
  assert.equal(vendor.name, 'Meta');
  assert.equal(vendor.channels.length, 1);
  const channel = required(vendor.channels[0]);
  assert.equal(channel.defaultProtocol, 'responses');
  assert.equal(channel.defaultOfferingId, 'meta/muse-ember-1.1');
  for (const model of channel.models) {
    assert.equal(resolveModelBrand(model), 'meta');
    assert.deepEqual(getModelReasoningControls(model, 'anthropic').levels, [
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    for (const protocol of ['responses', 'chat-completions'] as const) {
      assert.deepEqual(getModelReasoningControls(model, protocol).levels, model.reasoningEfforts);
    }
  }
});

function protocolResponse(protocol: string, model: string) {
  if (protocol === 'anthropic') {
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '模拟完成' }],
      usage: { input_tokens: 10, output_tokens: 3 },
    });
  }
  if (protocol === 'responses') {
    return Response.json({
      id: 'resp_1',
      object: 'response',
      model,
      created_at: 1,
      status: 'completed',
      output: [
        {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: '模拟完成', annotations: [] }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
    });
  }
  return completionResponse();
}

test('Meta 三个官方端点只用 Bearer，Messages 自定义网关保留 x-api-key', async () => {
  const apiKey = 'meta-test-only';
  const model = 'muse-spark-1.3';
  for (const [protocol, path, custom] of [
    ['responses', 'responses', false],
    ['chat-completions', 'chat/completions', false],
    ['anthropic', 'messages', false],
    ['anthropic', 'messages', true],
  ] as const) {
    const root = custom ? 'https://gateway.example.test/v1' : 'https://api.meta.ai/v1';
    const binding = createModelBinding(
      {
        apiKey,
        protocol,
        offeringId: `meta/${model}`,
        ...(custom ? { baseURL: root } : {}),
      },
      {
        fetch: async (url, init) => {
          assert.equal(String(url), `${root}/${path}`);
          const headers = new Headers(init?.headers);
          assert.equal(headers.get('authorization'), custom ? null : `Bearer ${apiKey}`);
          assert.equal(headers.get('x-api-key'), custom ? apiKey : null);
          assert.ok(typeof init?.body === 'string');
          const body = JSON.parse(init.body);
          assert.equal(body.model, model);
          if (protocol === 'anthropic') assert.equal(body.output_config.effort, 'high');
          else if (protocol === 'responses') {
            assert.equal(body.reasoning.effort, 'high');
            assert.equal(body.store, false);
          } else assert.equal(body.reasoning_effort, 'high');
          return protocolResponse(protocol, model);
        },
      },
    );
    const { providerOptions } = withModelReasoningEffort(binding, 'meta', 'high');
    const result = await generateText({
      model: binding.model,
      providerOptions,
      prompt: '测试',
      maxRetries: 0,
    });
    assert.equal(result.text, '模拟完成');
  }
});

test('聚合平台各协议按预设发送完整模型 ID 和对应渠道的凭据', async () => {
  const vendors = listModelServices().filter((vendor) => vendor.aggregator);
  assert.deepEqual(
    vendors.map((v) => v.vendorId),
    ['openrouter', 'siliconflow', 'aihubmix', '302ai', 'vercel', 'zenmux', 'opencode'],
  );
  const paths = {
    'chat-completions': 'chat/completions',
    anthropic: 'messages',
    responses: 'responses',
  };
  const roots: Record<string, string> = {
    openrouter: 'https://openrouter.ai/api/v1',
    'siliconflow-cn': 'https://api.siliconflow.cn/v1',
    siliconflow: 'https://api.siliconflow.com/v1',
    aihubmix: 'https://aihubmix.com/v1',
    '302ai': 'https://api.302.ai/v1',
    vercel: 'https://ai-gateway.vercel.sh/v1',
    zenmux: 'https://zenmux.ai/api/v1',
    opencode: 'https://opencode.ai/inference/openai/v1',
    'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
  };
  const zenSessions = new Set<string>();
  const goSessions = new Set<string>();
  for (const channel of vendors.flatMap((vendor) => vendor.channels)) {
    const id = channel.providerId;
    const apiKey = `test-only-${id}`;
    const model = required(
      channel.models.find((item) =>
        id === 'openrouter'
          ? item.apiModelId === 'google/gemma-4-26b-a4b-it:free'
          : id === 'siliconflow-cn'
            ? item.apiModelId === 'Pro/moonshotai/Kimi-K2.6'
            : item.offeringId === channel.defaultOfferingId,
      ),
    );
    assert.equal(channel.defaultProtocol, 'chat-completions');
    assert.equal(model.defaultBaseURL, roots[id]);
    for (const protocol of channel.runnableProtocols) {
      if (id.startsWith('siliconflow') && protocol === 'responses') {
        assert.equal(channel.protocolBaseURLs[protocol], undefined);
        continue;
      }
      const messageRoots: Record<string, string> = {
        zenmux: 'https://zenmux.ai/api/anthropic/v1',
        opencode: 'https://opencode.ai/inference/anthropic/v1',
        'opencode-go': 'https://opencode.ai/inference/go/anthropic/v1',
      };
      const root = protocol === 'anthropic' ? (messageRoots[id] ?? roots[id]) : roots[id];
      const bearer =
        protocol !== 'anthropic' || ['openrouter', 'siliconflow-cn', '302ai'].includes(id);
      const binding = createModelBinding(
        { apiKey, protocol, offeringId: model.offeringId },
        {
          sessionId: 'private-local-conversation',
          fetch: async (url, init) => {
            assert.equal(String(url), `${root}/${paths[protocol]}`);
            const headers = new Headers(init?.headers);
            assert.equal(headers.get('authorization'), bearer ? `Bearer ${apiKey}` : null);
            assert.equal(headers.get('x-api-key'), bearer ? null : apiKey);
            const session = headers.get('x-opencode-session');
            if (id === 'opencode-go' || id === 'opencode') {
              assert.equal(headers.get('user-agent'), 'LimeA');
              assert.ok(session && /^ses_[0-9a-f]{32}$/.test(session));
              (id === 'opencode' ? zenSessions : goSessions).add(session);
            } else {
              assert.equal(session, null);
            }
            assert.ok(typeof init?.body === 'string');
            assert.ok(!init.body.includes('private-local-conversation'));
            assert.equal(JSON.parse(init.body).model, model.apiModelId);
            return protocolResponse(protocol, model.apiModelId);
          },
        },
      );
      const result = await generateText({
        model: binding.model,
        providerOptions: binding.providerOptions,
        prompt: '测试',
        maxRetries: 0,
      });
      assert.equal(result.text, '模拟完成');
    }
  }
  assert.equal(goSessions.size, 1, '同一会话切换三个协议后仍复用路由标识');
  assert.equal(zenSessions.size, 1);
  assert.notDeepEqual(zenSessions, goSessions, 'Zen 与 Go 的会话标识分别生成');
});

test('OpenCode 在不同会话之间隔离路由，跨套餐地址和自定义网关不附加专用头', async () => {
  const request = async (providerId: string, sessionId?: string, baseURL?: string) => {
    const binding = createModelBinding(
      {
        offeringId: `${providerId}/kimi-k3.1-pro-fast`,
        apiKey: 'test-only-opencode',
        ...(baseURL ? { baseURL } : {}),
      },
      {
        ...(sessionId ? { sessionId } : {}),
        fetch: async (_url, init) => {
          assert.ok(typeof init?.body === 'string');
          assert.equal(JSON.parse(init.body).model, 'kimi-k3.1-pro-fast');
          const headers = new Headers(init.headers);
          const session = headers.get('x-opencode-session');
          if (baseURL) {
            assert.equal(session, null);
            assert.notEqual(headers.get('user-agent'), 'LimeA');
          }
          return completionResponse({ role: 'assistant', content: session ?? 'custom' });
        },
      },
    );
    return (await generateText({ model: binding.model, prompt: '测试', maxRetries: 0 })).text;
  };
  for (const [id, otherURL] of [
    ['opencode-go', 'https://opencode.ai/inference/openai/v1'],
    ['opencode', 'https://opencode.ai/inference/go/openai/v1'],
  ] as const) {
    const first = await request(id, 'session-a');
    assert.match(first, /^ses_[0-9a-f]{32}$/);
    assert.equal(await request(id, 'session-a'), first);
    assert.notEqual(await request(id, 'session-b'), first);
    assert.notEqual(await request(id), await request(id));
    assert.equal(await request(id, 'session-a', otherURL), 'custom');
    assert.equal(
      await request(id, 'session-a', 'https://example.test/inference/go/openai/v1'),
      'custom',
    );
  }
});

test('千问与百炼在厂商区相邻，两种协议均请求所选平台的域名', async () => {
  const vendors = listModelServices().filter((v) => !v.aggregator);
  const index = vendors.findIndex((v) => v.vendorId === 'alibaba');
  assert.equal(vendors[index + 1]?.vendorId, 'qwen');
  assert.equal(vendors[index]?.channels.length, 6);
  assert.equal(vendors[index + 1]?.channels.length, 1);
  for (const [vendorId, host] of [
    ['qwen', 'token-plan.maas.qianwenaiapi.com'],
    ['alibaba', 'token-plan.cn-beijing.maas.aliyuncs.com'],
  ]) {
    const vendor = required(vendors.find((v) => v.vendorId === vendorId));
    const channel = required(
      vendor.channels.find((c) => c.providerId === `${vendorId}-token-plan-cn`),
    );
    assert.equal(channel.defaultProtocol, 'chat-completions');
    const model = required(channel.models.find((m) => m.apiModelId === 'qwen4-max'));
    for (const [protocol, path] of [
      ['chat-completions', 'compatible-mode/v1/chat/completions'],
      ['anthropic', 'apps/anthropic/v1/messages'],
    ] as const) {
      const binding = createModelBinding(
        { apiKey: 'local-test-only', protocol, offeringId: model.offeringId },
        {
          fetch: async (url, init) => {
            assert.equal(String(url), `https://${host}/${path}`);
            assert.equal(JSON.parse(String(init?.body)).model, 'qwen4-max');
            return protocolResponse(protocol, 'qwen4-max');
          },
        },
      );
      const result = await generateText({ model: binding.model, prompt: '测试', maxRetries: 0 });
      assert.equal(result.text, '模拟完成');
    }
  }
});

test('按地区和套餐保留独立渠道的协议地址，不按厂商折叠预设', () => {
  const vendors = listModelServices();
  const channels = vendors.flatMap((vendor) => vendor.channels);
  const groups: [string, string[]][] = [
    ['opencode', ['opencode', 'opencode-go']],
    ['bytedance', ['volcengine', 'volcengine-coding-plan', 'volcengine-agent-plan']],
    ['alibaba', ['alibaba', 'alibaba-cn']],
    ['alibaba', ['alibaba-coding-plan', 'alibaba-coding-plan-cn']],
    ['alibaba', ['alibaba-token-plan', 'alibaba-token-plan-cn']],
    ['minimax', ['minimax', 'minimax-cn']],
    ['minimax', ['minimax-coding-plan', 'minimax-cn-coding-plan']],
    ['kimi', ['moonshotai', 'moonshotai-cn']],
    ['kimi', ['kimi-code-plan-cn', 'kimi-code-plan-global']],
    ['xiaomi', ['xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams']],
    ['glm', ['zai-coding-plan', 'zhipuai-coding-plan']],
  ];
  for (const [vendorId, providerIds] of groups) {
    const vendor = required(vendors.find((candidate) => candidate.vendorId === vendorId));
    const endpoints = providerIds.map((providerId) => {
      const channel = vendor.channels.find((candidate) => candidate.providerId === providerId);
      assert.ok(channel, `厂商应保留各地区/套餐渠道：${providerId}`);
      const endpoint = required(channel.protocolBaseURLs)[channel.defaultProtocol];
      assert.equal(
        endpoint,
        required(getProvider(providerId).protocolBaseURLs)[channel.defaultProtocol],
        '渠道路由到自己的默认协议地址，不借用其他渠道的预设',
      );
      return endpoint;
    });
    assert.equal(
      new Set(endpoints).size,
      providerIds.length,
      '不同地区或套餐的预设地址不能互相覆盖',
    );
  }
  const standard = required(channels.find((channel) => channel.providerId === 'minimax'));
  const coding = required(channels.find((channel) => channel.providerId === 'minimax-coding-plan'));
  assert.notEqual(standard, coding, '即使上游给出相同地址，套餐也必须保持独立渠道');
  assert.equal(
    required(standard.protocolBaseURLs).anthropic,
    required(getProvider('minimax')).apiBase,
  );
  assert.equal(
    required(coding.protocolBaseURLs).anthropic,
    required(getProvider('minimax-coding-plan')).apiBase,
  );
});

test('三个协议按显式选择创建模型，不发请求也不自动降级，旧连接保持原协议', () => {
  let requests = 0;
  const dependencies = {
    fetch: async () => {
      requests += 1;
      throw new Error('不应请求');
    },
  };
  const supported = createModelBinding(
    { ...connection, protocol: 'chat-completions' },
    dependencies,
  );
  assert.equal(supported.protocol, 'openai-chat-completions');
  const legacy = createModelBinding(connection, dependencies);
  assert.equal(legacy.protocol, supported.protocol);
  for (const protocol of ['anthropic', 'responses'] as const) {
    const binding = createModelBinding({ ...connection, protocol }, dependencies);
    assert.equal(
      binding.protocol,
      protocol === 'anthropic' ? 'anthropic-messages' : 'openai-responses',
    );
  }
  assert.throws(
    () =>
      createModelBinding({ ...connection, protocol: 'auto' as 'chat-completions' }, dependencies),
    (error) => {
      assert.ok(error instanceof ModelConfigurationError);
      assert.equal(error.code, 'invalid-config');
      assert.ok(error.fields.includes('protocol'));
      return true;
    },
  );
  assert.equal(requests, 0);
});

test('目录没有所选协议地址时不回退其他协议，显式自定义地址仍可创建模型', () => {
  const record = required(
    getOfferingsOfProvider('volcengine-agent-plan').find(
      (value) => value.lifecycle === 'active' && getModel(value.modelId)?.kind === 'language',
    ),
  );
  const channel = required(getProvider(record.providerId));
  assert.ok(channel.apiBase);
  assert.equal(channel.protocolBaseURLs?.responses, undefined);
  const config: ModelConnection = {
    offeringId: record.id,
    protocol: 'responses',
    apiKey: 'test-only-key',
  };
  assert.throws(
    () => createModelBinding(config),
    (error) =>
      error instanceof ModelConfigurationError &&
      error.code === 'invalid-config' &&
      error.fields.includes('baseURL'),
  );
  const explicit = createModelBinding({ ...config, baseURL: 'http://localhost:8123/custom' });
  assert.equal(explicit.protocol, 'openai-responses');
  const explicitModel = explicit.model;
  assert.ok(typeof explicitModel === 'object', '绑定返回具体语言模型实例');
  assert.equal(explicitModel.modelId, record.apiModelId);
});

test('现成供应商编码正确的端点、渠道调用名、凭据及请求参数', async () => {
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const binding = createModelBinding(
    {
      ...connection,
      baseURL: 'https://gateway.example.test/custom/v1/',
      settings: { temperature: 0, maxOutputTokens: 128 },
    },
    {
      fetch: async (url, init) => {
        const body = init?.body;
        assert.ok(typeof body === 'string', 'SDK 以字符串编码请求体');
        requests.push({
          url: String(url),
          headers: new Headers(init?.headers),
          body: JSON.parse(body),
        });
        return completionResponse();
      },
    },
  );
  const result = await generateText({
    model: binding.model,
    ...binding.settings,
    prompt: '测试请求',
    maxRetries: 0,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://gateway.example.test/custom/v1/chat/completions');
  assert.equal(requests[0].headers.get('authorization'), 'Bearer test-only-key');
  assert.equal(requests[0].body.model, offering.apiModelId);
  assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: '测试请求' }]);
  assert.equal(requests[0].body.max_tokens, 128);
  assert.equal(requests[0].body.temperature, 0);
  assert.equal(result.text, '模拟完成');
  assert.equal(result.usage.totalTokens, 13);
});

test('渠道能力未知时，适配器的编码能力不能把它升级为明确支持', () => {
  assert.equal(offering.capabilities.tools.choice.none, 'unknown');
  const binding = createModelBinding(connection);
  const conclusion = binding.resolved.capabilities['tools.choice.none'];
  assert.equal(conclusion.status, 'unknown');
  assert.deepEqual(conclusion.layers.slice(-2), [
    { layer: 'offering', status: 'unknown' },
    { layer: 'adapter', status: 'supported' },
  ]);
});

test('默认端点来自目录，多个模型实例的地址与凭据互相隔离', async () => {
  const requests: [string, string | null][] = [];
  const fetch = async (url: URL | RequestInfo, init?: RequestInit) => {
    requests.push([String(url), new Headers(init?.headers).get('authorization')]);
    return completionResponse();
  };
  const first = createModelBinding(connection, { fetch });
  const second = createModelBinding(
    { ...connection, apiKey: 'another-test-key', baseURL: 'http://localhost:8123/v1' },
    { fetch },
  );
  await generateText({ model: first.model, prompt: '第一个', maxRetries: 0 });
  await generateText({ model: second.model, prompt: '第二个', maxRetries: 0 });
  await generateText({ model: first.model, prompt: '再用第一个', maxRetries: 0 });
  const defaultURL = `${required(getProvider('deepseek')).apiBase?.replace(/\/+$/, '')}/chat/completions`;
  assert.deepEqual(requests, [
    [defaultURL, 'Bearer test-only-key'],
    ['http://localhost:8123/v1/chat/completions', 'Bearer another-test-key'],
    [defaultURL, 'Bearer test-only-key'],
  ]);
});

test('工具选择与工具参数沿用 SDK 协议，不执行本地工具', async () => {
  const tools = {
    read_file: tool({ description: '读取文件', inputSchema: z.object({ path: z.string() }) }),
  };
  const choices: ToolChoice<typeof tools>[] = [
    'auto',
    'required',
    'none',
    { type: 'tool', toolName: 'read_file' },
  ];
  const expectedChoices = [
    'auto',
    'required',
    'none',
    { type: 'function', function: { name: 'read_file' } },
  ];
  for (let index = 0; index < choices.length; index += 1) {
    let request: ToolRequestBody | undefined;
    const binding = createModelBinding(connection, {
      fetch: async (_url, init) => {
        const body = init?.body;
        assert.ok(typeof body === 'string', 'SDK 以字符串编码请求体');
        request = JSON.parse(body);
        if (choices[index] === 'none') return completionResponse();
        return completionResponse(
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'test-call',
                type: 'function',
                function: { name: 'read_file', arguments: '{"path":"README.md"}' },
              },
            ],
          },
          'tool_calls',
        );
      },
    });
    const result = await generateText({
      model: binding.model,
      prompt: '查看文件',
      tools,
      toolChoice: choices[index],
      maxRetries: 0,
    });
    assert.ok(request, '适配器必须发出一次带工具的请求');
    assert.deepEqual(request.tool_choice, expectedChoices[index]);
    assert.equal(request.tools[0].function.name, 'read_file');
    assert.equal(request.tools[0].function.parameters.properties.path.type, 'string');
    if (choices[index] === 'none') {
      assert.deepEqual(result.toolCalls, []);
    } else {
      assert.equal(result.toolCalls[0].toolCallId, 'test-call');
      assert.deepEqual(result.toolCalls[0].input, { path: 'README.md' });
    }
    assert.deepEqual(result.toolResults, []);
  }
});

test('无效配置、未知模型和缺失协议地址能定位字段，错误不携带敏感值', () => {
  const secret = 'test-secret-do-not-echo';
  const otherOffering = required(
    getOfferingsOfProvider('openai').find(
      (record) => record.lifecycle === 'active' && getModel(record.modelId)?.kind === 'language',
    ),
  );
  const cases: [ModelConnection, string, string][] = [
    [{ ...connection, apiKey: `${secret}\r\nsuffix` }, 'invalid-config', 'apiKey'],
    [{ ...connection, apiKey: '', baseURL: secret }, 'invalid-config', 'apiKey'],
    [{ ...connection, baseURL: `https://${secret}@example.test/v1` }, 'invalid-config', 'baseURL'],
    [
      { ...connection, baseURL: `https://example.test/v1?token=${secret}` },
      'invalid-config',
      'baseURL',
    ],
    [{ ...connection, baseURL: 'file:///tmp/model' }, 'invalid-config', 'baseURL'],
    [{ ...connection, settings: { temperature: 3 } }, 'invalid-config', 'settings.temperature'],
    [
      { ...connection, settings: { maxOutputTokens: 0 } },
      'invalid-config',
      'settings.maxOutputTokens',
    ],
    [{ ...connection, offeringId: 'not-in-catalog' }, 'unknown-offering', 'offeringId'],
    [
      { ...connection, offeringId: otherOffering.id, protocol: 'anthropic' },
      'invalid-config',
      'baseURL',
    ],
  ];
  for (const [config, code, field] of cases) {
    assert.throws(
      () => createModelBinding(config),
      (error) => {
        assert.ok(error instanceof ModelConfigurationError);
        assert.equal(error.code, code);
        assert.ok(error.fields.includes(field));
        assert.ok(!JSON.stringify(error).includes(secret));
        assert.ok(!error.stack?.includes(secret));
        return true;
      },
    );
  }
  const catalogLimit = offering.limits.maxOutputTokens;
  if (catalogLimit !== null) {
    assert.throws(
      () =>
        createModelBinding({
          ...connection,
          settings: { maxOutputTokens: catalogLimit + 1 },
        }),
      (error) => error instanceof ModelConfigurationError && error.code === 'output-limit-exceeded',
    );
  }
});

test('编译后的 ESM 接入口能在 Electron 内置 Node 环境创建模型', () => {
  const entry = new URL('../../../out/integrations/models/index.js', import.meta.url).href;
  const script = `
    import { createModelBinding, getOfferingsOfProvider } from ${JSON.stringify(entry)};
    const offering = getOfferingsOfProvider('deepseek').find(record => record.lifecycle === 'active');
    const binding = createModelBinding({ offeringId: offering.id, apiKey: 'test-only-key' });
    process.stdout.write(JSON.stringify({ modelId: binding.model.modelId, protocol: binding.protocol }));
  `;
  const output = execFileSync(String(electronPath), ['--input-type=module', '-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.deepEqual(JSON.parse(output), {
    modelId: offering.apiModelId,
    protocol: 'openai-chat-completions',
  });
});
