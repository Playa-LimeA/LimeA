import assert from 'node:assert/strict';
import test from 'node:test';
import { getOffering } from '@limea/model-catalog';
import { createModelDriver } from '../../../out/execution/backend/bootstrap/model-driver.js';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const offering = getOffering('minimax-cn-coding-plan/MiniMax-M3.1-Flash')!;
assert.ok(offering?.limits.maxOutputTokens);
const connection = {
  offeringId: offering.id,
  apiKey: 'fixture-only',
  protocol: 'anthropic' as const,
  baseURL: 'https://fixture.invalid',
  settings: {},
};
const messages = [{ role: 'user' as const, content: '核对请求额度' }];
const request = { messages, signal: new AbortController().signal };

test('真实 SDK 不再把 MiniMax 默认输出压到 4096，偏好在下一次请求生效', async () => {
  let maxOutputTokens: number | null = null;
  const sent: Record<string, unknown>[] = [];
  const driver = await createModelDriver(connection, undefined, {
    readModelPreferences: async () => ({ timeoutMs: 300000, retryCount: 2, maxOutputTokens }),
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(protocolStream('anthropic'), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  for (const value of [null, 12345, null]) {
    maxOutputTokens = value;
    const events = await Array.fromAsync(driver.stream(request));
    assert.equal(events.at(-1)?.type, 'finish');
  }
  assert.deepEqual(
    sent.map((v) => v['max_tokens']),
    [offering.limits.maxOutputTokens, 12345, offering.limits.maxOutputTokens],
  );
  assert.ok(driver.contextOutputReserve! < driver.maxOutputTokens!);
});

test('模型单独额度与全局上限取更小值，摘要维持独立的小预算', async () => {
  const sent: Record<string, unknown>[] = [];
  const driver = await createModelDriver(
    { ...connection, settings: { maxOutputTokens: 128 } },
    undefined,
    {
      readModelPreferences: async () => ({ timeoutMs: 300000, retryCount: 2, maxOutputTokens: 64 }),
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(protocolStream('anthropic'), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
  );
  await Array.fromAsync(driver.stream(request));
  await Array.fromAsync(
    driver.stream({ ...request, contextSummary: true, summaryMaxOutputTokens: 512 }),
  );
  assert.deepEqual(
    sent.map((v) => v['max_tokens']),
    [64, 512],
  );
});

test('自动额度按完整请求余量收窄，估算超窗不误拦截请求', async () => {
  const sent: Record<string, unknown>[] = [];
  const driver = await createModelDriver({ ...connection, contextWindow: 4096 }, undefined, {
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(protocolStream('anthropic'), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  await Array.fromAsync(driver.stream(request));
  assert.ok(Number(sent[0]!['max_tokens']) < 4096 * 0.95);
  assert.equal(driver.contextOutputReserve, 409);
  const events = await Array.fromAsync(
    driver.stream({ ...request, messages: [{ role: 'user', content: '中'.repeat(10000) }] }),
  );
  assert.equal(events.at(-1)?.type, 'finish');
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!['max_tokens'], 409);
});

test('思考档位与手动输出额度共用同一请求上限', async () => {
  let body: Record<string, unknown> = {};
  const driver = await createModelDriver(
    {
      ...connection,
      reasoningOverride: {
        protocol: 'anthropic',
        levels: ['deep'],
        defaultLevel: 'deep',
        allowOff: false,
        mapping: 'custom',
        patches: { deep: { thinking: { type: 'enabled', budget_tokens: 4096 } } },
      },
    },
    'deep',
    {
      readModelPreferences: async () => ({
        timeoutMs: 300000,
        retryCount: 2,
        maxOutputTokens: 8192,
      }),
      fetch: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(protocolStream('anthropic'), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
  );
  await Array.fromAsync(driver.stream(request));
  assert.equal(body['max_tokens'], 8192);
  assert.deepEqual(body['thinking'], { type: 'enabled', budget_tokens: 4096 });
});
