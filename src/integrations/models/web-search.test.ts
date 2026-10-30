import assert from 'node:assert/strict';
import test from 'node:test';
import { getModel, getOfferingsOfProvider } from './catalog.ts';
import { createModelBinding } from './model-factory.ts';
import { streamModelText } from './text-stream.ts';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import type { SearchPlan } from '../../shared/contracts/web-search.ts';
const offering = getOfferingsOfProvider('deepseek').find((o) => o.apiModelId === 'deepseek-v4-pro');
assert.ok(offering, '目录必须包含已验证的 DeepSeek Responses 搜索模型');
const base = {
  offeringId: offering.id,
  apiKey: 'offline-test-key',
  protocol: 'responses' as const,
};
const external: SearchPlan = {
  mode: 'external',
  providerId: 'limea.anysearch',
  providerName: 'AnySearch',
  providerVersion: '1',
  configRevision: 1,
  publicConfig: { endpoint: 'https://api.anysearch.com/', credentialConfigured: true, options: {} },
  pluginDigest: 'builtin',
  routingPolicyVersion: 1,
};
test('原生必须显式开启；未开启和其他协议不能提升能力', async () => {
  for (const value of [undefined, false]) {
    const binding = createModelBinding({
      ...base,
      ...(value === undefined ? {} : { nativeWebSearch: value }),
    });
    assert.equal(binding.hostedTools, undefined);
    const driver = await createModelDriver(
      { ...base, ...(value === undefined ? {} : { nativeWebSearch: value }) },
      undefined,
      {},
      undefined,
      undefined,
      external,
    );
    assert.equal(driver.searchPlan?.mode, 'external');
  }
  assert.ok(createModelBinding({ ...base, nativeWebSearch: true }).hostedTools?.web_search);
  const native = await createModelDriver(
    { ...base, nativeWebSearch: true },
    undefined,
    {},
    undefined,
    undefined,
    external,
  );
  assert.equal(native.searchPlan?.mode, 'native');
  // 门禁只看协议：自定义地址同样注册托管工具，服务端是否支持由用户自行确认。
  assert.ok(
    createModelBinding({ ...base, nativeWebSearch: true, baseURL: 'https://example.com/v1' })
      .hostedTools?.web_search,
  );
  assert.equal(
    createModelBinding({ ...base, nativeWebSearch: true, protocol: 'chat-completions' })
      .hostedTools,
    undefined,
  );
});

