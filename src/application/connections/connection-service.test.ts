import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createConnectionService, type ConnectorPlugin } from './connection-service.ts';
import { createConnectionVault } from '../../main/connections/credential-vault.ts';
import { ConnectionError, NOTION_GATEWAY } from '../../shared/contracts/connections.ts';
import {
  DEFAULT_CONNECTION_STATE,
  type ConnectionState,
  type ConnectionStore,
  type ConnectionRunBinding,
} from '../ports/connection-store.ts';
import type { GatewayReply } from './gateway-client.ts';

const readRequest = {
  provider: 'notion',
  url: 'https://api.notion.com/v1/search',
  method: 'POST' as const,
  body: JSON.stringify({ filter: { property: 'object', value: 'page' } }),
};
const token = {
  accessToken: 'secret-access-original',
  refreshToken: 'secret-refresh-original',
  tokenType: 'bearer',
  expiresAt: null,
  expiryKnowledge: 'unknown',
  identity: { workspaceId: 'workspace-1', botId: 'bot-1', workspaceName: 'Workspace' },
  requestedPermissionSet: 'notion-read',
  capabilitiesVerified: false,
};
test('unknown write review and resolution require the current installed plugin identity', async () => {
  const f = fixture();
  const record = {
    executionId: 'execution-review',
    inputJson: '{"method":"POST","path":"/v1/pages","body":{"title":"saved"}}',
    createdAt: 1,
    workspaceId: null,
    workspaceName: null,
  };
  let pending = [record];
  f.store.listUnresolvedConnectionWrites = async () => pending;
  f.store.resolveConnectionWrite = async ({ executionId }) => {
    pending = pending.filter((entry) => entry.executionId !== executionId);
  };
  await f.service.initialize();
  const owner = {
    pluginId: 'connectors.notion',
    installationId: f.plugin().installationId,
    digest: f.plugin().digest,
  };
  const review = await f.service.requestForPlugin({
    ...owner,
    request: { action: 'review-unknown' },
  });
  assert.deepEqual(review.unknownWrites, [record]);
  await assert.rejects(
    f.service.requestForPlugin({
      ...owner,
      digest: 'b'.repeat(64),
      request: { action: 'resolve-unknown', executionId: record.executionId },
    }),
    { code: 'connection-access-denied' },
  );
  assert.deepEqual(pending, [record]);
  const result = await f.service.requestForPlugin({
    ...owner,
    request: { action: 'resolve-unknown', executionId: record.executionId },
  });
  assert.deepEqual(result.unknownWrites, []);
  await f.service.dispose();
});
test('plugin page requests reject mismatched plugin identities, stale digests and disabled installations', async () => {
  const f = fixture();
  await f.service.initialize();
  const input = {
    pluginId: 'connectors.notion',
    installationId: f.plugin().installationId,
    digest: f.plugin().digest,
    request: { action: 'view' as const },
  };
  assert.equal((await f.service.requestForPlugin(input)).connection, null);
  await assert.rejects(f.service.requestForPlugin({ ...input, pluginId: 'other.plugin' }), {
    code: 'connection-access-denied',
  });
  await assert.rejects(f.service.requestForPlugin({ ...input, digest: 'b'.repeat(64) }), {
    code: 'connection-access-denied',
  });
  await assert.rejects(f.service.requestForPlugin({ ...input, installationId: randomUUID() }), {
    code: 'connection-access-denied',
  });
  f.setPlugin({ ...f.plugin(), active: false });
  await assert.rejects(f.service.requestForPlugin(input), { code: 'connection-access-denied' });
  assert.equal(f.opened.length, 0);
  await f.service.dispose();
});
test('a queued permission change cannot authorize an updated installation', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  const current = f.service.view().connection!;
  const pending = f.service.requestForPlugin({
    pluginId: 'connectors.notion',
    installationId: f.plugin().installationId,
    digest: f.plugin().digest,
    request: {
      action: 'grant',
      allowed: true,
      expectedConnectionId: current.id,
      expectedGeneration: current.generation,
    },
  });
  f.setPlugin({ ...f.plugin(), digest: 'b'.repeat(64) });
  await assert.rejects(pending, { code: 'connection-access-denied' });
  assert.equal(f.service.view().plugin.allowed, false);
  await f.service.dispose();
});
test('a grant captured for one connection cannot authorize a replacement', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  const owner = {
    pluginId: 'connectors.notion',
    installationId: f.plugin().installationId,
    digest: f.plugin().digest,
  };
  const old = f.service.view().connection!;
  await assert.rejects(
    f.service.requestForPlugin({ ...owner, request: { action: 'grant', allowed: true } }),
    { code: 'connection-grant-unavailable' },
  );
  await assert.rejects(
    f.service.requestForPlugin({
      ...owner,
      request: {
        action: 'grant',
        allowed: true,
        expectedConnectionId: randomUUID(),
        expectedGeneration: old.generation,
      },
    }),
    { code: 'connection-grant-unavailable' },
  );
  const disconnecting = f.service.request({ action: 'disconnect' });
  const pending = f.service.requestForPlugin({
    ...owner,
    request: {
      action: 'grant',
      allowed: true,
      expectedConnectionId: old.id,
      expectedGeneration: old.generation,
    },
  });
  await disconnecting;
  await assert.rejects(pending, { code: 'connection-grant-unavailable' });
  assert.equal(f.service.view().plugin.allowed, false);
  await f.service.dispose();
});
function fixture(registration: 'google' | 'notion' = 'notion') {
  const google = registration === 'google';
  const deliveredToken = google
    ? {
        ...token,
        requestedPermissionSet: 'gmail-modify',
        identity: { emailAddress: 'person@example.org' },
      }
    : token;
  let state: ConnectionState = structuredClone(DEFAULT_CONNECTION_STATE);
  const bindings = new Map<string, ConnectionRunBinding>();
  const audit: { status: string }[] = [];
  const store: ConnectionStore = {
    getConnectionState: async () => structuredClone(state),
    saveConnectionState: async (input) => {
      assert.equal(input.expectedRevision, state.revision);
      state = structuredClone(input.state);
      return structuredClone(state);
    },
    bindConnectionRun: async (input) => {
      if (!bindings.has(input.runId)) bindings.set(input.runId, input);
    },
    getConnectionRun: async (id) => bindings.get(id) ?? null,
    finishConnectionRun: async (id) => {
      bindings.delete(id);
    },
    beginConnectionWrite: async () => {
      audit.push({ status: 'pending' });
    },
    finishConnectionWrite: async (input) => {
      audit.at(-1)!.status = input.status;
    },
    recoverConnectionWrites: async () => {},
    listUnresolvedConnectionWrites: async () => [],
    resolveConnectionWrite: async () => {},
    getConnectionWriteStatus: async () => null,
    beginConnectionRead: async () => {
      audit.push({ status: 'pending' });
    },
    finishConnectionRead: async (input) => {
      audit.at(-1)!.status = input.status;
    },
    recoverConnectionReads: async () => {
      for (const entry of audit) if (entry.status === 'pending') entry.status = 'unknown';
    },
  };
  const key = randomBytes(32),
    opened: string[] = [];
  const vault = createConnectionVault({
    available: () => true,
    encrypt(value) {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(value) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString();
    },
    browse: async (url) => {
      opened.push(url);
    },
  });
  let p: ConnectorPlugin = {
    installationId: randomUUID(),
    digest: 'a'.repeat(64),
    active: true,
    name: google ? 'Gmail' : 'Notion',
    ...(google ? { permissionSet: 'gmail-modify' } : {}),
  };
  let ready = false,
    loseAck = false,
    loseRefresh = false,
    refreshUnknown = false;
  let time = Date.now();
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const remote = new Map<string, 'refresh' | 'revoke'>();
  let gate: Promise<void> | undefined, refreshGate: Promise<void> | undefined;
  let read: () => Promise<unknown> = async () => ({ items: [] });
  let write: (signal: AbortSignal) => Promise<unknown> = async () => ({
    status: 200,
    headers: {},
    body: '{}',
  });
  const make = () =>
    createConnectionService({
      registration,
      store,
      host: vault,
      plugin: () => p,
      isRunActive: async () => true,
      now: () => time,
      pollMs: 60_000,
      read: async () => (await read()) as never,
      write: async (_input, _token, signal) => (await write(signal)) as never,
      gateway: {
        async post(path, value) {
          const body = value as Record<string, unknown>;
          requests.push({ path, body });
          const id =
            path.endsWith('/authorizations') || path.endsWith('/token-operations')
              ? `${path.endsWith('authorizations') ? 'a' : 't'}.${body['requestId']}`
              : path.split('/').at(-2)!;
          const kind = id.startsWith('a.') ? 'authorization' : (remote.get(id) ?? 'refresh');
          const reply: GatewayReply = {
            id,
            kind,
            protocolVersion: 1,
            gatewayId: 'limea-oauth-relay',
            registrationId: registration,
            registrationVersion: '1',
            expiresAt: time + 300_000,
            certainty: 'confirmed',
            status: 'pending',
          };
          if (path.endsWith('/token-operations')) {
            remote.set(id, body['operation'] as 'refresh' | 'revoke');
            reply.kind = body['operation'] as 'refresh' | 'revoke';
          }
          if (path.endsWith('/ack')) {
            assert.ok(
              state.current?.credentials ||
                state.current?.status === 'disconnected' ||
                kind === 'revoke',
            );
            if (loseAck) throw new ConnectionError('connection-gateway-unavailable');
            return { ...reply, status: 'acked' };
          }
          if (path.endsWith('/cancel'))
            return { ...reply, status: 'cancelled', cleanup: 'confirmed' };
          if (path.endsWith('/authorizations'))
            return {
              ...reply,
              authorizationUrl: google
                ? `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=fixture&state=fixture&scope=https://www.googleapis.com/auth/gmail.modify&code_challenge_method=S256&code_challenge=${'a'.repeat(43)}&redirect_uri=${encodeURIComponent(NOTION_GATEWAY + '/v1/registrations/google/callback')}`
                : `https://api.notion.com/v1/oauth/authorize?response_type=code&client_id=fixture&state=fixture&redirect_uri=${encodeURIComponent(NOTION_GATEWAY + '/v1/registrations/notion/callback')}`,
            };
          if (id.startsWith('t.') && !remote.has(id))
            throw new ConnectionError('connection-record-unavailable');
          if (kind === 'refresh' && loseRefresh)
            throw new ConnectionError('connection-gateway-unavailable');
          if (kind === 'refresh' && refreshUnknown)
            return { ...reply, status: 'unknown', certainty: 'unknown' };
          if (kind === 'refresh' && refreshGate) await refreshGate;
          if (gate && kind === 'authorization') await gate;
          return ready || id.startsWith('t.')
            ? {
                ...reply,
                status: 'ready',
                resultVersion: '22222222-2222-4222-8222-222222222222',
                result:
                  kind === 'revoke'
                    ? { revoked: true }
                    : kind === 'refresh'
                      ? {
                          ...deliveredToken,
                          ...(google ? { identity: {} } : {}),
                          accessToken: 'secret-access-rotated',
                          refreshToken: 'secret-refresh-rotated',
                        }
                      : deliveredToken,
              }
            : reply;
        },
      },
    });
  const service = make();
  const connect = async () => {
    await service.request({ action: 'authorize' });
    ready = true;
    await service.request({ action: 'resume' });
  };
  const scope = (runId = 'run-1') => ({
    runId,
    sessionId: 'session-1',
    executionId: 'execution-1',
    signal: new AbortController().signal,
  });
  return {
    service,
    store,
    make,
    connect,
    scope,
    audit,
    requests,
    opened,
    vault,
    state: () => state,
    plugin: () => p,
    setPlugin: (next: ConnectorPlugin) => {
      p = next;
    },
    setReady: () => {
      ready = true;
    },
    setLoseAck: (value: boolean) => {
      loseAck = value;
    },
    setLoseRefresh: (value: boolean) => {
      loseRefresh = value;
    },
    setUnknown: () => {
      refreshUnknown = true;
    },
    setTime: (value: number) => {
      time = value;
    },
    setGate: (value: Promise<void>) => {
      gate = value;
    },
    setRefreshGate: (value: Promise<void>) => {
      refreshGate = value;
    },
    setRead: (value: typeof read) => {
      read = value;
    },
    setWrite: (value: typeof write) => {
      write = value;
    },
  };
}

