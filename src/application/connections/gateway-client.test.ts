import assert from 'node:assert/strict';
import test from 'node:test';
import { createGatewayClient } from './gateway-client.ts';

test('Notion, Google, Todoist, Dida365 and Baidu Netdisk requests use the custom gateway origin without following redirects', async () => {
  for (const registration of ['notion', 'google', 'todoist', 'dida365', 'baidu-netdisk'] as const) {
    const path = `/v1/registrations/${registration}/authorizations`;
    const client = createGatewayClient(async (url, init) => {
      assert.equal(url, `https://oauth.playalimea.cn${path}`);
      assert.equal(init?.redirect, 'error');
      return Response.json({
        protocolVersion: 1,
        id: 'a.example',
        kind: 'authorization',
        registrationId: registration,
        gatewayId: 'limea-oauth-relay',
        registrationVersion: '1',
        status: 'pending',
        certainty: 'not_sent',
        expiresAt: Date.now() + 60_000,
      });
    }, registration);
    assert.equal((await client.post(path, {})).registrationId, registration);
  }
});

test('gateway client refuses arbitrary paths, oversized bodies, HTTP errors and foreign registrations', async () => {
  const path = '/v1/registrations/notion/authorizations';
  let calls = 0;
  const client = createGatewayClient(async () => {
    calls++;
    return new Response('x'.repeat(65537));
  });
  await assert.rejects(client.post('/v1/registrations/other/authorizations', {}), {
    code: 'connection-gateway-path',
  });
  await assert.rejects(
    createGatewayClient(async () => Response.json({}), 'todoist').post(
      '/v1/registrations/google/authorizations',
      {},
    ),
    { code: 'connection-gateway-path' },
  );
  assert.equal(calls, 0);
  await assert.rejects(client.post(path, {}), { code: 'connection-gateway-unavailable' });
  await assert.rejects(
    createGatewayClient(async () => new Response('{}', { status: 403 })).post(path, {}),
    { code: 'connection-record-unavailable' },
  );
  await assert.rejects(
    createGatewayClient(async () =>
      Response.json({ protocolVersion: 1, registrationId: 'other' }),
    ).post(path, {}),
    { code: 'connection-gateway-unavailable' },
  );
});

test('429 starts a bounded cooldown instead of polling the rate-limited gateway every few seconds', async () => {
  let calls = 0;
  const client = createGatewayClient(async () => {
    calls++;
    return new Response('{}', { status: 429, headers: { 'Retry-After': '60' } });
  });
  for (let i = 0; i < 3; i++)
    await assert.rejects(client.post('/v1/registrations/notion/authorizations', {}), {
      code: 'connection-rate-limited',
    });
  assert.equal(calls, 1);
});
