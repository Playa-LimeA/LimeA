import { env, exports } from 'cloudflare:workers';
import { runInDurableObject, runDurableObjectAlarm, evictDurableObject } from 'cloudflare:test';
import { setupNetwork } from '@msw/cloudflare';
import { http, HttpResponse } from 'msw';
import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { settings, requireDispatch } from '../src/configuration.ts';
import { digest, randomSecret, seal, unseal } from '../src/crypto.ts';
import { type Transaction, AUTH_TTL, RESULT_TTL } from '../src/protocol.ts';

const base = 'https://relay.example';
const network = setupNetwork();
let expectedRequests = 0;
let actualRequests = 0;
let unexpectedRequests = 0;
const tokens = {
  access_token: 'test-access',
  refresh_token: 'test-refresh',
  bot_id: 'bot',
  workspace_id: 'workspace',
  workspace_name: 'Test workspace',
  owner: { user: { id: 'user' } },
};
let address = 0;
function headers() {
  return { 'Content-Type': 'application/json', 'CF-Connecting-IP': `192.0.2.${++address}` };
}
async function post(path: string, body: unknown) {
  const response = await exports.default.fetch(`${base}${path}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  // Drain the RPC response before eviction tests; an unread stream keeps its request alive.
  return new Response(await response.arrayBuffer(), {
    status: response.status,
    headers: response.headers,
  });
}
async function begin() {
  const verifier = randomSecret();
  const input = {
    protocolVersion: 1,
    requestId: crypto.randomUUID(),
    createdAt: Date.now(),
    deliveryChallenge: await digest(verifier),
    permissionSet: 'notion-read',
  };
  const response = await post('/v1/registrations/notion/authorizations', input);
  expect(response.status).toBe(200);
  const data = await response.json<any>();
  return {
    verifier,
    input,
    data,
    state: new URL(data.authorizationUrl).searchParams.get('state')!,
  };
}
async function callback(state: string, suffix = '&code=test-code') {
  const response = await exports.default.fetch(
    `${base}/v1/registrations/notion/callback?state=${state}${suffix}`,
    { headers: headers() },
  );
  return new Response(await response.arrayBuffer(), {
    status: response.status,
    headers: response.headers,
  });
}
function upstream(body: unknown = tokens, status = 200, path = '/v1/oauth/token') {
  expectedRequests++;
  network.use(
    http.post(
      `https://api.notion.com${path}`,
      async ({ request }) => {
        actualRequests++;
        expect(request.headers.get('Authorization')).toBe(
          `Basic ${btoa('test-client:test-client-secret')}`,
        );
        expect(request.headers.get('Notion-Version')).toBe('2026-03-11');
        const input = (await request.json()) as Record<string, unknown>;
        if (path.endsWith('/revoke')) expect(input.token).toBeDefined();
        else expect(['authorization_code', 'refresh_token']).toContain(input.grant_type);
        return HttpResponse.json(body as Record<string, unknown>, { status });
      },
      { once: true },
    ),
  );
}
function result(id: string, verifier: string, kind = 'authorizations') {
  return post(`/v1/${kind}/${id}/result`, { deliveryVerifier: verifier });
}
function stub(id: string) {
  return exports.OAuthTransaction.getByName(`1:notion:${id}`);
}
async function stored(id: string) {
  return runInDurableObject(stub(id), async (_instance, state) =>
    state.storage.get<Transaction>('record'),
  );
}
async function age(id: string, values: Partial<Transaction>) {
  await runInDurableObject(stub(id), async (_instance, state) => {
    const record = await state.storage.get<Transaction>('record');
    await state.storage.put('record', { ...record!, ...values });
    await state.storage.setAlarm(Date.now() + 60_000);
  });
}

beforeAll(() => network.enable());
beforeEach(() =>
  network.use(
    http.all('*', () => {
      unexpectedRequests++;
      return HttpResponse.error();
    }),
  ),
);
afterEach(() => {
  const counts = [actualRequests, expectedRequests, unexpectedRequests];
  network.resetHandlers();
  expectedRequests = 0;
  actualRequests = 0;
  unexpectedRequests = 0;
  expect(counts[0]).toBe(counts[1]);
  expect(counts[2]).toBe(0);
});
afterAll(() => network.disable());

