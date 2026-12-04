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
import { createConnectionCapability, type ConnectionWriter } from './connection-capability.ts';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { createCredentialWriter } from './credential-write.ts';
import { createCredentialRequester } from './credential-request.ts';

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
function fixture(
  registration: 'google' | 'notion' | 'github' | 'baidu-netdisk' = 'notion',
  writer?: ConnectionWriter,
) {
  const github = registration === 'github';
  const google = registration === 'google';
  const baiduNetdisk = registration === 'baidu-netdisk';
  const deliveredToken = github
    ? {
        ...token,
        requestedPermissionSet: 'github-repository',
        expiresAt: Date.now() + 28800000,
        expiryKnowledge: 'known',
        identity: { userId: '123', workspaceName: 'fixture-user' },
      }
    : google
      ? {
          ...token,
          requestedPermissionSet: 'gmail-modify',
          identity: { emailAddress: 'person@example.org' },
        }
      : baiduNetdisk
        ? {
            ...token,
            requestedPermissionSet: 'baidu-netdisk-read-write',
            expiresAt: Date.now() + 2592000 * 1000,
            expiryKnowledge: 'known',
            identity: { userId: '987654', workspaceId: '987654', workspaceName: '测试网盘' },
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
    name: github ? 'GitHub' : google ? 'Gmail' : baiduNetdisk ? '百度网盘' : 'Notion',
    ...(github ? { permissionSet: 'github-repository' } : {}),
    ...(google ? { permissionSet: 'gmail-modify' } : {}),
    ...(baiduNetdisk ? { permissionSet: 'baidu-netdisk-read-write' } : {}),
  };
  let ready = false,
    loseAck = false,
    loseRefresh = false,
    refreshUnknown = false;
  let time = Date.now();
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const remote = new Map<string, 'refresh' | 'revoke'>();
  let gate: Promise<void> | undefined, refreshGate: Promise<void> | undefined;
  let read: (input: ConnectionHttpRequest) => Promise<unknown> = async () => ({ items: [] });
  let write: (signal: AbortSignal) => Promise<unknown> = async () => ({
    status: 200,
    headers: {},
    body: '{}',
  });
  const deviceCalls = { start: 0, poll: 0, refresh: 0 };
  const make = () =>
    createConnectionService({
      registration,
      ...(github
        ? {
            github: {
              start: async () => {
                deviceCalls.start++;
                return {
                  device_code: 'secret-device-code',
                  user_code: 'ABCD-1234',
                  verification_uri: 'https://github.com/login/device' as const,
                  expires_in: 900,
                  interval: 5,
                };
              },
              poll: async () => {
                deviceCalls.poll++;
                if (gate) await gate;
                return ready
                  ? {
                      ...deliveredToken,
                      requestedPermissionSet: 'github-repository' as const,
                      tokenType: 'bearer' as const,
                      expiryKnowledge: 'known' as const,
                      capabilitiesVerified: false as const,
                    }
                  : ('pending' as const);
              },
              identify: async (value: import('../ports/connection-store.ts').ConnectionToken) => ({
                ...value,
                identity: deliveredToken.identity,
              }),
              refresh: async () => {
                deviceCalls.refresh++;
                if (refreshGate) await refreshGate;
                if (loseRefresh || refreshUnknown)
                  throw new ConnectionError('connection-refresh-unknown');
                return {
                  ...deliveredToken,
                  accessToken: 'secret-access-rotated',
                  refreshToken: 'secret-refresh-rotated',
                  requestedPermissionSet: 'github-repository' as const,
                  tokenType: 'bearer' as const,
                  expiryKnowledge: 'known' as const,
                  capabilitiesVerified: false as const,
                  expiresAt: time + 28800000,
                };
              },
            },
          }
        : {}),
      store,
      host: vault,
      plugin: () => p,
      isRunActive: async () => true,
      now: () => time,
      pollMs: 60_000,
      read: async (input) => (await read(input)) as never,
      write:
        writer ??
        (async (_input, _token, signal, beforeDispatch) => {
          beforeDispatch();
          return (await write(signal)) as never;
        }),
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
                : baiduNetdisk
                  ? `https://openapi.baidu.com/oauth/2.0/authorize?response_type=code&client_id=fixture&state=fixture&scope=${encodeURIComponent('basic,netdisk')}&display=page&redirect_uri=${encodeURIComponent(NOTION_GATEWAY + '/v1/registrations/baidu-netdisk/callback')}`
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
    if (github) time += 5001;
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
    deviceCalls,
    advance: (ms: number) => {
      time += ms;
    },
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

test('GitHub device code is shown without secrets and resumes encrypted authorization after restart', async () => {
  const f = fixture('github');
  await f.service.initialize();
  const waiting = await f.service.request({ action: 'authorize' });
  assert.equal(waiting.authorization?.userCode, 'ABCD-1234');
  assert.equal(f.opened[0], 'https://github.com/login/device');
  assert.ok(!JSON.stringify(waiting).includes('secret-device-code'));
  assert.ok(!JSON.stringify(f.state()).includes('secret-device-code'));
  await f.service.request({ action: 'resume' });
  assert.equal(f.deviceCalls.poll, 0);
  await f.service.dispose();
  const restarted = f.make();
  await restarted.initialize();
  f.advance(5001);
  f.setReady();
  await restarted.request({ action: 'resume' });
  assert.equal(restarted.view().connection?.workspaceName, 'fixture-user');
  assert.equal(restarted.view().plugin.allowed, true);
  assert.equal(restarted.view().authorization?.pending, false);
  assert.ok(!JSON.stringify(f.state()).includes('secret-access-original'));
  assert.equal(f.requests.length, 0);
  await restarted.bindRun('github-run', 'session-1');
  const access = restarted.capability(f.plugin(), f.scope('github-run'));
  await access.request({
    provider: 'github',
    method: 'GET',
    url: 'https://api.github.com/repos/Playa-LimeA/LimeA-Rules',
  });
  await access.request({
    provider: 'github',
    method: 'PUT',
    url: 'https://api.github.com/repos/Playa-LimeA/LimeA-Rules/contents/test.md',
    body: JSON.stringify({ message: 'Fixture', content: 'dGVzdA==', sha: 'previous' }),
  });
  assert.equal(f.audit.at(-1)?.status, 'completed');
  await restarted.request({ action: 'disconnect' });
  assert.equal(restarted.view().connection?.remoteRevocation, 'unknown');
  assert.equal(f.state().current?.credentials, null);
  await assert.rejects(
    access.request({
      provider: 'github',
      method: 'GET',
      url: 'https://api.github.com/repos/Playa-LimeA/LimeA-Rules',
    }),
    { code: 'connection-access-denied' },
  );
  await restarted.dispose();
});

test('a recovered in-flight GitHub poll is not resubmitted after a crash', async () => {
  const f = fixture('github');
  await f.service.initialize();
  await f.service.request({ action: 'authorize' });
  const authorization = f.state().authorization!;
  const binding = {
    gateway: 'https://github.com' as const,
    registration: 'github' as const,
    id: authorization.id,
    generation: 0,
    version: 0,
    purpose: 'authorization' as const,
  };
  const opened = await f.vault({ action: 'open', binding, ciphertext: authorization.secret! });
  assert.equal(opened.ok, true);
  if (!opened.ok) throw new Error('fixture vault failed');
  const sealed = await f.vault({
    action: 'seal',
    binding,
    value: JSON.stringify({ ...JSON.parse(opened.value), polling: true }),
  });
  if (!sealed.ok) throw new Error('fixture vault failed');
  await f.store.saveConnectionState({
    expectedRevision: f.state().revision,
    state: {
      ...f.state(),
      revision: f.state().revision + 1,
      authorization: { ...authorization, secret: sealed.value },
    },
  });
  await f.service.dispose();
  const restarted = f.make();
  await restarted.initialize();
  await restarted.request({ action: 'resume' });
  assert.equal(restarted.view().authorization?.status, 'unknown');
  assert.equal(f.deviceCalls.poll, 0);
  assert.equal(f.state().authorization?.secret, null);
  await restarted.dispose();
});

test('GitHub cancellation wins a racing token response', async () => {
  const f = fixture('github');
  await f.service.initialize();
  await f.service.request({ action: 'authorize' });
  f.advance(5001);
  f.setReady();
  let release!: () => void;
  f.setGate(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const poll = f.service.request({ action: 'resume' });
  while (!f.deviceCalls.poll) await new Promise((resolve) => setTimeout(resolve, 1));
  const cancel = f.service.request({ action: 'cancel' });
  while (f.state().authorization?.status !== 'cancelled')
    await new Promise((resolve) => setTimeout(resolve, 1));
  release();
  await Promise.all([poll, cancel]);
  assert.equal(f.state().current, null);
  await f.service.request({ action: 'resume' });
  assert.equal(f.state().authorization?.secret, null);
  await f.service.dispose();
});

test('GitHub lost refresh is terminal and cannot replay a rotating refresh token', async () => {
  const f = fixture('github');
  await f.service.initialize();
  await f.connect();
  f.setLoseRefresh(true);
  await f.service.request({ action: 'refresh' });
  assert.equal(f.state().operations[0]?.status, 'unknown');
  assert.equal(f.state().current?.status, 'reauthorization_required');
  await f.service.dispose();
  const restarted = f.make();
  await restarted.initialize();
  await restarted.request({ action: 'resume' });
  await assert.rejects(restarted.request({ action: 'refresh' }), {
    code: 'connection-refresh-unavailable',
  });
  assert.equal(f.deviceCalls.refresh, 1);
  await restarted.dispose();
});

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
test('one tool capability shares a request budget across reads and writes', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.connect();
    f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
    await f.service.request({ action: 'grant', allowed: true });
    await f.service.bindRun('run-1', 'session-1');
    let reads = 0;
    let writes = 0;
    f.setRead(async () => {
      reads++;
      return { items: [] };
    });
    f.setWrite(async () => {
      writes++;
      return { status: 200, headers: {}, body: '{}' };
    });
    const capability = f.service.capability(f.plugin(), f.scope());
    await capability.request({
      provider: 'notion',
      method: 'POST',
      url: 'https://api.notion.com/v1/pages',
      body: '{"parent":{}}',
    });
    for (let request = 0; request < 15; request++) await capability.request(readRequest);
    await assert.rejects(capability.request(readRequest), { code: 'connection-read-budget' });
    assert.equal(f.audit.length, 16);
    assert.equal(writes, 1);
    assert.equal(reads, 15);
    await f.service.capability(f.plugin(), f.scope()).request(readRequest);
    assert.equal(reads, 16);
  } finally {
    await f.service.dispose();
  }
});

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

test('Baidu Netdisk connects, refreshes with consistent identity and settles disconnect during rotating refresh to unknown without remote revoke', async () => {
  const f = fixture('baidu-netdisk');
  try {
    await f.service.initialize();
    await f.connect();
    assert.equal(f.service.view().connection?.workspaceName, '测试网盘');
    assert.ok(
      f.opened.some((url) => url.startsWith('https://openapi.baidu.com/oauth/2.0/authorize')),
    );
    await f.service.request({ action: 'refresh' });
    assert.equal(f.service.view().connection?.status, 'connected');
    assert.equal(f.service.view().connection?.workspaceName, '测试网盘');

    const gate = Promise.withResolvers<void>();
    f.setRefreshGate(gate.promise);
    const beforeRefreshOps = f.requests.filter((r) => r.path.endsWith('/token-operations')).length;
    const refreshing = f.service.request({ action: 'refresh' });
    while (
      f.requests.filter((r) => r.path.endsWith('/token-operations')).length <= beforeRefreshOps
    )
      await new Promise((resolve) => setImmediate(resolve));
    const disconnecting = f.service.request({ action: 'disconnect' });
    while (f.state().current?.status !== 'disconnected')
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.state().current?.remoteRevocation, 'unknown');
    gate.resolve();
    await Promise.all([refreshing, disconnecting]);
    await f.service.request({ action: 'resume' });
    assert.equal(f.service.view().connection?.status, 'disconnected');
    assert.equal(f.service.view().connection?.remoteRevocation, 'unknown');
    assert.equal(
      f.requests.some(
        (req) => req.path.endsWith('/token-operations') && req.body['operation'] === 'revoke',
      ),
      false,
    );
  } finally {
    await f.service.dispose();
  }
});

test('Team 私聊连接读取记录意图后撤权，远端请求未发送', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.connect();
    await f.service.bindRun('run-1', 'session-1');
    let allowed = true;
    let sent = 0;
    f.setRead(async () => {
      sent++;
      return { status: 200, headers: {}, body: '{}' };
    });
    const recorded = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const beginRead = f.store.beginConnectionRead;
    f.store.beginConnectionRead = async (input) => {
      await beginRead(input);
      recorded.resolve();
      await resume.promise;
    };
    const capability = f.service.capability(f.plugin(), {
      ...f.scope(),
      pluginAccessAllowed: () => allowed,
    });
    const pending = capability.request(readRequest);
    await Promise.race([recorded.promise, pending.then(() => assert.fail('读取应等待记录意图'))]);
    allowed = false;
    resume.resolve();
    await assert.rejects(pending, { code: 'connection-access-denied' });
    assert.equal(sent, 0);
    assert.equal(f.audit.at(-1)?.status, 'failed');
  } finally {
    await f.service.dispose();
  }
});