test('read grant cannot become read-write without explicit regrant and new run binding', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
  assert.equal(f.service.view().plugin.allowed, false);
  await assert.rejects(f.service.capability(f.plugin(), f.scope()).request(readRequest), {
    code: 'connection-access-denied',
  });
  await f.service.request({ action: 'grant', allowed: true });
  assert.equal(f.state().grants[0]?.permissionSet, 'notion-read-write');
  await assert.rejects(f.service.capability(f.plugin(), f.scope()).request(readRequest), {
    code: 'connection-access-denied',
  });
  await f.service.bindRun('run-2', 'session-1');
  await f.service.capability(f.plugin(), f.scope('run-2')).request(readRequest);
  await f.service.dispose();
});

for (const code of [
  'connection-reauthorization-required',
  'connection-capability-denied',
  'connection-rate-limited',
]) {
  test(`definitive write rejection ${code} is recorded failed`, async () => {
    const f = fixture();
    await f.service.initialize();
    await f.connect();
    f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
    await f.service.request({ action: 'grant', allowed: true });
    await f.service.bindRun('run-1', 'session-1');
    let calls = 0;
    f.setWrite(async () => {
      calls++;
      throw new ConnectionError(code);
    });
    await assert.rejects(
      f.service.capability(f.plugin(), f.scope()).request({
        provider: 'notion',
        method: 'POST',
        url: 'https://api.notion.com/v1/pages',
        body: '{"parent":{}}',
      }),
      { code },
    );
    assert.equal(calls, 1);
    assert.equal(f.audit.at(-1)?.status, 'failed');
    if (code === 'connection-reauthorization-required')
      assert.equal(f.service.view().connection?.status, 'reauthorization_required');
    await f.service.dispose();
  });
}
test('write is not dispatched if credentials rotate while intent is being committed', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  f.store.beginConnectionWrite = async () => {
    f.audit.push({ status: 'pending' });
    await f.service.request({ action: 'refresh' });
  };
  let calls = 0;
  f.setWrite(async () => {
    calls++;
    return { status: 200, headers: {}, body: '{}' };
  });
  await assert.rejects(
    f.service.capability(f.plugin(), f.scope()).request({
      provider: 'notion',
      method: 'POST',
      url: 'https://api.notion.com/v1/pages',
      body: '{"parent":{}}',
    }),
    { code: 'connection-refresh-pending' },
  );
  assert.equal(calls, 0);
  assert.equal(f.audit.at(-1)?.status, 'failed');
  await f.service.dispose();
});

