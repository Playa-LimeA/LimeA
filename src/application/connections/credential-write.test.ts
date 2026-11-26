import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalNotionWrite, createCredentialWriter } from './credential-write.ts';
import { canonicalDida365Write } from './providers/dida365-operations.ts';
import { canonicalBaiduNetdiskWrite } from './providers/baidu-netdisk-operations.ts';

const id = '11111111-1111-4111-8111-111111111111';
test('write policy allows only bounded Notion targets and hashes the approved request', () => {
  for (const [method, path] of [
    ['POST', '/v1/pages'],
    ['POST', '/v1/comments'],
    ['POST', '/v1/databases'],
    ['POST', '/v1/data_sources'],
    ['POST', '/v1/views'],
    ['POST', `/v1/pages/${id}/move`],
    ['PATCH', `/v1/pages/${id}`],
    ['PATCH', `/v1/blocks/${id}/children`],
    ['PATCH', `/v1/blocks/${id}`],
    ['PATCH', `/v1/pages/${id}/markdown`],
    ['PATCH', `/v1/views/${id}`],
    ['PATCH', `/v1/comments/${id}`],
    ['DELETE', `/v1/blocks/${id}`],
    ['DELETE', `/v1/views/${id}`],
    ['DELETE', `/v1/comments/${id}`],
  ])
    assert.equal(
      canonicalNotionWrite({
        method,
        path,
        ...(method === 'DELETE' ? {} : { body: { title: 'hello' } }),
      }).path,
      path,
    );
  for (const invalid of [
    { method: 'POST', path: 'https://evil.test/v1/pages', body: {} },
    { method: 'POST', path: '/v1/oauth/token', body: {} },
    { method: 'POST', path: '/v1/pages?x=1', body: {} },
    { method: 'PATCH', path: '/v1/pages/../../oauth/token', body: {} },
    { method: 'POST', path: '/v1/pages', body: { text: 'a'.repeat(24001) } },
    { method: 'POST', path: '/v1/pages', body: { allow_async: true } },
    { method: 'PATCH', path: `/v1/pages/${id}/markdown`, body: { allow_async: true } },
    { method: 'DELETE', path: `/v1/blocks/${id}`, body: {} },
    { method: 'POST', path: '/v1/pages', body: {}, headers: { Authorization: 'bad' } },
  ])
    assert.throws(() => canonicalNotionWrite(invalid), { code: 'connection-invalid-write' });
  const a = canonicalNotionWrite({ method: 'POST', path: '/v1/pages', body: { text: 'one' } });
  const b = canonicalNotionWrite({ method: 'POST', path: '/v1/pages', body: { text: 'two' } });
  assert.notEqual(a.hash, b.hash);
});
test('writer dispatches exactly once with fixed credential destination and refuses redirects', async () => {
  const operation = canonicalNotionWrite({
    method: 'POST',
    path: '/v1/pages',
    body: { title: 'hello' },
  });
  let calls = 0;
  const writer = createCredentialWriter(async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.notion.com/v1/pages');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer token');
    assert.equal(init?.body, JSON.stringify({ title: 'hello' }));
    return Response.json({ id: 'page' });
  });
  const result = await writer(operation, 'token', new AbortController().signal);
  assert.deepEqual(JSON.parse(result.body), { id: 'page' });
  assert.equal(calls, 1);
});
for (const [status, code] of [
  [400, 'connection-write-rejected'],
  [401, 'connection-reauthorization-required'],
  [403, 'connection-capability-denied'],
  [404, 'connection-object-unavailable'],
  [429, 'connection-rate-limited'],
  [503, 'connection-write-unknown'],
] as const) {
  test(`HTTP ${status} is classified without retry or response disclosure`, async () => {
    let calls = 0;
    const writer = createCredentialWriter(async () => {
      calls++;
      return new Response('private upstream text', { status });
    });
    const operation = canonicalNotionWrite({
      method: 'POST',
      path: '/v1/pages',
      body: { title: 'hello' },
    });
    await assert.rejects(writer(operation, 'private-token', new AbortController().signal), {
      code,
    });
    assert.equal(calls, 1);
  });
}
test('write digest canonicalizes nested object ordering while preserving array ordering', () => {
  const a = canonicalNotionWrite({
    method: 'POST',
    path: '/v1/pages',
    body: { b: 2, a: { y: 1, x: 2 }, children: [{ z: 1, a: 2 }, 'tail'] },
  });
  const b = canonicalNotionWrite({
    method: 'POST',
    path: '/v1/pages',
    body: { children: [{ a: 2, z: 1 }, 'tail'], a: { x: 2, y: 1 }, b: 2 },
  });
  const c = canonicalNotionWrite({
    method: 'POST',
    path: '/v1/pages',
    body: { children: ['tail', { a: 2, z: 1 }], a: { x: 2, y: 1 }, b: 2 },
  });
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, c.hash);
  assert.notEqual(a.bodyText, b.bodyText);
});

test('writer accepts 200 OK empty body responses without marking the write unknown', async () => {
  const operation = canonicalDida365Write({
    method: 'POST',
    path: '/open/v1/project/inbox/task/task_1/complete',
  });
  const writer = createCredentialWriter(async (url, init) => {
    assert.equal(url, 'https://api.dida365.com/open/v1/project/inbox/task/task_1/complete');
    assert.equal(new Headers(init?.headers).get('content-type'), null);
    assert.equal(init?.body, undefined);
    return new Response(null, { status: 200 });
  }, 'dida365');
  const result = await writer(operation, 'dida-token', new AbortController().signal);
  assert.deepEqual(result, { status: 200, headers: {}, body: '' });
});

test('Baidu Netdisk writer sends form body with query access_token, checks errno and redacts network errors', async () => {
  const op = canonicalBaiduNetdiskWrite({
    method: 'POST',
    path: '/rest/2.0/xpan/file/create_dir',
    body: { path: '/apps/LimeA/Docs' },
  });
  const okWriter = createCredentialWriter(async (url, init) => {
    assert.equal(
      url,
      'https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=baidu-secret-token',
    );
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('user-agent'), 'pan.baidu.com');
    assert.equal(headers.get('content-type'), 'application/x-www-form-urlencoded');
    const form = new URLSearchParams(String(init?.body));
    assert.equal(form.get('path'), '/apps/LimeA/Docs');
    assert.equal(form.get('isdir'), '1');
    return Response.json({ errno: 0, fs_id: 123456 });
  }, 'baidu-netdisk');
  const reply = await okWriter(op, 'baidu-secret-token', new AbortController().signal);
  assert.equal(reply.status, 200);

  const authFailWriter = createCredentialWriter(
    async () => Response.json({ errno: 110, errmsg: 'invalid token' }),
    'baidu-netdisk',
  );
  await assert.rejects(authFailWriter(op, 'baidu-secret-token', new AbortController().signal), {
    code: 'connection-reauthorization-required',
  });

  const partialWriter = createCredentialWriter(
    async () => Response.json({ errno: 12, info: [] }),
    'baidu-netdisk',
  );
  await assert.rejects(partialWriter(op, 'baidu-secret-token', new AbortController().signal), {
    code: 'connection-write-unknown',
  });

  const leakyWriter = createCredentialWriter(async (url) => {
    throw new TypeError(`fetch failed for ${String(url)}`);
  }, 'baidu-netdisk');
  await assert.rejects(
    leakyWriter(op, 'baidu-secret-token', new AbortController().signal),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'connection-write-unknown');
      assert.doesNotMatch(String(error), /baidu-secret-token/);
      assert.equal((error as { cause?: unknown }).cause, undefined);
      return true;
    },
  );
});
