import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithubDeviceProvider, GITHUB_CLIENT_ID } from './github-device.ts';

test('disabled device flow has an actionable redacted error', async () => {
  const provider = createGithubDeviceProvider(async () =>
    Response.json({ error: 'device_flow_disabled' }, { status: 400 }),
  );
  await assert.rejects(provider.start(), { code: 'connection-device-disabled' });
});

test('official device calls use public client identity, preserve polling errors and redact failures', async () => {
  const sent: Array<{ url: string; body: string }> = [];
  let error = 'authorization_pending';
  const provider = createGithubDeviceProvider(
    async (url, init) => {
      sent.push({ url: String(url), body: String(init?.body) });
      assert.equal(init?.redirect, 'error');
      const data = String(url).endsWith('/device/code')
        ? {
            device_code: 'opaque',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            interval: 5,
            expires_in: 900,
          }
        : error
          ? { error, error_description: 'sensitive diagnostic' }
          : {
              access_token: 'access-test',
              refresh_token: 'refresh-test',
              token_type: 'bearer',
              scope: '',
              expires_in: 28800,
              refresh_token_expires_in: 15897600,
            };
      return Response.json(data, { headers: { date: new Date().toUTCString() } });
    },
    () => 1000,
  );
  assert.equal((await provider.start()).user_code, 'ABCD-1234');
  assert.ok(sent[0]!.body.includes(GITHUB_CLIENT_ID));
  assert.equal(await provider.poll('opaque'), 'pending');
  error = 'slow_down';
  assert.equal(await provider.poll('opaque'), 'slow_down');
  error = 'access_denied';
  assert.equal(await provider.poll('opaque'), 'denied');
  error = 'unexpected';
  await assert.rejects(provider.poll('opaque'), {
    code: 'connection-device-outcome-unknown',
    message: 'connection-device-outcome-unknown',
  });
  error = '';
  const result = await provider.poll('opaque');
  assert.equal(typeof result, 'object');
  if (typeof result === 'object') assert.equal(result.expiresAt, 28801000);
  assert.equal((await provider.refresh('refresh-test')).accessToken, 'access-test');
  assert.ok(sent.every((entry) => !entry.body.includes('client_secret')));
});
