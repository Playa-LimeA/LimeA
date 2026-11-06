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
    { ...base, body: JSON.stringify({ filter: { property: 'object', value: 'data_source' } }) },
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
