import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import type { ModelJsonObject } from '../../shared/contracts/chat.ts';
import type { SearchPlan } from '../../shared/contracts/web-search.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import { getOfferingsOfProvider, getProvider } from '@limea/model-catalog';
import {
  getDefaultReasoningLevel,
  getModelReasoningControls,
  isModelReasoningVisible,
} from '../../../out/execution/shared/models/model-reasoning.js';
import type { ModelDriver } from '../../../out/execution/harness/ports/model-driver.js';
import { getCatalogReasoning } from '../../../out/execution/integrations/models/reasoning-toggles.js';
import { createModelDriver } from '../../../out/execution/backend/bootstrap/model-driver.js';
import {
  protocolStream,
  conversationTextMessages as textMessages,
} from '../../../tests/fixtures/model-protocol-stream.ts';

// 字面量按 getModelReasoningControls 的入参契约收窄，避免 string 与字面量联合宽化。
type ReasoningModelFixture = NonNullable<Parameters<typeof getModelReasoningControls>[0]>;
const model: ReasoningModelFixture = {
  reasoningSupport: 'supported',
  reasoningEfforts: ['low', 'high', 'max'],
  reasoningForms: ['effort'],
  reasoningCanDisable: 'unknown',
};
const history: ModelMessage[] = [{ role: 'user', content: '推理测试' }];
const signal = () => new AbortController().signal;
const offering = (provider, apiModelId) => {
  const result = getOfferingsOfProvider(provider).find((entry) => entry.apiModelId === apiModelId);
  assert.ok(result, `目录缺少测试模型：${provider}/${apiModelId}`);
  return result;
};
const connection = (protocol, record) => ({
  offeringId: record.id,
  protocol,
  apiKey: 'reasoning-test-only',
  baseURL: 'http://127.0.0.1:8199/custom',
  settings: { maxOutputTokens: 128 },
});
const custom = (protocol) => ({
  protocol,
  levels: ['brief', 'deep'],
  defaultLevel: 'deep',
  allowOff: true,
  mapping: 'custom' as const,
  patches: {
    brief: { thinking: { type: 'enabled', budget_tokens: 1024 } },
    deep: { thinking: { type: 'enabled', budget_tokens: 4096 } },
    off: { thinking: { type: 'disabled' } },
  },
});

test('系统与解释器提示固定在系统前缀，调用方后续修改不影响运行快照', async () => {
  const record = offering('deepseek', 'deepseek-v4-pro');
  const capture = requests('chat-completions');
  const shell = {
    id: 'test-shell',
    dialect: 'pwsh' as const,
    name: 'SnapshotShell',
    version: '7.6.5',
    platform: process.platform,
    file: 'snapshot-shell.exe',
    args: ['-Command'],
  };
  const driver = await createModelDriver(
    connection('chat-completions', record),
    undefined,
    capture.dependencies,
    { ...DEFAULT_USER_PROFILE, replyLanguage: 'en-US' },
    shell,
  );
  shell.name = 'changed-after-admission';
  shell.file = 'changed.exe';
  await consume(driver);
  await consume(driver);
  const first = capture.values[0].body.messages[0];
  const second = capture.values[1].body.messages[0];
  assert.equal(first.role, 'system');
  assert.match(first.content, /^Host operating system: /);
  assert.match(first.content, /SnapshotShell \(pwsh\), 7\.6\.5, executable snapshot-shell\.exe/);
  assert.ok(!first.content.includes('changed-after-admission'));
  assert.deepEqual(first, second);
  assert.deepEqual(textMessages(capture.values[0].body, 'chat-completions'), history);
});
function requests(protocol) {
  const values = [];
  return {
    values,
    dependencies: {
      fetch: async (url, init) => {
        values.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body) });
        return new Response(protocolStream(protocol), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
  };
}
async function consume(driver: ModelDriver) {
  const events = await Array.fromAsync(driver.stream({ messages: history, signal: signal() }));
  assert.equal(events.at(-1)?.type, 'finish', JSON.stringify(events));
}