test('Team 私聊连接写入撤权后拒绝未发送请求并结算已发送请求', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.connect();
    f.setPlugin({ ...f.plugin(), permissionSet: 'notion-read-write' });
    await f.service.request({ action: 'grant', allowed: true });
    await f.service.bindRun('run-1', 'session-1');
    const input = {
      provider: 'notion',
      method: 'POST' as const,
      url: 'https://api.notion.com/v1/pages',
      body: '{"parent":{}}',
    };
    let allowed = true;
    const recorded = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const beginWrite = f.store.beginConnectionWrite;
    f.store.beginConnectionWrite = async (input) => {
      await beginWrite(input);
      recorded.resolve();
      await resume.promise;
    };
    const requestSent = Promise.withResolvers<void>();
    const respond = Promise.withResolvers<void>();
    const response = { status: 200, headers: {}, body: '{}' };
    let sends = 0;
    f.setWrite(async () => {
      sends++;
      return response;
    });
    const capability = f.service.capability(f.plugin(), {
      ...f.scope(),
      pluginAccessAllowed: () => allowed,
    });
    const pending = capability.request(input);
    await Promise.race([recorded.promise, pending.then(() => assert.fail('写入应等待记录意图'))]);
    allowed = false;
    resume.resolve();
    await assert.rejects(pending, { code: 'connection-access-denied' });
    assert.equal(sends, 0);
    assert.equal(f.audit.at(-1)?.status, 'failed');

    allowed = true;
    f.store.beginConnectionWrite = beginWrite;
    f.setWrite(async () => {
      sends++;
      requestSent.resolve();
      await respond.promise;
      return response;
    });
    const sent = f.service
      .capability(f.plugin(), {
        ...f.scope(),
        executionId: 'execution-2',
        pluginAccessAllowed: () => allowed,
      })
      .request(input);
    await Promise.race([requestSent.promise, sent.then(() => assert.fail('写入应等待远端结果'))]);
    allowed = false;
    respond.resolve();
    assert.deepEqual(await sent, response);
    assert.equal(sends, 1);
    assert.equal(f.audit.at(-1)?.status, 'completed');
  } finally {
    await f.service.dispose();
  }
});

