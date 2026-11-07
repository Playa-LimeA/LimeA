import assert from 'node:assert/strict';
import test from 'node:test';
import { createGatewayClient } from './gateway-client.ts';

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