test('只有前台 Team 私聊可沿用第三方搜索，模型请求不携带托管搜索', async () => {
  const record = offering('deepseek', 'deepseek-v4-pro');
  const saved = { ...connection('responses', record), nativeWebSearch: true };
  const source: SearchPlan = {
    mode: 'external',
    providerId: 'limea.anysearch',
    providerName: 'AnySearch',
    providerVersion: '1.0.0',
    pluginDigest: 'test',
    configRevision: 1,
    routingPolicyVersion: 1,
    publicConfig: {
      endpoint: 'https://search.example.test/',
      options: {},
      credentialConfigured: true,
    },
  };
  for (const variant of [
    'team-direct',
    'team-notice',
    'team-consult',
    'team-reply',
    'team-schedule',
    'team-work-question',
    'team-work-result',
    'side-chat',
  ] as const) {
    const capture = requests('responses');
    const driver = await createModelDriver(
      saved,
      undefined,
      capture.dependencies,
      DEFAULT_USER_PROFILE,
      undefined,
      source,
      undefined,
      undefined,
      'chat',
      variant,
    );
    if (variant === 'team-direct') assert.deepEqual(driver.searchPlan, source);
    else assert.equal(driver.searchPlan?.mode, 'disabled', variant);
    await consume(driver);
    assert.ok(
      !(capture.values[0]?.body.tools ?? []).some((tool) => tool.type.startsWith('web_search')),
      variant,
    );
  }
});