function nativeResponse() {
  const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const search = { type: 'web_search_call', id: 'search-1', status: 'in_progress' };
  const message = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'in_progress',
    content: [],
  };
  return new Response(
    [
      event({
        type: 'response.created',
        response: {
          id: 'response-1',
          created_at: 1,
          model: 'deepseek-v4-pro',
          status: 'in_progress',
          output: [],
        },
      }),
      event({ type: 'response.output_item.added', output_index: 0, item: search }),
      event({
        type: 'response.output_item.done',
        output_index: 0,
        item: { ...search, status: 'completed', action: { type: 'search', query: 'test' } },
      }),
      event({ type: 'response.output_item.added', output_index: 1, item: message }),
      event({
        type: 'response.output_text.delta',
        output_index: 1,
        item_id: message.id,
        content_index: 0,
        delta: '结果',
      }),
      event({
        type: 'response.output_text.annotation.added',
        output_index: 1,
        item_id: message.id,
        content_index: 0,
        annotation_index: 0,
        annotation: {
          type: 'url_citation',
          start_index: 0,
          end_index: 2,
          title: '官方来源',
          url: 'https://example.com/source',
        },
      }),
      event({
        type: 'response.output_item.done',
        output_index: 1,
        item: {
          ...message,
          status: 'completed',
          content: [{ type: 'output_text', text: '结果', annotations: [] }],
        },
      }),
      event({
        type: 'response.completed',
        response: {
          id: 'response-1',
          created_at: 1,
          model: 'deepseek-v4-pro',
          status: 'completed',
          incomplete_details: null,
          usage: {
            input_tokens: 2,
            output_tokens: 2,
            total_tokens: 4,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      }),
    ].join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
const minimaxOffering = getOfferingsOfProvider('minimax').find(
  (o) => o.apiModelId === 'MiniMax-M3.1-Flash',
);
assert.ok(minimaxOffering, '目录必须包含 MiniMax 正式版 M3.1-Flash');
const minimaxBase = {
  offeringId: minimaxOffering.id,
  apiKey: 'offline-test-key',
  protocol: 'responses' as const,
};

test('MiniMax 在 Responses 协议启用原生搜索，自定义地址同样注册', () => {
  const binding = createModelBinding({ ...minimaxBase, nativeWebSearch: true });
  assert.ok(binding.hostedTools?.web_search);
  assert.equal(
    binding.resolved.capabilities['hostedTools.webSearch'].status,
    'supported',
    '目录与适配器都支持时才生效',
  );
  assert.equal(
    createModelBinding({ ...minimaxBase, nativeWebSearch: false }).hostedTools,
    undefined,
  );
  // 门禁只看协议：自定义地址同样注册托管工具，服务端是否支持由用户自行确认。
  assert.ok(
    createModelBinding({ ...minimaxBase, nativeWebSearch: true, baseURL: 'https://example.com/v1' })
      .hostedTools?.web_search,
  );
  assert.ok(
    createModelBinding({ ...minimaxBase, nativeWebSearch: true, protocol: 'anthropic' }).hostedTools
      ?.web_search,
    'anthropic 协议同样注册托管搜索',
  );
  assert.equal(
    createModelBinding({ ...minimaxBase, nativeWebSearch: true, protocol: 'chat-completions' })
      .hostedTools,
    undefined,
    'chat-completions 协议不注册托管搜索',
  );
});

test('各渠道在 Responses 协议显式开启即注册托管搜索', () => {
  for (const providerId of [
    'openai',
    'xai',
    'zai',
    'zhipuai',
    'alibaba',
    'alibaba-cn',
    'volcengine',
    'volcengine-coding-plan',
  ]) {
    const offering = getOfferingsOfProvider(providerId).find(
      (o) => o.lifecycle === 'active' && getModel(o.modelId)?.kind === 'language',
    );
    assert.ok(offering, `${providerId} 应有语言模型`);
    const binding = createModelBinding({
      offeringId: offering.id,
      apiKey: 'offline-test-key',
      protocol: 'responses',
      nativeWebSearch: true,
    });
    assert.ok(binding.hostedTools?.web_search, `${providerId} 应注册托管搜索`);
    assert.equal(
      createModelBinding({
        offeringId: offering.id,
        apiKey: 'offline-test-key',
        protocol: 'responses',
      }).hostedTools,
      undefined,
      `${providerId} 未显式开启时不注册托管工具`,
    );
  }
  const kimi = getOfferingsOfProvider('moonshotai').find(
    (o) => o.lifecycle === 'active' && getModel(o.modelId)?.kind === 'language',
  );
  assert.ok(kimi);
  // 门禁只看协议：Kimi 显式开启时同样注册托管工具，服务端是否支持由用户自行确认。
  assert.ok(
    createModelBinding({
      offeringId: kimi.id,
      apiKey: 'offline-test-key',
      protocol: 'responses',
      nativeWebSearch: true,
    }).hostedTools?.web_search,
  );
});

test('真实 SDK 保留托管搜索活动与来源，不伪装成本地工具', async () => {
  let calls = 0;
  const binding = createModelBinding(
    { ...base, nativeWebSearch: true },
    {
      fetch: async (_url, init) => {
        calls++;
        const body = JSON.parse(String(init?.body)) as { tools: { type: string }[] };
        assert.equal(body.tools.filter((t) => t.type.startsWith('web_search')).length, 1);
        return nativeResponse();
      },
    },
  );
  const events = await Array.fromAsync(
    streamModelText({ binding, messages: [{ role: 'user', content: '搜索' }] }),
  );
  assert.equal(calls, 1);
  assert.equal(events.at(-1)?.type, 'finish');
  assert.equal(
    events.some((e) => e.type === 'tool-call' || e.type === 'tool-input-start'),
    false,
  );
  assert.ok(
    events.some(
      (e) =>
        e.type === 'native-search' &&
        e.observation.type === 'activity' &&
        e.observation.state === 'started',
    ),
  );
  assert.ok(
    events.some(
      (e) =>
        e.type === 'native-search' &&
        e.observation.type === 'source' &&
        e.observation.url === 'https://example.com/source',
    ),
  );
});