test('write response loss is recorded unknown and reported without replay', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  let calls = 0;
  f.setWrite(async () => {
    calls++;
    throw new Error('connection reset');
  });
  await assert.rejects(
    f.service.capability(f.plugin(), f.scope()).request({
      provider: 'notion',
      method: 'POST',
      url: 'https://api.notion.com/v1/pages',
      body: '{"parent":{}}',
    }),
    { code: 'connection-write-unknown' },
  );
  assert.equal(calls, 1);
  assert.equal(f.audit.at(-1)?.status, 'unknown');
  await f.service.dispose();
});

test('aborting an already dispatched write preserves unknown instead of cancellation', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  const started = Promise.withResolvers<void>();
  f.setWrite(async (signal) => {
    started.resolve();
    await new Promise<void>((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  const controller = new AbortController();
  const pending = f.service
    .capability(f.plugin(), { ...f.scope(), signal: controller.signal })
    .request({
      provider: 'notion',
      method: 'POST',
      url: 'https://api.notion.com/v1/pages',
      body: '{"parent":{}}',
    });
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { code: 'connection-write-unknown' });
  assert.equal(f.audit.at(-1)?.status, 'unknown');
  await f.service.dispose();
});

test('credentials are encrypted before ack; lost ack survives restart without reopening browser', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  assert.equal(f.state().authorization?.status, 'persisted');
  assert.equal(JSON.stringify(f.state()).includes('secret-access'), false);
  assert.equal(JSON.stringify(f.service.view()).includes('secret-'), false);
  f.setLoseAck(true);
  await f.service.request({ action: 'resume' });
  assert.equal(f.state().authorization?.status, 'persisted');
  await f.service.dispose();
  const recovered = f.make();
  await recovered.initialize();
  assert.equal(f.opened.length, 1);
  f.setLoseAck(false);
  await recovered.request({ action: 'resume' });
  assert.equal(f.state().authorization?.secret, null);
  assert.equal(f.state().authorization?.status, 'completed');
  assert.equal(f.opened.length, 1);
  await recovered.dispose();
});

test('connection, plugin grant, admitted run and installation identity are independent gates', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  const api = f.service.capability(f.plugin(), f.scope());
  await assert.rejects(api.request(readRequest), { code: 'connection-access-denied' });
  await f.service.bindRun('run-1', 'session-1');
  await f.service.revokePlugin();
  await assert.rejects(api.request(readRequest), { code: 'connection-access-denied' });
  await f.service.request({ action: 'grant', allowed: true });
  await assert.rejects(api.request(readRequest), { code: 'connection-access-denied' });
  await f.service.bindRun('run-2', 'session-1');
  const valid = f.service.capability(f.plugin(), f.scope('run-2'));
  assert.deepEqual(await valid.request(readRequest), { items: [] });
  assert.equal(f.audit[0].status, 'completed');
  f.setPlugin({ ...f.plugin(), digest: 'b'.repeat(64) });
  await assert.rejects(valid.request(readRequest), { code: 'connection-access-denied' });
  await f.service.dispose();
});