test('DeepSeek 思考诊断贯通提交档位、最终请求参数和返回统计，日志不包含正文', async () => {
  const record = offering('deepseek', 'deepseek-flash');
  for (const level of ['low', 'high', 'max']) {
    const entries: { event: string; detail: Record<string, unknown> }[] = [];
    const driver = await createModelDriver(connection('chat-completions', record), level, {
      fetch: async () =>
        new Response(
          protocolStream('chat-completions', {
            reasoning: 'private-reasoning-text',
            chunks: ['private-answer-text'],
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      onDiagnostic: (event, detail) =>
        entries.push({ event, detail: detail as Record<string, unknown> }),
    });
    await consume(driver);
    const selected = entries.find(({ event }) => event === 'reasoning.selection')!.detail;
    assert.equal(selected.requestedLevel, level);
    assert.equal(selected.level, level);
    const request = entries.find(({ event }) => event === 'http.reasoning')!.detail;
    assert.equal((request.parameters as Record<string, unknown>).reasoning_effort, level);
    assert.equal(entries.filter(({ event }) => event === 'reasoning.first-chunk').length, 1);
    const summary = entries.find(({ event }) => event === 'reasoning.summary')!.detail;
    assert.equal(summary.reasoningChunks, 1);
    assert.equal(summary.reasoningCharacters, 'private-reasoning-text'.length);
    assert.equal(summary.textCharacters, 'private-answer-text'.length);
    assert.equal(summary.reasoningTokens, 0);
    assert.doesNotMatch(
      JSON.stringify(entries.filter(({ event }) => event !== 'http.body')),
      /private-reasoning-text|private-answer-text/,
    );
  }
});

test('档位来自当前渠道模型，不补齐缺失枚举，不把支持推理等同于可调强度', () => {
  assert.deepEqual(
    getModelReasoningControls(model, 'chat-completions').levels,
    model.reasoningEfforts,
  );
  assert.deepEqual(
    getModelReasoningControls({ ...model, reasoningEfforts: ['vendor-specific'] }, 'responses')
      .levels,
    ['vendor-specific'],
  );
  const record = offering('minimax-cn', 'MiniMax-M3');
  assert.equal(record.capabilities.reasoning.supported, 'supported');
  assert.deepEqual(
    getModelReasoningControls(
      getCatalogReasoning(record, getProvider(record.providerId)),
      'anthropic',
    ),
    {
      levels: ['on', 'off'],
      defaultLevel: 'off',
      toggle: true,
      source: 'catalog',
      status: 'ready',
    },
  );
  assert.deepEqual(
    getModelReasoningControls({ ...model, reasoningSupport: 'unknown' }, 'responses').levels,
    [],
  );
  assert.equal(
    getModelReasoningControls({ ...model, reasoningSupport: 'unsupported' }, 'responses').status,
    'unsupported',
  );
  assert.deepEqual(
    getModelReasoningControls(
      { ...model, reasoningEfforts: ['minimal', 'low', 'none'] },
      'anthropic',
    ).levels,
    ['low', 'none'],
  );
});

test('自定义档位与默认项优先，关闭能力显式声明，协议不匹配不套用', () => {
  const override = custom('chat-completions');
  assert.deepEqual(getModelReasoningControls(model, 'chat-completions', override), {
    levels: ['brief', 'deep', 'off'],
    defaultLevel: 'deep',
    source: 'custom',
    status: 'ready',
  });
  assert.deepEqual(getModelReasoningControls(model, 'responses', override), {
    levels: [],
    source: 'custom',
    status: 'protocol-mismatch',
  });
  assert.deepEqual(getModelReasoningControls(model, 'responses').levels, ['low', 'high', 'max']);
});

test('输入框初始强度优先有效默认值，再选 high 或首个非关闭真实档位', () => {
  const cases = [
    { levels: ['brief', 'deep', 'off'], defaultLevel: 'deep', expected: 'deep' },
    { levels: ['on', 'off'], defaultLevel: 'off', expected: 'off' },
    { levels: ['none', 'low', 'high', 'max'], expected: 'high' },
    { levels: ['off', 'low', 'medium', 'xhigh'], expected: 'low' },
    { levels: ['none', 'vendor-specific'], defaultLevel: 'missing', expected: 'vendor-specific' },
    { levels: ['brief'], expected: 'brief' },
    { levels: ['off'], expected: 'off' },
    { levels: [], expected: undefined },
  ];
  for (const { expected, ...controls } of cases) {
    const before = structuredClone(controls);
    assert.equal(getDefaultReasoningLevel(controls), expected);
    assert.deepEqual(controls, before, '应用回退不篡改目录或厂商默认值');
  }
});

test('控制形态优先于残留枚举，不把开关、预算和固定思考误显示为档位', () => {
  for (const form of ['toggle', 'budget_tokens'] as const) {
    const controls = getModelReasoningControls({ ...model, reasoningForms: [form] }, 'responses');
    assert.equal(controls.status, 'mapping-required');
    assert.deepEqual(controls.levels, []);
  }
  assert.equal(
    getModelReasoningControls(
      { ...model, reasoningForms: [], reasoningCanDisable: 'no' },
      'anthropic',
    ).status,
    'fixed',
  );
  assert.deepEqual(
    getModelReasoningControls(
      { ...model, reasoningEfforts: ['none', 'minimal', 'high', 'off'], reasoningCanDisable: 'no' },
      'responses',
    ),
    { levels: ['minimal', 'high'], source: 'catalog', status: 'ready' },
  );
  // 上游曾出现「套餐渠道保留旧档位枚举、形态却是开关」的数据，刷新后已不存在；
  // 这里保留「按该渠道实际形态生成控件」的回归点，改用同为开关式的套餐渠道样例。
  const record = offering('minimax-coding-plan', 'MiniMax-M3');
  assert.deepEqual(
    getModelReasoningControls(
      {
        reasoningSupport: record.capabilities.reasoning.supported,
        reasoningEfforts: record.capabilities.reasoning.efforts ?? [],
        reasoningForms: record.capabilities.reasoning.forms,
        reasoningCanDisable: record.capabilities.reasoning.canDisable,
      },
      'chat-completions',
    ).levels,
    [],
  );
  assert.deepEqual(
    getModelReasoningControls(
      getCatalogReasoning(record, getProvider(record.providerId)),
      'chat-completions',
    ),
    {
      levels: ['on', 'off'],
      defaultLevel: 'on',
      toggle: true,
      source: 'catalog',
      status: 'ready',
    },
  );
});

for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
  test(`${protocol}：目录不支持温度时省略旧配置，开关默认使用当前协议映射`, async () => {
    const record = offering('anthropic', 'claude-fable-5-1');
    assert.equal(record.capabilities.sampling.temperature, 'unsupported');
    const capture = requests(protocol);
    await consume(
      await createModelDriver(
        {
          ...connection(protocol, record),
          settings: { maxOutputTokens: 128, temperature: 0.7 },
        },
        undefined,
        capture.dependencies,
      ),
    );
    assert.equal(capture.values[0].body.temperature, undefined);
    const toggle = offering('minimax-cn', 'MiniMax-M3');
    await consume(
      await createModelDriver(connection(protocol, toggle), undefined, capture.dependencies),
    );
    assert.deepEqual(
      capture.values[1].body.thinking,
      protocol === 'chat-completions'
        ? { type: 'adaptive' }
        : protocol === 'anthropic'
          ? { type: 'disabled' }
          : undefined,
    );
    assert.deepEqual(
      capture.values[1].body.reasoning,
      protocol === 'responses' ? { effort: 'none' } : undefined,
    );
    assert.equal(capture.values[1].body.enable_thinking, undefined);
    assert.equal(capture.values[1].body.reasoning_effort, undefined);
    // 开关模型的残留强度档位（如 high）回退默认关闭，与自动模式一致。
    await consume(
      await createModelDriver(connection(protocol, toggle), 'high', capture.dependencies),
    );
    assert.deepEqual(
      capture.values[2].body.thinking,
      protocol === 'chat-completions'
        ? { type: 'adaptive' }
        : protocol === 'anthropic'
          ? { type: 'disabled' }
          : undefined,
    );
    assert.deepEqual(
      capture.values[2].body.reasoning,
      protocol === 'responses' ? { effort: 'none' } : undefined,
    );
  });

  test(`${protocol}：目录档位通过真实 SDK 编码，自动模式不增加推理字段`, async () => {
    const record =
      protocol === 'anthropic'
        ? offering('anthropic', 'claude-fable-5-1')
        : offering('deepseek', 'deepseek-v4-pro');
    const capture = requests(protocol);
    const driver = await createModelDriver(
      connection(protocol, record),
      'high',
      capture.dependencies,
    );
    assert.equal(capture.values.length, 0);
    await consume(driver);
    const body = capture.values[0].body;
    assert.deepEqual(textMessages(body, protocol), history);
    assert.equal(body.model, record.apiModelId);
    if (protocol === 'anthropic') {
      assert.equal(body.output_config.effort, 'high');
      assert.equal(body.max_tokens, 128);
    } else if (protocol === 'responses') {
      assert.equal(body.reasoning.effort, 'high');
      assert.equal(body.reasoning.summary, undefined);
      assert.equal(body.store, false);
      assert.equal(body.max_output_tokens, 128);
    } else {
      assert.equal(body.reasoning_effort, 'high');
      assert.equal(body.max_tokens, 128);
    }
    const automatic = await createModelDriver(
      connection(protocol, record),
      undefined,
      capture.dependencies,
    );
    await consume(automatic);
    const autoBody = capture.values[1].body;
    assert.equal(autoBody.reasoning_effort, undefined);
    assert.equal(autoBody.reasoning, undefined);
    assert.equal(autoBody.output_config?.effort, undefined);
  });

  test(`${protocol}：自定义映射使用默认档位、显式关闭及捕获快照`, async () => {
    const record = offering('minimax-cn', 'MiniMax-M3');
    const capture = requests(protocol);
    const override = custom(protocol);
    const input = {
      ...connection(protocol, record),
      settings: { maxOutputTokens: 8192 },
      reasoningOverride: override,
    };
    const driver = await createModelDriver(input, undefined, capture.dependencies);
    override.patches.deep.thinking.budget_tokens = 1;
    await consume(driver);
    assert.deepEqual(capture.values[0].body.thinking, { type: 'enabled', budget_tokens: 4096 });
    assert.deepEqual(textMessages(capture.values[0].body, protocol), history);
    assert.equal(capture.values[0].body.model, record.apiModelId);
    if (protocol === 'responses') assert.equal(capture.values[0].body.store, false);
    const off = await createModelDriver(input, 'off', capture.dependencies);
    await consume(off);
    assert.deepEqual(capture.values[1].body.thinking, { type: 'disabled' });
  });
}

test('未知档位回退默认档位，协议不匹配的自动模式不带旧映射', async () => {
  const record = offering('minimax-cn', 'MiniMax-M3');
  const capture = requests('responses');
  // 会话档位是跨模型活值，无效值（如残留的 high）回退默认档位，创建即成功。
  const fallback = await createModelDriver(
    connection('responses', record),
    'high',
    capture.dependencies,
  );
  await consume(fallback);
  assert.ok(!JSON.stringify(capture.values[0].body).includes('"high"'));
  const input = { ...connection('responses', record), reasoningOverride: custom('anthropic') };
  await createModelDriver(input, 'brief', capture.dependencies);
  assert.equal(capture.values.length, 1);
  await consume(await createModelDriver(input, undefined, capture.dependencies));
  assert.equal(capture.values[1].body.thinking, undefined);
  assert.deepEqual(capture.values[1].body.reasoning, { effort: 'none' });
});

test('不支持思考或没有可调映射时隐藏控件，旧覆盖不能开放关闭', async () => {
  for (const [providerId, modelId] of [
    ['zai', 'glm-4-32b-0414-128k'],
    ['zhipuai', 'glm-4.7'],
  ]) {
    const record = offering(providerId, modelId);
    const view = getCatalogReasoning(record, getProvider(record.providerId));
    const controls = getModelReasoningControls(view, 'responses', custom('responses'));
    assert.equal(isModelReasoningVisible(view, controls), false);
    assert.deepEqual(controls.levels, []);
    const capture = requests('responses');
    const input = { ...connection('responses', record), reasoningOverride: custom('responses') };
    // 不支持思考的模型收到残留档位时不报错，回退后请求不带任何思考参数。
    const disabled = await createModelDriver(input, 'off', capture.dependencies);
    await consume(disabled);
    assert.equal(capture.values[0].body.thinking, undefined);
    assert.equal(capture.values[0].body.reasoning, undefined);
    await consume(await createModelDriver(input, undefined, capture.dependencies));
    assert.equal(capture.values[1].body.thinking, undefined);
    assert.equal(capture.values[1].body.reasoning, undefined);
  }
});

test('强制思考模型保留目录强度档位，忽略旧映射且拒绝关闭', async () => {
  for (const [providerId, modelId, levels] of [
    ['zhipuai', 'glm-5.3', ['low', 'high', 'max']],
    ['zai-coding-plan', 'glm-5.4', ['low', 'high', 'max']],
  ] as const) {
    const record = offering(providerId, modelId);
    const view = getCatalogReasoning(record, getProvider(providerId));
    const controls = getModelReasoningControls(view, 'responses', custom('responses'));
    assert.equal(isModelReasoningVisible(view, controls), true);
    assert.deepEqual(controls, { levels: [...levels], source: 'catalog', status: 'ready' });
    const capture = requests('responses');
    const input = { ...connection('responses', record), reasoningOverride: custom('responses') };
    // 强制思考模型收到残留关闭档位时忽略它：回退目录默认（缺省 effort），不真的关闭。
    const off = await createModelDriver(input, 'off', capture.dependencies);
    await consume(off);
    assert.notEqual(String(capture.values[0].body.reasoning?.effort ?? ''), 'off');
    assert.notEqual(String(capture.values[0].body.reasoning?.effort ?? ''), 'none');
    assert.equal(capture.values[0].body.thinking, undefined);
    await consume(await createModelDriver(input, undefined, capture.dependencies));
    assert.equal(capture.values[1].body.thinking, undefined);
    assert.equal(capture.values[1].body.reasoning, undefined);
    await consume(await createModelDriver(input, 'high', capture.dependencies));
    assert.equal(capture.values[2].body.thinking, undefined);
    assert.deepEqual(capture.values[2].body.reasoning, { effort: 'high' });
  }
});

test('百炼 Kimi K3.1 保留四档，关闭落到 enable_thinking', async () => {
  const record = offering('alibaba-cn', 'kimi-k3.1-pro');
  const controls = getModelReasoningControls(
    getCatalogReasoning(record, getProvider('alibaba-cn')),
    'chat-completions',
  );
  const levels = ['low', 'medium', 'high', 'max'];
  assert.deepEqual(controls.levels, [...levels, 'off']);
  const capture = requests('chat-completions');
  for (const level of [...levels, 'off'])
    await consume(
      await createModelDriver(connection('chat-completions', record), level, capture.dependencies),
    );
  levels.forEach((level, index) => {
    assert.equal(capture.values[index].body.enable_thinking, true, level);
    assert.equal(capture.values[index].body.reasoning_effort, level, level);
  });
  assert.equal(capture.values[4].body.enable_thinking, false);
  assert.equal(capture.values[4].body.reasoning_effort, undefined);

  // Responses 端点必须按用户选择的档位发送，不能被开关映射固定成 high。
  const responsesCapture = requests('responses');
  for (const level of levels)
    await consume(
      await createModelDriver(
        connection('responses', record),
        level,
        responsesCapture.dependencies,
      ),
    );
  levels.forEach((level, index) => {
    assert.deepEqual(responsesCapture.values[index].body.reasoning, { effort: level }, level);
  });
});

test('MiniMax 托管的 DeepSeek-Flash 保留五档，关闭落到 thinking 开关', async () => {
  const record = offering('minimax-coding-plan', 'DeepSeek-Flash');
  const provider = getProvider('minimax-coding-plan');
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];

  const controls = getModelReasoningControls(
    getCatalogReasoning(record, provider),
    'chat-completions',
  );
  assert.deepEqual(controls.levels, [...levels, 'off']);
  assert.equal(getDefaultReasoningLevel(controls), 'high');

  const capture = requests('chat-completions');
  for (const level of [...levels, 'off'])
    await consume(
      await createModelDriver(connection('chat-completions', record), level, capture.dependencies),
    );
  levels.forEach((level, index) => {
    assert.equal(capture.values[index].body.reasoning_effort, level, level);
    assert.deepEqual(capture.values[index].body.thinking, { type: 'adaptive' }, level);
  });
  assert.equal(capture.values[5].body.reasoning_effort, undefined);
  assert.deepEqual(capture.values[5].body.thinking, { type: 'disabled' });

  // Responses 只能选档位：关闭要靠 effort=none，会覆盖用户档位，因此不提供关闭入口。
  const responsesControls = getModelReasoningControls(
    getCatalogReasoning(record, provider),
    'responses',
  );
  assert.deepEqual(responsesControls.levels, levels);
});

test('升级后已移除的调用记录提示重新选择模型，切换后恢复', async () => {
  const capture = requests('chat-completions');
  await assert.rejects(
    createModelDriver(
      {
        ...connection('chat-completions', { id: 'volcengine-coding-plan/kimi-k2.7-code' }),
      },
      undefined,
      capture.dependencies,
    ),
    (error: Error & { code?: string }) => {
      assert.equal(error.code, 'unknown-offering');
      assert.match(error.message, /重新选择模型/);
      return true;
    },
  );
  assert.equal(capture.values.length, 0);

  const record = offering('volcengine-coding-plan', 'glm-5.3');
  await consume(
    await createModelDriver(
      connection('chat-completions', record),
      undefined,
      capture.dependencies,
    ),
  );
  assert.equal(capture.values.length, 1);
});

test('弃用型号仍可投影历史思考能力，但不能再发起模型请求', async () => {
  for (const [providerId, modelId, levels] of [
    ['minimax-cn', 'MiniMax-M2.7', []],
    [
      'minimax-cn-coding-plan',
      'MiniMax-M3.1-Flash-Preview',
      ['low', 'medium', 'high', 'xhigh', 'max'],
    ],
  ] as const) {
    const record = offering(providerId, modelId);
    assert.equal(record.lifecycle, 'deprecated');
    const view = getCatalogReasoning(record, getProvider(providerId));
    assert.equal(view.reasoningCanDisable, 'no');
    const controls = getModelReasoningControls(view, 'responses', custom('responses'));
    assert.deepEqual(controls.levels, [...levels]);
    assert.equal(isModelReasoningVisible(view, controls), levels.length > 0);
    const capture = requests('responses');
    await assert.rejects(
      createModelDriver(connection('responses', record), undefined, capture.dependencies),
      { code: 'unavailable-model' },
    );
    assert.equal(capture.values.length, 0);
  }
});

test('厂商开关按渠道与协议进入真实 SDK 请求，二态不污染消息、凭据或会话策略', async () => {
  for (const [providerId, modelId, chatType] of [
    ['minimax', 'MiniMax-M3', 'adaptive'],
    ['minimax-cn', 'MiniMax-M3', 'adaptive'],
    ['zhipuai', 'glm-5.1', 'enabled'],
    ['xiaomi', 'mimo-v2.6-pro', 'enabled'],
    ['alibaba-cn', 'qwen3.6-plus', 'boolean'],
    ['alibaba-coding-plan-cn', 'qwen3.6-plus', 'boolean'],
  ]) {
    const record = offering(providerId, modelId);
    const provider = getProvider(providerId);
    for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
      if (!provider.protocolBaseURLs[protocol]) continue;
      const view = getCatalogReasoning(record, provider);
      const controls = getModelReasoningControls(view, protocol);
      assert.equal(isModelReasoningVisible(view, controls), true, `${providerId}/${protocol}`);
      assert.deepEqual(controls.levels, ['on', 'off']);
      const capture = requests(protocol);
      for (const level of ['on', 'off']) {
        await consume(
          await createModelDriver(connection(protocol, record), level, capture.dependencies),
        );
        const { body, headers } = capture.values.at(-1);
        assert.deepEqual(textMessages(body, protocol), history);
        assert.equal(body.model, record.apiModelId);
        const isOn = level === 'on';
        if (protocol === 'responses') {
          assert.deepEqual(body.reasoning, {
            effort: isOn ? 'high' : provider.vendor === 'bytedance' ? 'minimal' : 'none',
          });
          assert.equal(body.thinking, undefined);
          assert.equal(body.store, false);
        } else if (protocol === 'chat-completions' && chatType === 'boolean') {
          assert.equal(body.enable_thinking, isOn);
          assert.equal(body.thinking, undefined);
        } else {
          assert.deepEqual(body.thinking, {
            type: isOn ? (chatType === 'boolean' ? 'enabled' : chatType) : 'disabled',
          });
          assert.equal(body.enable_thinking, undefined);
        }
        assert.equal(
          headers.get(protocol === 'anthropic' ? 'x-api-key' : 'authorization'),
          protocol === 'anthropic' ? 'reasoning-test-only' : 'Bearer reasoning-test-only',
        );
      }
    }
  }
});