test('Gmail 组装邮件时撤销 Team 授权，写入明确未发送', async () => {
  let sent = 0;
  const write = createCredentialWriter(async () => {
    sent++;
    return Response.json({ id: 'sent-message' });
  }, 'google');
  let allowed = true;
  const f = fixture('google', (input, token, signal, beforeDispatch) => {
    const writing = write(input, token, signal, beforeDispatch);
    allowed = false;
    return writing;
  });
  await f.service.initialize();
  try {
    await f.connect();
    await f.service.bindRun('run-1', 'session-1');
    const capability = f.service.capability(f.plugin(), {
      ...f.scope(),
      pluginAccessAllowed: () => allowed,
    });
    await assert.rejects(
      capability.request({
        provider: 'google',
        method: 'POST',
        url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        body: JSON.stringify({ to: ['reader@example.org'], subject: '测试', text: 'Hello' }),
      }),
      { code: 'connection-access-denied' },
    );
    assert.equal(allowed, false);
    assert.equal(sent, 0);
    assert.equal(f.audit.at(-1)?.status, 'failed');
  } finally {
    await f.service.dispose();
  }
});

test('群 Gmail 搜索只采信范围内的实际返回 ID，保护请求快照并丢弃中止后的响应', async () => {
  const f = fixture('google');
  const abort = new AbortController();
  Object.assign(f.store, { isTeamGroupPluginExecutionActive: async () => true });
  const snapshots: Parameters<ConnectionStore['finishConnectionRead']>[0][] = [];
  const finish = f.store.finishConnectionRead;
  f.store.finishConnectionRead = async (input) => {
    snapshots.push(input);
    await finish(input);
  };
  await f.service.initialize();
  try {
    await f.connect();
    const sessionId = 'team-group:mail';
    await f.service.bindRun('run-1', sessionId);
    const capability = f.service.capability(f.plugin(), {
      ...f.scope(),
      sessionId,
      signal: abort.signal,
    });
    const url = 'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=2&q=invoice';
    const input: ConnectionHttpRequest = { method: 'GET', provider: 'google', url };
    f.setRead(async (request) => {
      assert.equal(request.url, url);
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ messages: [{ id: 'hit' }, { id: '../x' }, { id: 'extra' }] }),
      };
    });
    const fetching = capability.request(input);
    input.url = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/other?format=full';
    await fetching;
    assert.deepEqual(snapshots.at(-1)?.groupHits, ['hit']);
    for (const response of [
      { status: 200, body: 'malformed' },
      { status: 200, body: '{}' },
      { status: 400, body: '{"messages":[{"id":"error"}]}' },
    ]) {
      f.setRead(async () => ({ ...response, headers: {} }));
      await capability.request({ ...input, url });
      assert.deepEqual(snapshots.at(-1)?.groupHits, []);
    }
    f.setRead(async () => {
      abort.abort();
      return { status: 200, headers: {}, body: '{"messages":[{"id":"after-stop"}]}' };
    });
    await assert.rejects(capability.request({ ...input, url }));
    assert.equal(snapshots.at(-1)?.status, 'failed');
    assert.equal(snapshots.at(-1)?.groupHits, undefined);
  } finally {
    await f.service.dispose();
  }
});