test('connecting an account grants the current plugin access automatically', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  assert.equal(f.service.view().plugin.allowed, true);
  assert.deepEqual(f.state().grants, [
    {
      installationId: f.plugin().installationId,
      digest: f.plugin().digest,
      connectionId: f.service.view().connection!.id,
      generation: 1,
      version: 1,
      allowed: true,
    },
  ]);
  await f.service.dispose();
});

test('revoking and regranting never restores an old run; inactive plugins cannot read', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  const valid = f.service.capability(f.plugin(), f.scope());
  await valid.request(readRequest);
  await f.service.revokePlugin();
  await f.service.request({ action: 'grant', allowed: true });
  await assert.rejects(valid.request(readRequest), { code: 'connection-access-denied' });
  await f.service.bindRun('run-2', 'session-1');
  f.setPlugin({ ...f.plugin(), active: false });
  await assert.rejects(f.service.capability(f.plugin(), f.scope('run-2')).request(readRequest), {
    code: 'connection-access-denied',
  });
  await f.service.dispose();
});

test('disconnect invalidates an in-flight read before its response can reach the plugin', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'grant', allowed: true });
  await f.service.bindRun('run-1', 'session-1');
  const read = Promise.withResolvers<unknown>();
  let called = false;
  f.setRead(async () => {
    called = true;
    return read.promise;
  });
  const promise = f.service.capability(f.plugin(), f.scope()).request(readRequest);
  while (!called) await new Promise((resolve) => setImmediate(resolve));
  await f.service.request({ action: 'disconnect' });
  read.resolve({ private: 'late response' });
  await assert.rejects(promise);
  assert.equal(f.state().current?.credentials, null);
  assert.equal(f.audit[0].status, 'failed');
  await f.service.dispose();
});