test('Gemma 模板开关仅在自定义兼容地址开放，不套用到 Google 默认端点', async () => {
  const record = offering('google', 'gemma-4-31b-it');
  const provider = getProvider('google');
  const view = getCatalogReasoning(record, provider);
  assert.equal(
    isModelReasoningVisible(view, getModelReasoningControls(view, 'chat-completions')),
    false,
  );
  assert.equal(
    isModelReasoningVisible(
      view,
      getModelReasoningControls(view, 'chat-completions', undefined, provider.apiBase),
    ),
    false,
  );
  const capture = requests('chat-completions');
  for (const level of ['on', 'off']) {
    await consume(
      await createModelDriver(connection('chat-completions', record), level, capture.dependencies),
    );
    assert.deepEqual(capture.values.at(-1).body.chat_template_kwargs, {
      enable_thinking: level === 'on',
    });
  }
});

test('手工映射不能接管 Responses 会话策略、工具或输出格式', async () => {
  const record = offering('minimax-cn', 'MiniMax-M3');
  const capture = requests('responses');
  for (const patch of [
    { store: true },
    { conversation: 'remote' },
    { previous_response_id: 'remote' },
    { tools: [] },
    { messages: [] },
    { output_config: { format: { type: 'json_schema' } } },
  ]) {
    const override = custom('responses');
    // 这些补丁故意违反 Responses 会话策略契约，运行时会被拒绝；断言到补丁契约以通过赋值检查。
    (override.patches as Record<string, ModelJsonObject>).deep = patch;
    await assert.rejects(
      createModelDriver(
        {
          ...connection('responses', record),
          reasoningOverride: override,
        },
        undefined,
        capture.dependencies,
      ),
      { code: 'invalid-reasoning-selection' },
    );
  }
  assert.equal(capture.values.length, 0);
});

