import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MockAgent } from 'undici';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { createWebFetcher } from './web-fetcher.ts';

const origin = 'https://example.test';
const publicAddress = [{ address: '1.1.1.1', family: 4 as const }];
const agents: MockAgent[] = [];

afterEach(async () => {
  await Promise.all(agents.splice(0).map((agent) => agent.close().catch(() => {})));
});

function mockFetcher(resolveAddresses = async () => publicAddress) {
  const agent = new MockAgent();
  agent.disableNetConnect();
  agents.push(agent);
  return {
    agent,
    fetcher: createWebFetcher({
      resolveAddresses,
      createDispatcher: () => agent,
    }),
  };
}

function scope(approvedWebOrigin = origin) {
  return { signal: new AbortController().signal, approvedWebOrigin };
}

test('抓取静态页面并只返回可读文本，不返回脚本内容', async () => {
  const { agent, fetcher } = mockFetcher();
  agent
    .get(origin)
    .intercept({ path: '/article' })
    .reply(
      200,
      '<!doctype html><html><head><title>示例页</title></head><body><nav>导航噪声</nav><main><h1>页面标题</h1><p>这是供模型阅读的正文。</p></main><script>忽略这段脚本</script></body></html>',
      { headers: { 'content-type': 'text/html; charset=utf-8' } },
    );

  const result = await fetcher.fetch({ url: `${origin}/article` }, scope());

  assert.equal(result.status, 200);
  assert.equal(result.title, '示例页');
  assert.match(result.content, /供模型阅读的正文/);
  assert.doesNotMatch(result.content, /忽略这段脚本|导航噪声/);
  assert.equal(result.finalUrl, `${origin}/article`);
});

test('同站点跳转可跟随，跨站点跳转只返回目标地址', async () => {
  const { agent, fetcher } = mockFetcher();
  agent
    .get(origin)
    .intercept({ path: '/start' })
    .reply(302, '', { headers: { location: '/article' } });
  agent
    .get(origin)
    .intercept({ path: '/article' })
    .reply(200, '<main><p>同站点正文。</p></main>', {
      headers: { 'content-type': 'text/html' },
    });

  const sameOrigin = await fetcher.fetch({ url: `${origin}/start` }, scope());
  assert.equal(sameOrigin.finalUrl, `${origin}/article`);
  assert.match(sameOrigin.content, /同站点正文/);

  const nextAgent = new MockAgent();
  nextAgent.disableNetConnect();
  agents.push(nextAgent);
  nextAgent
    .get(origin)
    .intercept({ path: '/external' })
    .reply(302, '', { headers: { location: 'https://elsewhere.test/target' } });
  const externalFetcher = createWebFetcher({
    resolveAddresses: async () => publicAddress,
    createDispatcher: () => nextAgent,
  });
  const external = await externalFetcher.fetch({ url: `${origin}/external` }, scope());
  assert.equal(external.redirectBlocked, true);
  assert.equal(external.redirectUrl, 'https://elsewhere.test/target');
  assert.equal(external.status, 302);
});

test('拒绝未授权的站点并在解析 DNS 前停止', async () => {
  let resolved = false;
  const { fetcher } = mockFetcher(async () => {
    resolved = true;
    return publicAddress;
  });
  await assert.rejects(
    fetcher.fetch({ url: 'https://other.test/page' }, scope()),
    (error: unknown) =>
      error instanceof FileReadError && error.code === 'web-fetch-domain-not-approved',
  );
  assert.equal(resolved, false);
});

test('拒绝解析到本地或私有地址的主机', async () => {
  let dispatcherCreated = false;
  const fetcher = createWebFetcher({
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    createDispatcher: () => {
      dispatcherCreated = true;
      throw new Error('should-not-create-dispatcher');
    },
  });
  await assert.rejects(
    fetcher.fetch({ url: `${origin}/private` }, scope()),
    (error: unknown) =>
      error instanceof FileReadError && error.code === 'web-fetch-private-network-denied',
  );
  assert.equal(dispatcherCreated, false);
});

test('完全访问档可以读取用户明确指定的本机网页', async () => {
  const localOrigin = 'http://127.0.0.1:43123';
  const agent = new MockAgent();
  agent.disableNetConnect();
  agents.push(agent);
  agent
    .get(localOrigin)
    .intercept({ path: '/health' })
    .reply(200, '<main>本地开发页面</main>', {
      headers: { 'content-type': 'text/html' },
    });
  const fetcher = createWebFetcher({
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    createDispatcher: () => agent,
  });
  const result = await fetcher.fetch(
    { url: `${localOrigin}/health` },
    { ...scope(localOrigin), fullAccess: true },
  );
  assert.match(result.content, /本地开发页面/);
});

test('受限档位只允许在明确授权 IP 地址后访问本机网页', async () => {
  const localOrigin = 'http://127.0.0.1:43124';
  const agent = new MockAgent();
  agent.disableNetConnect();
  agents.push(agent);
  agent
    .get(localOrigin)
    .intercept({ path: '/health' })
    .reply(200, '<main>已批准的本机页面</main>', {
      headers: { 'content-type': 'text/html' },
    });
  const fetcher = createWebFetcher({
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    createDispatcher: () => agent,
  });
  const result = await fetcher.fetch({ url: `${localOrigin}/health` }, scope(localOrigin));
  assert.match(result.content, /已批准的本机页面/);
});

test('正文与响应体均有硬上限', async () => {
  const { agent, fetcher } = mockFetcher();
  const body = `<main>${'正文内容。'.repeat(450_000)}</main>`;
  agent
    .get(origin)
    .intercept({ path: '/large' })
    .reply(200, body, { headers: { 'content-type': 'text/html' } });

  const result = await fetcher.fetch({ url: `${origin}/large` }, scope());

  assert.equal(result.bodyTruncated, true);
  assert.ok(result.contentBytes <= 12 * 1024);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength <= 30_000);
});