test('群聊 Gmail 在邮件组装后复核当前执行，撤权和停止均不会发出请求', async () => {
  for (const change of ['revoke', 'stop']) {
    const abort = new AbortController();
    let current = true,
      sent = 0;
    const write = createCredentialWriter(async () => {
      sent++;
      return new Response('{}', { status: 200 });
    }, 'google');
    const f = fixture('google', (...args) => {
      const writing = write(...args);
      if (change === 'revoke') current = false;
      else abort.abort();
      return writing;
    });
    Object.assign(f.store, { isTeamGroupPluginExecutionActive: async () => current });
    await f.service.initialize();
    try {
      await f.connect();
      const sessionId = 'team-group:mail';
      await f.service.bindRun('run-1', sessionId);
      const capability = f.service.capability(f.plugin(), {
        ...f.scope(),
        sessionId,
        signal: abort.signal,
      });
      await assert.rejects(
        capability.request({
          provider: 'google',
          method: 'POST',
          url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
          body: JSON.stringify({ to: ['member@example.test'], subject: 'Test', text: 'Hello' }),
        }),
      );
      assert.equal(sent, 0);
      assert.equal(f.audit.at(-1)?.status, 'failed');
    } finally {
      await f.service.dispose();
    }
  }
});

test('群聊 assertScope 拒绝跨服务执行与非活跃 Notion 群执行', async () => {
  const fBaidu = fixture('baidu-netdisk');
  const fNotion = fixture('notion');
  Object.assign(fBaidu.store, {
    isTeamGroupPluginExecutionActive: async (_executionId: string, registration?: string) =>
      registration === 'github',
  });
  Object.assign(fNotion.store, {
    isTeamGroupPluginExecutionActive: async (_executionId: string, registration?: string) =>
      registration === 'google',
  });
  await fBaidu.service.initialize();
  await fNotion.service.initialize();
  try {
    await fBaidu.connect();
    await fNotion.connect();
    const sessionId = 'team-group:scope';
    await fBaidu.service.bindRun('run-baidu', sessionId);
    await fNotion.service.bindRun('run-notion', sessionId);

    const baiduCap = fBaidu.service.capability(fBaidu.plugin(), {
      ...fBaidu.scope(),
      runId: 'run-baidu',
      sessionId,
    });
    await assert.rejects(
      baiduCap.request({
        provider: 'baidu-netdisk',
        method: 'GET',
        url: 'https://pan.baidu.com/api/quota?checkfree=1&checkexpire=1',
      }),
      /connection-access-denied/,
    );

    const notionCap = fNotion.service.capability(fNotion.plugin(), {
      ...fNotion.scope(),
      runId: 'run-notion',
      sessionId,
    });
    await assert.rejects(
      notionCap.request({
        provider: 'notion',
        method: 'GET',
        url: 'https://api.notion.com/v1/pages/11111111111111111111111111111111',
      }),
      /connection-access-denied/,
    );
  } finally {
    await fBaidu.service.dispose();
    await fNotion.service.dispose();
  }
});