test('失效推理档位回退默认档位，不再阻断会话创建', async () => {
  const record = offering('minimax-cn', 'MiniMax-M3');
  const input = connection('anthropic', record);
  const capture = requests('anthropic');
  // 会话档位是跨模型活值，切换模型后可能失效；回退默认档位而非报错（配置损坏仍拒绝，见上文映射契约测试）。
  const driver = await createModelDriver(input, 'high', capture.dependencies);
  await consume(driver);
  assert.equal(capture.values.length, 1);
  assert.ok(!JSON.stringify(capture.values[0].body).includes('"high"'));
  await consume(await createModelDriver(input, undefined, capture.dependencies));
  assert.equal(capture.values.length, 2);
});

test(
  '并发调用捕获各自档案快照，地址、密钥、预算与推理映射不会串用',
  { timeout: 5000 },
  async () => {
    const record = offering('minimax-cn', 'MiniMax-M3');
    for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const captured = [];
      const dependencies = {
        async fetch(url, init) {
          captured.push({
            url: String(url),
            headers: new Headers(init.headers),
            body: JSON.parse(init.body),
          });
          if (captured.length === 2) entered.resolve();
          await release.promise;
          return new Response(protocolStream(protocol), {
            headers: { 'content-type': 'text/event-stream' },
          });
        },
      };
      const inputs = ['left', 'right'].map((name, index) => ({
        ...connection(protocol, record),
        apiKey: `${name}-test-only`,
        baseURL: `http://127.0.0.1:8199/${name}`,
        settings: { maxOutputTokens: 128 * (index + 1) },
        reasoningOverride: custom(protocol),
      }));
      const drivers = await Promise.all(
        inputs.map((input, index) =>
          createModelDriver(input, index === 0 ? 'brief' : 'deep', dependencies),
        ),
      );
      for (const input of inputs) {
        input.apiKey = 'changed-test-only';
        input.baseURL = 'http://127.0.0.1:8199/changed';
        input.settings.maxOutputTokens = 1;
        input.reasoningOverride.patches.brief.thinking.budget_tokens = 1;
        input.reasoningOverride.patches.deep.thinking.budget_tokens = 1;
      }
      const histories: ModelMessage[][] = ['左侧输入', '右侧输入'].map((content) => [
        { role: 'user', content },
      ]);
      const running = drivers.map((driver, index) =>
        Array.fromAsync(driver.stream({ messages: histories[index], signal: signal() })),
      );
      try {
        await entered.promise;
        assert.equal(captured.length, 2);
        for (const [index, name] of ['left', 'right'].entries()) {
          const request = captured.find(({ url }) => url.includes(`/${name}/`));
          assert.ok(request);
          assert.equal(
            request.headers.get(protocol === 'anthropic' ? 'x-api-key' : 'authorization'),
            protocol === 'anthropic' ? `${name}-test-only` : `Bearer ${name}-test-only`,
          );
          assert.equal(
            request.body[protocol === 'responses' ? 'max_output_tokens' : 'max_tokens'],
            128 * (index + 1),
          );
          assert.deepEqual(request.body.thinking, {
            type: 'enabled',
            budget_tokens: index === 0 ? 1024 : 4096,
          });
          assert.deepEqual(textMessages(request.body, protocol), histories[index]);
          if (protocol === 'responses') assert.equal(request.body.store, false);
        }
      } finally {
        release.resolve();
        const completed = await Promise.all(running);
        assert.ok(completed.every((events) => events.at(-1)?.type === 'finish'));
      }
    }
  },
);

