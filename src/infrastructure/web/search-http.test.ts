import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createSearchHttp } from './search-http.ts';
async function serverFixture() {
  const calls: { url: string; authorization: string | undefined }[] = [];
  const server = createServer((request, response) => {
    calls.push({ url: request.url ?? '', authorization: request.headers.authorization });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/quota') {
      response.writeHead(402);
      response.end(JSON.stringify({ message: 'password=secret api_key=secret' }));
    } else if (request.url === '/redirect') {
      response.writeHead(302, { location: '/leak' });
      response.end('{}');
    } else if (request.url === '/large')
      response.end(JSON.stringify({ data: 'x'.repeat(1024 * 1024) }));
    else if (request.url === '/wait') {
      response.on('close', () => {});
    } else response.end('{"code":0}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/`;
  return {
    endpoint,
    calls,
    client: (signal = new AbortController().signal) =>
      createSearchHttp({ endpoint, approvedOrigin: new URL(endpoint).origin, signal }),
    async close() {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
test('搜索错误不暴露 402 正文；带密钥的跳转不跟随', async () => {
  const fixture = await serverFixture();
  try {
    await assert.rejects(fixture.client().post('quota', {}, { Authorization: 'Bearer test-key' }), {
      code: 'search-quota-exhausted',
      message: 'search-quota-exhausted',
    });
    await assert.rejects(
      fixture.client().post('redirect', {}, { Authorization: 'Bearer test-key' }),
      { code: 'search-redirect-denied' },
    );
    assert.deepEqual(
      fixture.calls.map((c) => c.url),
      ['/quota', '/redirect'],
    );
  } finally {
    await fixture.close();
  }
});
test('响应体有硬上限，拒绝绝对地址和同调用第二次请求', async () => {
  const fixture = await serverFixture();
  try {
    await assert.rejects(fixture.client().post('large', {}), { code: 'search-response-too-large' });
    await assert.rejects(fixture.client().post('https://other.example/leak', {}), {
      code: 'search-invalid-endpoint',
    });
    const client = fixture.client();
    assert.deepEqual(await client.post('ok', {}), { code: 0 });
    await assert.rejects(client.post('ok', {}), { code: 'search-request-limit' });
    assert.equal(fixture.calls.filter((c) => c.url === '/ok').length, 1);
  } finally {
    await fixture.close();
  }
});
test('取消停止等待响应；未授权地址在网络前被拒绝', async () => {
  const fixture = await serverFixture();
  try {
    assert.throws(
      () =>
        createSearchHttp({
          endpoint: fixture.endpoint,
          approvedOrigin: 'https://other.example',
          signal: new AbortController().signal,
        }),
      { code: 'search-domain-not-approved' },
    );
    const controller = new AbortController();
    const pending = fixture.client(controller.signal).post('wait', {});
    const rejected = assert.rejects(pending);
    controller.abort();
    await rejected;
  } finally {
    await fixture.close();
  }
});