test('cancellation wins a racing ready result and never persists the late credential', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.service.request({ action: 'authorize' });
  f.setReady();
  const gate = Promise.withResolvers<void>();
  f.setGate(gate.promise);
  const polling = f.service.request({ action: 'resume' });
  while (!f.requests.some((r) => r.path.endsWith('/result')))
    await new Promise((resolve) => setImmediate(resolve));
  const cancelling = f.service.request({ action: 'cancel' });
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  await Promise.all([polling, cancelling]);
  await f.service.request({ action: 'resume' });
  assert.equal(f.state().current, null);
  assert.equal(f.state().authorization?.status, 'cancelled');
  assert.equal(f.state().authorization?.secret, null);
  await f.service.dispose();
});

test('unknown refresh blocks new token operations instead of replaying a rotating refresh token', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  f.setUnknown();
  await f.service.request({ action: 'refresh' });
  await f.service.request({ action: 'resume' });
  assert.equal(f.state().operations[0].status, 'unknown');
  assert.equal(f.state().current?.status, 'reauthorization_required');
  await assert.rejects(f.service.request({ action: 'refresh' }), {
    code: 'connection-refresh-unavailable',
  });
  assert.equal(f.requests.filter((r) => r.path.endsWith('/token-operations')).length, 1);
  await f.service.dispose();
});