test('群聊 Notion POST 发出规范化请求体并消除重复键，私聊保持原文且发包前撤权不出站', async () => {
  const seenReads: unknown[] = [];
  const dispatched: { body: unknown; notionVersion: string | null }[] = [];
  let allowScope = true;
  const record = {
    id: 'conn-notion',
    generation: 1,
    credentialVersion: 1,
    status: 'connected' as const,
    identity: { workspaceName: 'WS' },
    credentials: 'enc',
    expiresAt: null,
    expiryKnowledge: 'unknown' as const,
    remoteRevocation: 'not_requested' as const,
    error: null,
    createdAt: 1,
    updatedAt: 1,
  };
  const requester = createCredentialRequester(async (_url, init) => {
    dispatched.push({
      body: init?.body,
      notionVersion: new Headers(init?.headers).get('Notion-Version'),
    });
    return new Response(JSON.stringify({ results: [], has_more: false, next_cursor: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const makeCap = (sessionId: string) =>
    createConnectionCapability({
      registration: 'notion',
      scope: {
        runId: 'run-1',
        sessionId,
        executionId: 'exec-1',
        signal: new AbortController().signal,
      },
      permissionSet: 'notion-read-write',
      store: {
        beginConnectionRead: async (input) => {
          seenReads.push(input.groupRead);
        },
        finishConnectionRead: async () => {},
        beginConnectionWrite: async () => {},
        finishConnectionWrite: async () => {},
      },
      read: requester,
      now: () => 1,
      assertScope: async () => {
        if (!allowScope) throw new ConnectionError('connection-access-denied');
        return record;
      },
      refresh: async () => {},
      accessToken: async () => 'tok',
      accessSignal: () => new AbortController().signal,
      hasActiveRefresh: () => false,
      hasUnsettledRefresh: () => false,
      markReauthorizationRequired: async () => {},
    });

  // 1. 群路径 + Notion + POST：重复键被解析覆盖后重新序列化发出，并注入 Notion-Version
  const duplicateBody =
    '{"filter": {"property": "object", "value": "page"}, "page_size": 99, "page_size": 20}';
  await makeCap('team-group:room:1').request({
    provider: 'notion',
    method: 'POST',
    url: 'https://api.notion.com/v1/search',
    body: duplicateBody,
  });
  assert.deepEqual(seenReads[0], {
    method: 'POST',
    path: '/v1/search',
    body: { filter: { property: 'object', value: 'page' }, page_size: 20 },
  });
  assert.equal(
    dispatched[0]?.body,
    JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 20 }),
  );
  assert.equal(dispatched[0]?.notionVersion, '2026-03-11');

  // 2. 私聊路径 + Notion + POST：原样直传不改格式
  const rawPrivateBody = '{"filter": {"property": "object", "value": "page"}, "page_size": 20}';
  await makeCap('team-dm:1').request({
    provider: 'notion',
    method: 'POST',
    url: 'https://api.notion.com/v1/search',
    body: rawPrivateBody,
  });
  assert.equal(dispatched[1]?.body, rawPrivateBody);

  // 3. 发包前撤权：出站请求次数保持 2（未新增）
  let scopeCalls = 0;
  const capRevoke = createConnectionCapability({
    registration: 'notion',
    scope: {
      runId: 'run-2',
      sessionId: 'team-group:room:1',
      executionId: 'exec-2',
      signal: new AbortController().signal,
    },
    permissionSet: 'notion-read-write',
    store: {
      beginConnectionRead: async () => {},
      finishConnectionRead: async () => {},
      beginConnectionWrite: async () => {},
      finishConnectionWrite: async () => {},
    },
    read: requester,
    now: () => 1,
    assertScope: async () => {
      scopeCalls++;
      if (scopeCalls >= 2) throw new ConnectionError('connection-access-denied');
      return record;
    },
    refresh: async () => {},
    accessToken: async () => 'tok',
    accessSignal: () => new AbortController().signal,
    hasActiveRefresh: () => false,
    hasUnsettledRefresh: () => false,
    markReauthorizationRequired: async () => {},
  });
  await assert.rejects(
    capRevoke.request({
      provider: 'notion',
      method: 'POST',
      url: 'https://api.notion.com/v1/search',
      body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 20 }),
    }),
    /connection-access-denied/,
  );
  assert.equal(dispatched.length, 2);
  allowScope = false;
});