test('推理映射保留取消信号，取消后不重试，连接前取消不发送请求', { timeout: 5000 }, async () => {
  const record = offering('minimax-cn', 'MiniMax-M3');
  for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
    let calls = 0;
    let fetchSignal;
    const driver = await createModelDriver(
      { ...connection(protocol, record), reasoningOverride: custom(protocol) },
      'deep',
      {
        async fetch(_url, init) {
          calls++;
          fetchSignal = init.signal;
          assert.deepEqual(JSON.parse(init.body).thinking, {
            type: 'enabled',
            budget_tokens: 4096,
          });
          let onAbort;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    protocolStream(protocol, { chunks: ['已收到正文'], finish: false }),
                  ),
                );
                onAbort = () => controller.error(init.signal.reason);
                init.signal.addEventListener('abort', onAbort, { once: true });
              },
              cancel() {
                init.signal.removeEventListener('abort', onAbort);
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      },
    );
    const controller = new AbortController();
    const events = [];
    for await (const event of driver.stream({ messages: history, signal: controller.signal })) {
      events.push(event);
      if (event.type === 'text-delta') controller.abort(new Error('private-cancel-test-only'));
    }
    assert.equal(events[0].type, 'text-start');
    assert.equal(typeof events[0].id, 'string');
    assert.deepEqual(events[1], {
      type: 'text-delta',
      id: events[0].id,
      delta: '已收到正文',
    });
    assert.deepEqual(events.at(-1), { type: 'aborted', reason: 'cancelled' });
    assert.equal(events.length, 3, '取消后不能继续发布内容结束或新增量');
    assert.equal(fetchSignal.aborted, true);
    assert.deepEqual(
      await Array.fromAsync(driver.stream({ messages: history, signal: AbortSignal.abort() })),
      [{ type: 'aborted', reason: 'cancelled' }],
    );
    assert.equal(calls, 1);
  }
});