test('lost refresh response recovers the same operation identity and commits the rotated token', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  f.setLoseRefresh(true);
  await f.service.request({ action: 'refresh' });
  const id = f.state().operations[0].id;
  await f.service.dispose();
  f.setLoseRefresh(false);
  const recovered = f.make();
  await recovered.initialize();
  await recovered.request({ action: 'resume' });
  assert.equal(f.state().operations[0].id, id);
  assert.equal(f.state().current?.credentialVersion, 2);
  assert.equal(f.requests.filter((r) => r.path.endsWith('/token-operations')).length, 1);
  await recovered.dispose();
});

test('revoking the known old token does not claim remote cleanup after an unknown rotation', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'resume' });
  f.setUnknown();
  await f.service.request({ action: 'refresh' });
  assert.equal(f.state().operations[0].status, 'unknown');
  await f.service.request({ action: 'disconnect' });
  await f.service.request({ action: 'resume' });
  assert.equal(f.state().current?.status, 'disconnected');
  assert.equal(f.state().current?.remoteRevocation, 'unknown');
  await f.service.dispose();
});

test('refresh arriving after disconnect is isolated for revocation and never reconnects the slot', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'resume' });
  const gate = Promise.withResolvers<void>();
  f.setRefreshGate(gate.promise);
  const refreshing = f.service.request({ action: 'refresh' });
  while (!f.requests.some((r) => r.path.endsWith('/token-operations')))
    await new Promise((resolve) => setImmediate(resolve));
  const disconnecting = f.service.request({ action: 'disconnect' });
  while (f.state().current?.status !== 'disconnected')
    await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  await Promise.all([refreshing, disconnecting]);
  assert.equal(f.state().current?.status, 'disconnected');
  assert.equal(f.state().current?.credentials, null);
  await f.service.request({ action: 'resume' });
  await f.service.request({ action: 'resume' });
  assert.ok(
    f.requests.some(
      (r) => r.body['operation'] === 'revoke' && r.body['token'] === 'secret-access-rotated',
    ),
  );
  assert.equal(f.state().current?.remoteRevocation, 'confirmed');
  await f.service.dispose();
});

test('disconnect after locally committed refresh still revokes the rotated credential while ack is pending', async () => {
  const f = fixture();
  await f.service.initialize();
  await f.connect();
  await f.service.request({ action: 'resume' });
  await f.service.request({ action: 'refresh' });
  assert.equal(f.state().operations[0].status, 'committed');
  await f.service.request({ action: 'disconnect' });
  await f.service.request({ action: 'resume' });
  assert.ok(
    f.requests.some(
      (r) => r.body['operation'] === 'revoke' && r.body['token'] === 'secret-access-rotated',
    ),
  );
  assert.equal(f.state().current?.status, 'disconnected');
  await f.service.dispose();
});

test('vault refuses wrong credential binding, plaintext storage and unrelated browser destinations', async () => {
  const f = fixture(),
    b = {
      gateway: NOTION_GATEWAY,
      registration: 'notion' as const,
      id: randomUUID(),
      generation: 1,
      version: 1,
      purpose: 'credentials' as const,
    };
  const sealed = await f.vault({ action: 'seal', binding: b, value: 'secret' });
  assert.ok(sealed.ok);
  assert.equal(
    (await f.vault({ action: 'open', binding: { ...b, generation: 2 }, ciphertext: sealed.value }))
      .ok,
    false,
  );
  assert.equal((await f.vault({ action: 'browse', url: 'https://example.com' })).ok, false);
  const unavailable = createConnectionVault({
    available: () => false,
    encrypt: () => {
      throw new Error();
    },
    decrypt: () => {
      throw new Error();
    },
    browse: async () => {},
  });
  assert.deepEqual(await unavailable({ action: 'check' }), {
    ok: false,
    code: 'connection-vault-unavailable',
  });
});

