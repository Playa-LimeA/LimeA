import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCredentialRequest, createCredentialRequester } from './credential-request.ts';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
const base: ConnectionHttpRequest = {
  provider: 'notion',
  url: 'https://api.notion.com/v1/search',
  method: 'POST',
  body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 20 }),
};
const id = '11111111-1111-4111-8111-111111111111';
test('read policy rejects writes, token overrides, external targets and pagination expansion before dispatch', async () => {
  const denied: ConnectionHttpRequest[] = [
    { ...base, url: 'https://evil.test/v1/search' },
    { ...base, url: 'https://api.notion.com@evil.test/v1/search' },
    { ...base, url: 'https://api.notion.com/v1/oauth/token' },
    { ...base, url: 'https://api.notion.com/v1/pages' },
    { ...base, headers: { Authorization: 'Bearer stolen' } },
    { ...base, headers: { Cookie: 'session=stolen' } },
    {
      ...base,
      body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 100 }),
    },
    { ...base, url: `https://api.notion.com/v1/blocks/${id}/children`, method: 'POST' },
    {
      provider: 'notion',
      url: `https://api.notion.com/v1/blocks/${id}/children?page_size=100`,
      method: 'GET',
    },
    {
      provider: 'notion',
      url: `https://api.notion.com/v1/blocks/${id}/children?page_size=1&page_size=2`,
      method: 'GET',
    },
    { ...base, url: 'https://api.notion.com/v1/search#fragment' },
  ];
  let calls = 0;
  const read = createCredentialRequester(async () => {
    calls++;
    return Response.json({});
  });
  for (const input of denied)
    await assert.rejects(read(input, 'secret', new AbortController().signal), {
      code: 'connection-invalid-read',
    });
  assert.equal(calls, 0);
  assert.equal(
    checkCredentialRequest({
      provider: 'notion',
      url: `https://api.notion.com/v1/pages/${id}`,
      method: 'GET',
    }),
    'page',
  );
  assert.equal(
    checkCredentialRequest({
      provider: 'notion',
      url: `https://api.notion.com/v1/blocks/${id}/children?page_size=1&start_cursor=opaque`,
      method: 'GET',
    }),
    'children',
  );
});
test('bounded data source queries and metadata reads cannot be used to dispatch writes', () => {
  const request = (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): ConnectionHttpRequest => ({
    provider: 'notion',
    method,
    url: `https://api.notion.com${path}`,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal(
    checkCredentialRequest(
      request('POST', '/v1/search', {
        filter: { property: 'object', value: 'data_source' },
        page_size: 20,
      }),
    ),
    'search',
  );
  for (const path of [`/v1/databases/${id}`, `/v1/data_sources/${id}`, `/v1/blocks/${id}`])
    assert.equal(checkCredentialRequest(request('GET', path)), 'page');
  assert.equal(
    checkCredentialRequest(
      request('POST', `/v1/data_sources/${id}/query`, {
        page_size: 20,
        filter: { property: 'Status', status: { equals: 'Done' } },
      }),
    ),
    'search',
  );
  assert.equal(
    checkCredentialRequest(request('GET', `/v1/comments?block_id=${id}&page_size=50`)),
    'children',
  );
  for (const invalid of [
    request('POST', `/v1/data_sources/${id}/query`, { page_size: 21 }),
    request('POST', `/v1/data_sources/${id}/query`, { page_size: 20, unknown: true }),
    request('POST', `/v1/data_sources/${id}/query?other=true`, {}),
    request('GET', `/v1/comments?block_id=${id}&block_id=${id}`),
    request('GET', '/v1/comments?block_id=not-a-uuid'),
    request('POST', '/v1/comments', { parent: { page_id: id }, rich_text: [] }),
    request('POST', '/v1/pages', { parent: { page_id: id } }),
    request('POST', `/v1/blocks/${id}/children`, { children: [] }),
    {
      provider: 'notion',
      method: 'PATCH',
      url: `https://api.notion.com/v1/pages/${id}`,
      body: '{}',
    } as unknown as ConnectionHttpRequest,
  ])
    assert.throws(() => checkCredentialRequest(invalid), { code: 'connection-invalid-read' });
});
test('additional Notion read routes restrict path segments, parameters and page sizes', () => {
  const check = (path: string) =>
    checkCredentialRequest({
      provider: 'notion',
      method: 'GET',
      url: `https://api.notion.com${path}`,
    });
  for (const path of [
    `/v1/users/${id}`,
    '/v1/users/me',
    `/v1/comments/${id}`,
    `/v1/views/${id}`,
    `/v1/pages/${id}/markdown`,
  ])
    assert.equal(check(path), 'page');
  for (const path of [
    '/v1/users?page_size=20',
    `/v1/views?database_id=${id}&page_size=20`,
    `/v1/views?data_source_id=${id}`,
    `/v1/data_sources/${id}/templates?name=Weekly&page_size=20`,
    `/v1/pages/${id}/properties/a%3Eb?page_size=20`,
  ])
    assert.equal(check(path), 'children');
  for (const path of [
    '/v1/users?page_size=51',
    '/v1/users?unknown=x',
    '/v1/views',
    `/v1/views?database_id=${id}&data_source_id=${id}`,
    `/v1/views?database_id=${id}&database_id=${id}`,
    `/v1/pages/${id}/properties/%2Fescape`,
    `/v1/pages/${id}/properties/%2558`,
    `/v1/pages/${id}/markdown?unknown=x`,
    `/v1/data_sources/${id}/templates?name=${'x'.repeat(257)}`,
  ])
    assert.throws(() => check(path), { code: 'connection-invalid-read' });
});
test('credentials stay in the transport, redirects are forbidden and headers returned to plugins are filtered', async () => {
  const read = createCredentialRequester(async (url, init) => {
    assert.equal(String(url), base.url);
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer private-token');
    return Response.json(
      { results: [] },
      { headers: { 'set-cookie': 'private-cookie', 'x-private': 'hidden' } },
    );
  });
  const result = await read(base, 'private-token', new AbortController().signal);
  assert.deepEqual(result, {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: '{"results":[]}',
  });
  assert.doesNotMatch(JSON.stringify(result), /private|hidden/);
});
for (const [status, code] of [
  [401, 'connection-reauthorization-required'],
  [403, 'connection-capability-denied'],
  [404, 'connection-object-unavailable'],
  [429, 'connection-rate-limited'],
] as const) {
  test(`HTTP ${status} is redacted without replay`, async () => {
    let calls = 0;
    const read = createCredentialRequester(async () => {
      calls++;
      return new Response('secret response', { status });
    });
    await assert.rejects(read(base, 'private-token', new AbortController().signal), { code });
    assert.equal(calls, 1);
  });
}
test('oversized and cancelled responses are discarded', async () => {
  const read = createCredentialRequester(async () => new Response('x'.repeat(1024 * 1024 + 1)));
  await assert.rejects(read(base, 'token', new AbortController().signal), {
    code: 'connection-response-too-large',
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(read(base, 'token', controller.signal));
});

test('Baidu Netdisk read injects query access_token without mutating input or leaking on errno failure', async () => {
  const input: ConnectionHttpRequest = {
    provider: 'baidu-netdisk',
    method: 'GET',
    url: 'https://pan.baidu.com/api/quota?checkfree=1',
  };
  const readOk = createCredentialRequester(async (url, init) => {
    assert.equal(url, 'https://pan.baidu.com/api/quota?checkfree=1&access_token=baidu-read-secret');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('content-type'), null);
    assert.equal(headers.get('user-agent'), 'pan.baidu.com');
    return Response.json({ errno: 0, total: 1000, used: 200 });
  });
  const ok = await readOk(input, 'baidu-read-secret', new AbortController().signal);
  assert.equal(ok.status, 200);
  assert.equal(input.url, 'https://pan.baidu.com/api/quota?checkfree=1');

  const readExpired = createCredentialRequester(async () =>
    Response.json({ errno: 31045, errmsg: 'user not exists' }),
  );
  await assert.rejects(readExpired(input, 'baidu-read-secret', new AbortController().signal), {
    code: 'connection-reauthorization-required',
  });
});
