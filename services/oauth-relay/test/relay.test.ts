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