test('gateway domain migration opens legacy records while preserving every credential binding', async () => {
  const legacyGateway = 'https://limea-oauth-relay.ky2569ly.workers.dev';
  const vault = createConnectionVault({
    available: () => true,
    encrypt: (value) => Buffer.from(value),
    decrypt: (value) => value.toString('utf8'),
    browse: async () => {},
  });
  for (const registration of ['notion', 'google'] as const) {
    for (const purpose of ['credentials', 'authorization', 'operation'] as const) {
      const binding = {
        gateway: NOTION_GATEWAY,
        registration,
        id: randomUUID(),
        generation: 1,
        version: 1,
        purpose,
      };
      const legacyBinding = { ...binding, gateway: legacyGateway };
      const ciphertext = Buffer.from(
        JSON.stringify({
          version: 1,
          binding: JSON.stringify(legacyBinding),
          value: 'saved-token',
        }),
      ).toString('base64');
      assert.deepEqual(await vault({ action: 'open', binding, ciphertext }), {
        ok: true,
        value: 'saved-token',
      });
      for (const change of [
        { registration: registration === 'notion' ? 'google' : 'notion' },
        { id: randomUUID() },
        { generation: 2 },
        { version: 2 },
        { purpose: purpose === 'credentials' ? 'authorization' : 'credentials' },
        { gateway: legacyGateway },
        { gateway: 'https://untrusted.example' },
      ]) {
        assert.equal(
          (await vault({ action: 'open', binding: { ...binding, ...change }, ciphertext })).ok,
          false,
        );
      }
      const foreignCiphertext = Buffer.from(
        JSON.stringify({
          version: 1,
          binding: JSON.stringify({ ...legacyBinding, gateway: 'https://untrusted.example' }),
          value: 'saved-token',
        }),
      ).toString('base64');
      assert.equal(
        (await vault({ action: 'open', binding, ciphertext: foreignCiphertext })).ok,
        false,
      );
      const sealed = await vault({ action: 'seal', binding, value: 'new-token' });
      assert.ok(sealed.ok);
      assert.equal(
        JSON.parse(Buffer.from(sealed.value, 'base64').toString('utf8')).binding,
        JSON.stringify(binding),
      );
      assert.equal(
        (await vault({ action: 'seal', binding: legacyBinding, value: 'new-token' })).ok,
        false,
      );
    }
  }
});

test('Google consent, refresh and tool access remain bound to the Gmail registration', async () => {
  const f = fixture('google');
  try {
    await f.service.initialize();
    await f.connect();
    assert.equal(f.service.view().connection?.workspaceName, 'person@example.org');
    assert.ok(f.opened.some((url) => url.startsWith('https://accounts.google.com/')));
    await f.service.request({ action: 'refresh' });
    assert.equal(f.service.view().connection?.workspaceName, 'person@example.org');
    await f.service.bindRun('run-1', 'session-1');
    const cap = f.service.capability(f.plugin(), f.scope());
    await cap.request({
      provider: 'google',
      method: 'GET',
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/labels',
    });
    await assert.rejects(cap.request(readRequest), { code: 'connection-access-denied' });
    await assert.rejects(
      cap.request({ provider: 'google', method: 'GET', url: 'https://example.org/labels' }),
      { code: 'connection-invalid-read' },
    );
    assert.ok(
      f.requests.length > 2 &&
        f.requests.every((r) => r.path.startsWith('/v1/registrations/google/')),
    );
    await f.service.request({ action: 'disconnect' });
    await assert.rejects(
      cap.request({
        provider: 'google',
        method: 'GET',
        url: 'https://gmail.googleapis.com/gmail/v1/users/me/labels',
      }),
      { code: 'connection-access-denied' },
    );
  } finally {
    await f.service.dispose();
  }
});