describe('authorization and delivery', () => {
  it('returns only public health metadata', async () => {
    const response = await exports.default.fetch(`${base}/health`);
    expect(await response.json()).toEqual({ protocolVersion: 1, status: 'ready' });
  });
  it('reuses the original URL on a lost creation response, without storing it in plaintext', async () => {
    const flow = await begin();
    const repeated = await post('/v1/registrations/notion/authorizations', flow.input);
    expect(await repeated.json()).toEqual(flow.data);
    const persisted = JSON.stringify(await stored(flow.data.id));
    expect(persisted).not.toContain(flow.state);
    expect(persisted).not.toContain(flow.verifier);
    const conflict = await post('/v1/registrations/notion/authorizations', {
      ...flow.input,
      deliveryChallenge: await digest(randomSecret()),
    });
    expect(conflict.status).toBe(409);
  });
  it('requires the independent delivery proof and returns the same result until ack', async () => {
    const flow = await begin();
    upstream();
    const browser = await callback(flow.state);
    expect(browser.status).toBe(200);
    expect(browser.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(await browser.text()).not.toContain('test-access');
    expect((await result(flow.data.id, randomSecret())).status).toBe(403);
    const first = await (await result(flow.data.id, flow.verifier)).json<any>();
    expect(first.result.accessToken).toBe('test-access');
    expect(first.result.expiresAt).toBeNull();
    expect(first.result.expiryKnowledge).toBe('unknown');
    expect(await (await result(flow.data.id, flow.verifier)).json()).toEqual(first);
    expect(JSON.stringify(await stored(flow.data.id))).not.toContain('test-access');
    await evictDurableObject(stub(flow.data.id));
    expect(await (await result(flow.data.id, flow.verifier)).json()).toEqual(first);
    expect(
      (
        await post(`/v1/authorizations/${flow.data.id}/ack`, {
          deliveryVerifier: flow.verifier,
          resultVersion: crypto.randomUUID(),
        })
      ).status,
    ).toBe(409);
    const ack = { deliveryVerifier: flow.verifier, resultVersion: first.resultVersion };
    expect((await post(`/v1/authorizations/${flow.data.id}/ack`, ack)).status).toBe(200);
    expect((await post(`/v1/authorizations/${flow.data.id}/ack`, ack)).status).toBe(200);
    expect((await stored(flow.data.id))?.material).toBeUndefined();
    expect((await (await result(flow.data.id, flow.verifier)).json<any>()).status).toBe('acked');
    const recreated = await (
      await post('/v1/registrations/notion/authorizations', flow.input)
    ).json<any>();
    expect(recreated.result).toBeUndefined();
  });
  it('claims a callback once even under concurrent duplicate delivery', async () => {
    const flow = await begin();
    upstream();
    const responses = await Promise.all([callback(flow.state), callback(flow.state)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    expect((await stored(flow.data.id))?.status).toBe('ready');
  });
  it('rejects ambiguous callback parameters without consuming a pending authorization', async () => {
    const flow = await begin();
    for (const suffix of [
      '&code=a&code=b',
      '&code=a&error=access_denied',
      '&code=a&error=',
      '&error=',
      '&code=',
      '&code=a&redirect_uri=https://evil.example',
    ]) {
      expect((await callback(flow.state, suffix)).status).toBe(400);
    }
    expect((await stored(flow.data.id))?.status).toBe('pending');
    expect((await callback(`${flow.data.id}.${randomSecret()}`)).status).toBe(400);
  });
  it('records denial and never lets a later code restart that transaction', async () => {
    const flow = await begin();
    await callback(flow.state, '&error=access_denied');
    expect((await stored(flow.data.id))?.error).toBe('authorization_denied');
    expect((await callback(flow.state)).status).toBe(400);
  });
  it('cancels pending authorization and refuses late callbacks', async () => {
    const flow = await begin();
    expect(
      (await post(`/v1/authorizations/${flow.data.id}/cancel`, { deliveryVerifier: flow.verifier }))
        .status,
    ).toBe(200);
    expect((await callback(flow.state)).status).toBe(400);
    expect((await stored(flow.data.id))?.material).toBeUndefined();
  });
  it('revokes a ready cancelled result once and never delivers it again', async () => {
    const flow = await begin();
    upstream();
    await callback(flow.state);
    upstream({}, 200, '/v1/oauth/revoke');
    const cancelled = await post(`/v1/authorizations/${flow.data.id}/cancel`, {
      deliveryVerifier: flow.verifier,
    });
    expect((await cancelled.json<any>()).cleanup).toBe('confirmed');
    await post(`/v1/authorizations/${flow.data.id}/cancel`, { deliveryVerifier: flow.verifier });
    expect((await (await result(flow.data.id, flow.verifier)).json<any>()).result).toBeUndefined();
  });
  it('does not revive a cancelled transaction when an in-flight exchange completes', async () => {
    const flow = await begin();
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatched = new Promise<void>((resolve) => {
      entered = resolve;
    });
    expectedRequests++;
    network.use(
      http.post(
        'https://api.notion.com/v1/oauth/token',
        async () => {
          actualRequests++;
          entered();
          await pending;
          return HttpResponse.json(tokens);
        },
        { once: true },
      ),
    );
    const completion = callback(flow.state);
    await dispatched;
    try {
      const cancelled = await post(`/v1/authorizations/${flow.data.id}/cancel`, {
        deliveryVerifier: flow.verifier,
      });
      expect((await cancelled.json<any>()).status).toBe('cancelled');
      upstream({}, 200, '/v1/oauth/revoke');
    } finally {
      release();
    }
    await completion;
    const final = await (await result(flow.data.id, flow.verifier)).json<any>();
    expect(final.status).toBe('cancelled');
    expect(final.cleanup).toBe('confirmed');
    expect(final.result).toBeUndefined();
  });
  it('keeps failed cleanup unconfirmed across duplicate cancellation and restart', async () => {
    const flow = await begin();
    upstream();
    await callback(flow.state);
    upstream({ error: 'unavailable' }, 503, '/v1/oauth/revoke');
    const cancelled = await post(`/v1/authorizations/${flow.data.id}/cancel`, {
      deliveryVerifier: flow.verifier,
    });
    expect((await cancelled.json<any>()).cleanup).toBe('unconfirmed');
    await evictDurableObject(stub(flow.data.id));
    await post(`/v1/authorizations/${flow.data.id}/cancel`, { deliveryVerifier: flow.verifier });
    expect((await stored(flow.data.id))?.cleanup).toBe('unconfirmed');
  });
  it('rearms an early cleanup alarm without exchanging any code', async () => {
    const flow = await begin();
    await runDurableObjectAlarm(stub(flow.data.id));
    const alarm = await runInDurableObject(stub(flow.data.id), (_instance, state) =>
      state.storage.getAlarm(),
    );
    expect(alarm).toBe(flow.data.expiresAt);
  });
  it('expires results, purges tombstones, and rejects replay after purge', async () => {
    const flow = await begin();
    upstream();
    await callback(flow.state);
    await age(flow.data.id, { expiresAt: Date.now() - 1 });
    await runDurableObjectAlarm(stub(flow.data.id));
    expect((await stored(flow.data.id))?.status).toBe('expired');
    expect((await stored(flow.data.id))?.material).toBeUndefined();
    await age(flow.data.id, { purgeAt: Date.now() - 1 });
    await runDurableObjectAlarm(stub(flow.data.id));
    expect(await stored(flow.data.id)).toBeUndefined();
    expect(
      (
        await post('/v1/registrations/notion/authorizations', {
          ...flow.input,
          createdAt: Date.now() - AUTH_TTL - 1,
        })
      ).status,
    ).toBe(400);
  });
  it('recovers a persisted exchanging intent as unknown instead of replaying it', async () => {
    const flow = await begin();
    await age(flow.data.id, {
      status: 'exchanging',
      certainty: 'unknown',
      material: undefined,
      dispatchedAt: Date.now() - 31_000,
      expiresAt: Date.now() - 1,
    });
    await evictDurableObject(stub(flow.data.id));
    await runDurableObjectAlarm(stub(flow.data.id));
    const response = await (await result(flow.data.id, flow.verifier)).json<any>();
    expect(response.status).toBe('unknown');
    expect((await callback(flow.state)).status).toBe(400);
  });
});

describe('refresh, revocation and upstream failures', () => {
  async function operation(kind: 'refresh' | 'revoke') {
    const verifier = randomSecret();
    const input = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(verifier),
      operation: kind,
      token: 'test-old-token',
    };
    const response = await post('/v1/registrations/notion/token-operations', input);
    expect(response.status).toBe(200);
    return { verifier, input, data: await response.json<any>() };
  }
  it('refreshes exactly once and exposes rotated credentials only through proof-protected retrieval', async () => {
    upstream();
    const flow = await operation('refresh');
    expect(flow.data.result).toBeUndefined();
    expect(flow.data.status).toBe('ready');
    await post('/v1/registrations/notion/token-operations', flow.input);
    const received = await (
      await result(flow.data.id, flow.verifier, 'token-operations')
    ).json<any>();
    expect(received.result.refreshToken).toBe('test-refresh');
    expect(JSON.stringify(await stored(flow.data.id))).not.toContain('test-old-token');
    expect(
      (
        await post('/v1/registrations/notion/token-operations', {
          ...flow.input,
          token: 'different',
        })
      ).status,
    ).toBe(409);
  });
  it('uses the revocation endpoint and retains a retrievable success receipt', async () => {
    upstream({}, 200, '/v1/oauth/revoke');
    const flow = await operation('revoke');
    expect(
      (await (await result(flow.data.id, flow.verifier, 'token-operations')).json<any>()).result,
    ).toEqual({ revoked: true });
  });
  it('never automatically retries a failed or uncertain token operation', async () => {
    for (const status of [400, 429, 500, 503]) {
      upstream(
        { object: 'error', status, code: 'invalid_grant', message: 'secret-provider-message' },
        status,
      );
      const flow = await operation('refresh');
      expect(flow.data.certainty).toBe(status < 500 ? 'rejected' : 'unknown');
      const retried = await post('/v1/registrations/notion/token-operations', flow.input);
      expect(await retried.text()).not.toContain('secret-provider-message');
    }
  });
  it('treats a malformed success response as unknown and never replays the rotation', async () => {
    upstream({ access_token: 'new-token-without-rotated-refresh' });
    const flow = await operation('refresh');
    expect(flow.data.status).toBe('unknown');
    await post('/v1/registrations/notion/token-operations', flow.input);
  });
  it('rejects oversized upstream data and redirects without forwarding credentials', async () => {
    upstream({ access_token: 'x'.repeat(70_000) });
    expect((await operation('refresh')).data.status).toBe('unknown');
    expectedRequests++;
    network.use(
      http.post(
        'https://api.notion.com/v1/oauth/token',
        () => {
          actualRequests++;
          return new HttpResponse('', {
            status: 302,
            headers: { Location: 'https://evil.example/token' },
          });
        },
        { once: true },
      ),
    );
    expect((await operation('refresh')).data.status).toBe('unknown');
  });
  it('records a lost upstream response as unknown and never resends it', async () => {
    expectedRequests++;
    network.use(
      http.post(
        'https://api.notion.com/v1/oauth/token',
        () => {
          actualRequests++;
          return HttpResponse.error();
        },
        { once: true },
      ),
    );
    const flow = await operation('refresh');
    expect(flow.data.status).toBe('unknown');
    await evictDurableObject(stub(flow.data.id));
    await post('/v1/registrations/notion/token-operations', flow.input);
  });
});

describe('request boundaries and cryptography', () => {
  it('rejects missing configuration and supports a dispatch kill switch', () => {
    expect(() => settings({})).toThrow('configuration_error');
    expect(() => requireDispatch(settings({ ...env, DISPATCH_ENABLED: 'false' }))).toThrow(
      'registration_disabled',
    );
    expect(() => settings({ ...env, PUBLIC_ORIGIN: 'https://relay.example/path' })).toThrow(
      'configuration_error',
    );
  });
  it('enforces the source creation limit before allocating a transaction', async () => {
    for (let index = 0; index < 13; index++) {
      const response = await exports.default.fetch(
        `${base}/v1/registrations/notion/authorizations`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.123' },
          body: JSON.stringify({
            protocolVersion: 1,
            requestId: crypto.randomUUID(),
            createdAt: Date.now(),
            deliveryChallenge: await digest(randomSecret()),
            permissionSet: 'notion-read',
          }),
        },
      );
      expect(response.status).toBe(index < 12 ? 200 : 429);
      if (index === 12) expect(response.headers.get('Retry-After')).toBe('60');
      await response.arrayBuffer();
    }
  });
  it('never logs callback query strings or upstream credentials', async () => {
    const warn = vi.spyOn(console, 'warn');
    try {
      const flow = await begin();
      await callback(flow.state, '&code=secret-code&error=denied');
      const output = JSON.stringify(warn.mock.calls);
      expect(output).not.toContain(flow.state);
      expect(output).not.toContain('secret-code');
      expect(output).not.toContain('test-client-secret');
    } finally {
      warn.mockRestore();
    }
  });
  it('rejects unknown fields, incorrect methods, origins, media types and oversized bodies', async () => {
    const flow = await begin();
    expect(
      (
        await post('/v1/registrations/notion/authorizations', {
          ...flow.input,
          callback: 'https://evil.example',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await exports.default.fetch(`${base}/v1/registrations/notion/authorizations`, {
          headers: headers(),
        })
      ).status,
    ).toBe(405);
    expect(
      (
        await exports.default.fetch(`${base}/v1/registrations/notion/authorizations`, {
          method: 'POST',
          headers: { ...headers(), Origin: 'https://evil.example' },
          body: '{}',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await exports.default.fetch(`${base}/v1/registrations/notion/authorizations`, {
          method: 'POST',
          headers: { 'CF-Connecting-IP': 'test' },
          body: '{}',
        })
      ).status,
    ).toBe(415);
    expect(
      (await post('/v1/registrations/notion/authorizations', { body: 'x'.repeat(17_000) })).status,
    ).toBe(413);
    expect((await post('/exchange', {})).status).toBe(404);
  });
  it('binds ciphertext to transaction and purpose, while supporting retained decryption keys', async () => {
    const secret = env.RESULT_KEYRING!;
    const first = await seal(secret, { token: 'sensitive' }, 'transaction-a');
    const second = await seal(secret, { token: 'sensitive' }, 'transaction-a');
    expect(first.iv).not.toBe(second.iv);
    expect(await unseal(secret, first, 'transaction-a')).toEqual({ token: 'sensitive' });
    await expect(unseal(secret, first, 'transaction-b')).rejects.toThrow();
    const rotated = JSON.parse(secret);
    rotated.keys.next = randomSecret();
    rotated.active = 'next';
    expect(await unseal(JSON.stringify(rotated), first, 'transaction-a')).toEqual({
      token: 'sensitive',
    });
    expect((await seal(JSON.stringify(rotated), {}, 'transaction-a')).keyId).toBe('next');
  });
  it('keeps independent transactions isolated', async () => {
    const a = await begin(),
      b = await begin();
    expect((await result(a.data.id, b.verifier)).status).toBe(403);
    await post(`/v1/authorizations/${a.data.id}/cancel`, { deliveryVerifier: a.verifier });
    expect((await stored(b.data.id))?.status).toBe('pending');
    expect((await stored(b.data.id))!.expiresAt - (await stored(b.data.id))!.createdAt).toBe(
      AUTH_TTL,
    );
    expect(RESULT_TTL).toBeLessThan(AUTH_TTL);
  });
});
describe('Google web client', () => {
  it('isolates deliveries, exchanges with PKCE and verifies mailbox identity', async () => {
    const reg = '/v1/registrations/google';
    const delivery = randomSecret();
    const input = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(delivery),
      permissionSet: 'gmail-modify',
    };
    expect(
      (await post(reg + '/authorizations', { ...input, permissionSet: 'notion-read' })).status,
    ).toBe(400);
    const reply = await (
      await post(reg + '/authorizations', input)
    ).json<{ id: string; authorizationUrl: string; registrationId: string }>();
    expect(reply.registrationId).toBe('google');
    const url = new URL(reply.authorizationUrl);
    const state = url.searchParams.get('state')!;
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('test-google-client');
    expect(url.searchParams.get('redirect_uri')).toBe(base + reg + '/callback');
    expect((await result(reply.id, delivery)).status).toBe(403);
    const grant = 'https://www.googleapis.com/auth/gmail.modify';
    expectedRequests += 2;
    network.use(
      http.post('https://oauth2.googleapis.com/token', async ({ request }) => {
        actualRequests++;
        const form = new URLSearchParams(await request.text());
        expect(form.get('client_secret')).toBe('test-google-secret');
        expect(form.get('redirect_uri')).toBe(base + reg + '/callback');
        expect(await digest(form.get('code_verifier')!)).toBe(
          url.searchParams.get('code_challenge'),
        );
        return HttpResponse.json({
          token_type: 'Bearer',
          access_token: 'g-access',
          refresh_token: 'g-refresh',
          expires_in: 3600,
          scope: grant,
        });
      }),
      http.get('https://gmail.googleapis.com/gmail/v1/users/me/profile', ({ request }) => {
        actualRequests++;
        expect(request.headers.get('Authorization')).toBe('Bearer g-access');
        return HttpResponse.json({ emailAddress: 'tester@example.com' });
      }),
    );
    const callback = await exports.default.fetch(
      base +
        reg +
        '/callback?' +
        new URLSearchParams({
          state,
          code: 'g-code',
          scope: grant,
          authuser: '0',
          prompt: 'consent',
        }),
      { headers: headers() },
    );
    expect(callback.status).toBe(200);
    const path = reg + '/authorizations/' + reply.id + '/result';
    expect((await post(path, { deliveryVerifier: randomSecret() })).status).toBe(403);
    expect(await (await post(path, { deliveryVerifier: delivery })).json()).toMatchObject({
      registrationId: 'google',
      status: 'ready',
      result: {
        requestedPermissionSet: 'gmail-modify',
        identity: { emailAddress: 'tester@example.com' },
        accessToken: 'g-access',
      },
    });
  });
  it('retains the existing Google refresh token when the provider does not rotate it', async () => {
    const delivery = randomSecret();
    expectedRequests++;
    network.use(
      http.post('https://oauth2.googleapis.com/token', async ({ request }) => {
        actualRequests++;
        expect(new URLSearchParams(await request.text()).get('refresh_token')).toBe('original');
        return HttpResponse.json({ access_token: 'next', token_type: 'Bearer', expires_in: 3600 });
      }),
    );
    const reg = '/v1/registrations/google/token-operations';
    const created = await (
      await post(reg, {
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        createdAt: Date.now(),
        deliveryChallenge: await digest(delivery),
        operation: 'refresh',
        token: 'original',
      })
    ).json<{ id: string }>();
    expect(
      await (await post(reg + '/' + created.id + '/result', { deliveryVerifier: delivery })).json(),
    ).toMatchObject({ result: { refreshToken: 'original', accessToken: 'next' } });
  });
});

describe('Todoist client', () => {
  it('exchanges authorization codes, verifies account identity, supports long-lived tokens, refreshes and revokes', async () => {
    const reg = '/v1/registrations/todoist';
    const delivery = randomSecret();
    const input = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(delivery),
      permissionSet: 'todoist-read-write',
    };
    expect(
      (await post(reg + '/authorizations', { ...input, permissionSet: 'notion-read' })).status,
    ).toBe(400);
    const reply = await (
      await post(reg + '/authorizations', input)
    ).json<{ id: string; authorizationUrl: string; registrationId: string }>();
    expect(reply.registrationId).toBe('todoist');
    const url = new URL(reply.authorizationUrl);
    const state = url.searchParams.get('state')!;
    expect(url.origin).toBe('https://todoist.com');
    expect(url.pathname).toBe('/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-todoist-client');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('data:read_write,data:delete');
    expect(url.searchParams.get('redirect_uri')).toBe(base + reg + '/callback');
    expect((await result(reply.id, delivery)).status).toBe(403);

    expectedRequests += 2;
    network.use(
      http.post(
        'https://api.todoist.com/oauth/access_token',
        async ({ request }) => {
          actualRequests++;
          const form = new URLSearchParams(await request.text());
          expect(form.get('client_id')).toBe('test-todoist-client');
          expect(form.get('client_secret')).toBe('test-todoist-secret');
          expect(form.get('code')).toBe('todoist-code');
          expect(form.get('redirect_uri')).toBe(base + reg + '/callback');
          return HttpResponse.json({
            token_type: 'Bearer',
            access_token: 'todoist-long-access',
            expires_in: 315360000,
            scope: 'data:read_write,data:delete',
          });
        },
        { once: true },
      ),
      http.get(
        'https://api.todoist.com/api/v1/user',
        ({ request }) => {
          actualRequests++;
          expect(request.headers.get('Authorization')).toBe('Bearer todoist-long-access');
          return HttpResponse.json({
            id: 4242,
            email: 'todo@example.com',
            full_name: 'Todo Tester',
          });
        },
        { once: true },
      ),
    );
    const cb = await exports.default.fetch(
      `${base}${reg}/callback?${new URLSearchParams({ state, code: 'todoist-code' })}`,
      { headers: headers() },
    );
    expect(cb.status).toBe(200);
    const path = `${reg}/authorizations/${reply.id}/result`;
    expect(await (await post(path, { deliveryVerifier: delivery })).json()).toMatchObject({
      registrationId: 'todoist',
      status: 'ready',
      result: {
        requestedPermissionSet: 'todoist-read-write',
        accessToken: 'todoist-long-access',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        identity: {
          userId: '4242',
          emailAddress: 'todo@example.com',
          workspaceName: 'Todo Tester',
        },
      },
    });

    const refreshDelivery = randomSecret();
    expectedRequests++;
    network.use(
      http.post(
        'https://api.todoist.com/oauth/access_token',
        async ({ request }) => {
          actualRequests++;
          const form = new URLSearchParams(await request.text());
          expect(form.get('grant_type')).toBe('refresh_token');
          expect(form.get('refresh_token')).toBe('todoist-refresh');
          return HttpResponse.json({
            access_token: 'todoist-next',
            token_type: 'Bearer',
            expires_in: 3600,
          });
        },
        { once: true },
      ),
    );
    const refreshed = await (
      await post(reg + '/token-operations', {
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        createdAt: Date.now(),
        deliveryChallenge: await digest(refreshDelivery),
        operation: 'refresh',
        token: 'todoist-refresh',
      })
    ).json<{ id: string }>();
    expect(
      await (
        await post(`${reg}/token-operations/${refreshed.id}/result`, {
          deliveryVerifier: refreshDelivery,
        })
      ).json(),
    ).toMatchObject({
      result: {
        accessToken: 'todoist-next',
        refreshToken: 'todoist-refresh',
        expiryKnowledge: 'known',
      },
    });

    const revokeDelivery = randomSecret();
    expectedRequests++;
    network.use(
      http.delete(
        'https://api.todoist.com/api/v1/access_tokens',
        async ({ request }) => {
          actualRequests++;
          expect(request.headers.get('Authorization')).toBe(
            `Basic ${btoa('test-todoist-client:test-todoist-secret')}`,
          );
          const form = new URLSearchParams(await request.text());
          expect(form.get('token')).toBe('todoist-long-access');
          return new HttpResponse(null, { status: 204 });
        },
        { once: true },
      ),
    );
    const revoked = await (
      await post(reg + '/token-operations', {
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        createdAt: Date.now(),
        deliveryChallenge: await digest(revokeDelivery),
        operation: 'revoke',
        token: 'todoist-long-access',
      })
    ).json<{ id: string }>();
    expect(
      await (
        await post(`${reg}/token-operations/${revoked.id}/result`, {
          deliveryVerifier: revokeDelivery,
        })
      ).json(),
    ).toMatchObject({ result: { revoked: true } });
  });
});

describe('Dida365 client', () => {
  it('exchanges authorization codes via Basic auth, rejects token-operations with 400 and leaves cancel cleanup unconfirmed', async () => {
    const reg = '/v1/registrations/dida365';
    const delivery = randomSecret();
    const input = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(delivery),
      permissionSet: 'dida365-read-write',
    };
    expect(
      (await post(reg + '/authorizations', { ...input, permissionSet: 'notion-read' })).status,
    ).toBe(400);
    const reply = await (
      await post(reg + '/authorizations', input)
    ).json<{ id: string; authorizationUrl: string; registrationId: string }>();
    expect(reply.registrationId).toBe('dida365');
    const url = new URL(reply.authorizationUrl);
    const state = url.searchParams.get('state')!;
    expect(url.origin).toBe('https://dida365.com');
    expect(url.pathname).toBe('/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-dida365-client');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('tasks:read tasks:write');
    expect(url.searchParams.get('redirect_uri')).toBe(base + reg + '/callback');

    expectedRequests++;
    network.use(
      http.post(
        'https://dida365.com/oauth/token',
        async ({ request }) => {
          actualRequests++;
          expect(request.headers.get('Authorization')).toBe(
            `Basic ${btoa('test-dida365-client:test-dida365-secret')}`,
          );
          const form = new URLSearchParams(await request.text());
          expect(form.get('grant_type')).toBe('authorization_code');
          expect(form.get('code')).toBe('dida-code');
          expect(form.get('redirect_uri')).toBe(base + reg + '/callback');
          expect(form.get('scope')).toBe('tasks:read tasks:write');
          return HttpResponse.json({
            access_token: 'dida-access',
            token_type: 'bearer',
            expires_in: 15552000,
            scope: 'tasks:read tasks:write',
          });
        },
        { once: true },
      ),
    );
    const badIss = await exports.default.fetch(
      `${base}${reg}/callback?${new URLSearchParams({ state, code: 'dida-code', iss: 'https://evil.example' })}`,
      { headers: headers() },
    );
    expect(badIss.status).toBe(400);
    const cb = await exports.default.fetch(
      `${base}${reg}/callback?${new URLSearchParams({ state, code: 'dida-code', iss: 'https://dida365.com' })}`,
      { headers: headers() },
    );
    expect(cb.status).toBe(200);
    const path = `${reg}/authorizations/${reply.id}/result`;
    expect(await (await post(path, { deliveryVerifier: delivery })).json()).toMatchObject({
      registrationId: 'dida365',
      status: 'ready',
      result: {
        requestedPermissionSet: 'dida365-read-write',
        accessToken: 'dida-access',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        identity: { workspaceName: '滴答清单' },
      },
    });

    const cancelled = await (
      await post(`${reg}/authorizations/${reply.id}/cancel`, { deliveryVerifier: delivery })
    ).json<{ status: string; cleanup: string }>();
    expect(cancelled).toMatchObject({ status: 'cancelled', cleanup: 'unconfirmed' });

    const opDelivery = randomSecret();
    const opResponse = await post(`${reg}/token-operations`, {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(opDelivery),
      operation: 'revoke',
      token: 'dida-access',
    });
    expect(opResponse.status).toBe(400);
    expect(await opResponse.json()).toMatchObject({
      error: 'invalid_operation',
      certainty: 'not_sent',
    });
  });
});

describe('Baidu Netdisk client', () => {
  it('exchanges authorization codes, verifies uinfo on auth and refresh, rejects revoke with 400 and leaves cancel cleanup unconfirmed', async () => {
    const reg = '/v1/registrations/baidu-netdisk';
    const delivery = randomSecret();
    const input = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(delivery),
      permissionSet: 'baidu-netdisk-read-write',
    };
    expect(
      (await post(reg + '/authorizations', { ...input, permissionSet: 'notion-read' })).status,
    ).toBe(400);
    const reply = await (
      await post(reg + '/authorizations', input)
    ).json<{ id: string; authorizationUrl: string; registrationId: string }>();
    expect(reply.registrationId).toBe('baidu-netdisk');
    const url = new URL(reply.authorizationUrl);
    const state = url.searchParams.get('state')!;
    expect(url.origin).toBe('https://openapi.baidu.com');
    expect(url.pathname).toBe('/oauth/2.0/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-baidu-client');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('basic,netdisk');
    expect(url.searchParams.get('display')).toBe('page');
    expect(url.searchParams.get('redirect_uri')).toBe(base + reg + '/callback');

    expectedRequests += 2;
    network.use(
      http.post(
        'https://openapi.baidu.com/oauth/2.0/token',
        async ({ request }) => {
          actualRequests++;
          const form = new URLSearchParams(await request.text());
          expect(form.get('grant_type')).toBe('authorization_code');
          expect(form.get('code')).toBe('baidu-code');
          expect(form.get('client_id')).toBe('test-baidu-client');
          expect(form.get('client_secret')).toBe('test-baidu-secret');
          expect(form.get('redirect_uri')).toBe(base + reg + '/callback');
          return HttpResponse.json({
            access_token: 'baidu-access-1',
            refresh_token: 'baidu-refresh-1',
            expires_in: 2592000,
            scope: 'basic netdisk',
          });
        },
        { once: true },
      ),
      http.get(
        'https://pan.baidu.com/rest/2.0/xpan/nas',
        ({ request }) => {
          actualRequests++;
          const reqUrl = new URL(request.url);
          expect(reqUrl.searchParams.get('method')).toBe('uinfo');
          expect(reqUrl.searchParams.get('access_token')).toBe('baidu-access-1');
          expect(request.headers.get('User-Agent')).toBe('pan.baidu.com');
          return HttpResponse.json({
            errno: 0,
            uk: 123456789,
            baidu_name: 'baidu_user',
            netdisk_name: '我的网盘',
          });
        },
        { once: true },
      ),
    );
    const cb = await exports.default.fetch(
      `${base}${reg}/callback?${new URLSearchParams({ state, code: 'baidu-code' })}`,
      { headers: headers() },
    );
    expect(cb.status).toBe(200);
    const path = `${reg}/authorizations/${reply.id}/result`;
    const authResult = await (await post(path, { deliveryVerifier: delivery })).json();
    expect(authResult).toMatchObject({
      registrationId: 'baidu-netdisk',
      status: 'ready',
      result: {
        requestedPermissionSet: 'baidu-netdisk-read-write',
        accessToken: 'baidu-access-1',
        refreshToken: 'baidu-refresh-1',
        expiryKnowledge: 'known',
        tokenType: 'bearer',
        identity: { userId: '123456789', workspaceId: '123456789', workspaceName: '我的网盘' },
      },
    });

    const cancelled = await (
      await post(`${reg}/authorizations/${reply.id}/cancel`, { deliveryVerifier: delivery })
    ).json<{ status: string; cleanup: string }>();
    expect(cancelled).toMatchObject({ status: 'cancelled', cleanup: 'unconfirmed' });

    expectedRequests += 2;
    network.use(
      http.post(
        'https://openapi.baidu.com/oauth/2.0/token',
        async ({ request }) => {
          actualRequests++;
          const form = new URLSearchParams(await request.text());
          expect(form.get('grant_type')).toBe('refresh_token');
          expect(form.get('refresh_token')).toBe('baidu-refresh-1');
          expect(form.get('client_id')).toBe('test-baidu-client');
          expect(form.get('client_secret')).toBe('test-baidu-secret');
          expect(form.get('redirect_uri')).toBeNull();
          return HttpResponse.json({
            access_token: 'baidu-access-2',
            expires_in: 2592000,
            scope: 'basic,netdisk',
          });
        },
        { once: true },
      ),
      http.get(
        'https://pan.baidu.com/rest/2.0/xpan/nas',
        ({ request }) => {
          actualRequests++;
          const reqUrl = new URL(request.url);
          expect(reqUrl.searchParams.get('method')).toBe('uinfo');
          expect(reqUrl.searchParams.get('access_token')).toBe('baidu-access-2');
          return HttpResponse.json({
            errno: 0,
            uk: 123456789,
            baidu_name: 'baidu_user',
            netdisk_name: '我的网盘',
          });
        },
        { once: true },
      ),
    );
    const refreshDelivery = randomSecret();
    const refreshed = await (
      await post(`${reg}/token-operations`, {
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        createdAt: Date.now(),
        deliveryChallenge: await digest(refreshDelivery),
        operation: 'refresh',
        token: 'baidu-refresh-1',
      })
    ).json<{ id: string }>();
    expect(
      await (
        await post(`${reg}/token-operations/${refreshed.id}/result`, {
          deliveryVerifier: refreshDelivery,
        })
      ).json(),
    ).toMatchObject({
      registrationId: 'baidu-netdisk',
      status: 'ready',
      result: {
        accessToken: 'baidu-access-2',
        refreshToken: 'baidu-refresh-1',
        identity: { userId: '123456789', workspaceId: '123456789', workspaceName: '我的网盘' },
      },
    });

    const revokeDelivery = randomSecret();
    const revokeResponse = await post(`${reg}/token-operations`, {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      createdAt: Date.now(),
      deliveryChallenge: await digest(revokeDelivery),
      operation: 'revoke',
      token: 'baidu-access-2',
    });
    expect(revokeResponse.status).toBe(400);
    expect(await revokeResponse.json()).toMatchObject({
      error: 'invalid_operation',
      certainty: 'not_sent',
    });
  });
});
