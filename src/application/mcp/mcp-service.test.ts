import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpFixture } from '../../../tests/fixtures/mcp.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { createMcpService } from './mcp-service.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { dispatchTool } from '../../harness/tools/dispatcher.ts';
import type { McpSnapshot } from '../../shared/contracts/mcp.ts';
import type { McpClientFactory } from '../ports/mcp-client.ts';
import type { McpStore } from '../ports/mcp-store.ts';
import { finishToolServices } from '../../backend/bootstrap/finish-tool-services.ts';

for (const mode of ['request', 'auto', 'full'] as const)
  test(`MCP ${mode} permission uses exact snapshot and only full auto-approves potential effects`, async (t) => {
    const f = await mcpFixture();
    t.after(() => f.db.close());
    const permissions = createToolPermissions(f.asyncStore, createWorkspacePaths());
    let calls = 0,
      pending = 0,
      connects = 0;
    const service = createMcpService({
      store: f.asyncStore,
      approve: permissions.authorizeMcp,
      host: async () => ({ ok: false, code: 'unused' }),
      client: async () => {
        connects++;
        return {
          discover: async () => [f.tool],
          validate: () => {},
          call: async () => {
            calls++;
            return f.result;
          },
          close: async () => {},
        };
      },
    });
    t.after(() => service.dispose());
    const run = f.run('r', 'work', mode);
    await Promise.all([service.prepare(run), service.prepare(run)]);
    assert.equal(connects, 1);
    const definition = service.definitions(run)[0]!;
    const snapshot = definition.authorizationContext as McpSnapshot;
    const execution = f.execution('r', 'input-streaming', snapshot);
    const result = await dispatchTool({
      record: execution,
      input: { text: 'hello' },
      definition,
      store: f.asyncStore,
      workspaceRoot: 'E:\\fixture',
      signal: new AbortController().signal,
      publish: () => {},
      readToolEffectStatus: (id) => f.asyncStore.getMcpCallStatus(id),
      authorize: (record, signal, onPending) =>
        service.authorize(
          run,
          record,
          signal,
          async () => {
            pending++;
            await onPending();
            const approval = f.store.listApprovals(run.sessionId)[0]!;
            assert.equal(JSON.parse(approval.path).generation, snapshot.generation);
            await permissions.decide({ approvalId: approval.request.approvalId, approved: true });
          },
          definition,
        ),
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(calls, 1);
    assert.equal(pending, mode === 'full' ? 0 : 1);
    assert.equal(f.store.getMcpCallStatus(execution.executionId), 'completed');
  });

test('editing configuration during approval cancels unsent call and old definitions cannot be substituted', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  const permissions = createToolPermissions(f.asyncStore, createWorkspacePaths());
  let calls = 0;
  const service = createMcpService({
    store: f.asyncStore,
    approve: permissions.authorizeMcp,
    host: async () => ({ ok: false, code: 'unused' }),
    client: async () => ({
      discover: async () => [f.tool],
      validate: () => {},
      call: async () => {
        calls++;
        return f.result;
      },
      close: async () => {},
    }),
  });
  t.after(() => service.dispose());
  const run = f.run();
  await service.prepare(run);
  const definition = service.definitions(run)[0]!;
  const execution = f.execution(
    'r',
    'input-streaming',
    definition.authorizationContext as McpSnapshot,
  );
  const result = await dispatchTool({
    record: execution,
    input: { text: 'hello' },
    definition,
    store: f.asyncStore,
    workspaceRoot: 'E:\\fixture',
    signal: new AbortController().signal,
    publish: () => {},
    readToolEffectStatus: (id) => f.asyncStore.getMcpCallStatus(id),
    authorize: (record, signal) =>
      service.authorize(
        run,
        record,
        signal,
        async () => {
          const server = (await service.api.request({ action: 'list' })).servers[0]!;
          await service.api.request({
            action: 'save',
            serverId: server.serverId,
            expectedRevision: server.revision,
            name: 'changed',
            url: server.url,
            timeoutMs: 1000,
            credentials: 'keep',
          });
        },
        definition,
      ),
  });
  assert.equal(calls, 0);
  assert.equal(result.status, 'failed');
  assert.equal(f.store.getMcpCallStatus(execution.executionId), null);
  await service.prepare(run);
  await assert.rejects(
    service.authorize(run, execution, new AbortController().signal, async () => {}, definition),
    /mcp-config-changed/,
  );
});

test('timeout or remote error after dispatch records unknown and blocks another run', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  const permissions = createToolPermissions(f.asyncStore, createWorkspacePaths());
  let calls = 0;
  const service = createMcpService({
    store: f.asyncStore,
    approve: permissions.authorizeMcp,
    host: async () => ({ ok: false, code: 'unused' }),
    client: async () => ({
      discover: async () => [f.tool],
      validate: () => {},
      call: async () => {
        calls++;
        throw Error('remote failed after writing');
      },
      close: async () => {},
    }),
  });
  t.after(() => service.dispose());
  for (const id of ['first', 'second']) {
    const run = f.run(id, 'work', 'full');
    await service.prepare(run);
    const definition = service.definitions(run)[0]!;
    const execution = f.execution(
      id,
      'input-streaming',
      definition.authorizationContext as McpSnapshot,
    );
    const result = await dispatchTool({
      record: execution,
      input: { text: 'hello' },
      definition,
      store: f.asyncStore,
      workspaceRoot: 'E:\\fixture',
      signal: new AbortController().signal,
      publish: () => {},
      readToolEffectStatus: (e) => f.asyncStore.getMcpCallStatus(e),
      authorize: (record, signal, pending) =>
        service.authorize(run, record, signal, pending, definition),
    });
    assert.equal(result.status, id === 'first' ? 'unknown' : 'failed');
    f.store.finishRun({ runId: id, revision: 1, status: 'failed', content: '' });
    await service.finished(id);
  }
  assert.equal(calls, 1);
  assert.equal(f.store.listMcpUnresolved().length, 1);
});

test('removed services do not prevent subsequent work runs from preparing', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  let connects = 0;
  const service = createMcpService({
    store: f.asyncStore,
    approve: async () => {
      throw Error('unused');
    },
    host: async () => ({ ok: false, code: 'unused' }),
    client: async () => {
      connects++;
      return {
        discover: async () => [f.tool],
        validate: () => {},
        call: async () => f.result,
        close: async () => {},
      };
    },
  });
  t.after(() => service.dispose());
  await service.prepare(f.run('before'));
  const server = (await service.api.request({ action: 'list' })).servers[0]!;
  await service.api.request({
    action: 'remove',
    serverId: server.serverId,
    expectedRevision: server.revision,
  });
  const run = f.run('after');
  await service.prepare(run);
  assert.deepEqual(service.definitions(run), []);
  assert.equal(connects, 1);
});

test('finished run audit is reconciled after repeated storage faults without settling a live run', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  let storageFailed = true;
  const store = new Proxy(f.asyncStore, {
    get(target, key) {
      if (key === 'settleMcpCalls')
        return async (runId: string) => {
          if (storageFailed) throw Error('SQLITE_FULL');
          await target.settleMcpCalls(runId);
        };
      return Reflect.get(target, key);
    },
  }) as McpStore;
  const service = createMcpService({
    store,
    approve: async () => {
      throw Error('unused');
    },
    host: async () => ({ ok: false, code: 'unused' }),
    client: async () => {
      throw Error('unused');
    },
  });
  t.after(() => service.dispose());
  f.run('ended');
  const ended = f.execution('ended');
  f.store.beginMcpCall({ executionId: ended.executionId, runId: 'ended', snapshot: f.snapshot });
  const cleaned: string[] = [];
  await assert.rejects(
    finishToolServices([
      () => {
        throw Error('knowledge SQLITE_FULL');
      },
      () => service.finished('ended'),
      () => {
        cleaned.push('connections');
        throw Error('connection SQLITE_FULL');
      },
      () => {
        cleaned.push('plugins');
      },
      () => {
        cleaned.push('browsers');
      },
      () => {
        cleaned.push('agents');
      },
    ]),
    (error: unknown) => error instanceof AggregateError && error.errors.length === 3,
  );
  assert.deepEqual(cleaned, ['connections', 'plugins', 'browsers', 'agents']);
  await assert.rejects(service.api.request({ action: 'list' }), /SQLITE_FULL/);
  assert.equal(f.store.getMcpCallStatus(ended.executionId), 'pending');
  // A concurrent read-only dispatch remains active during reconciliation.
  f.store.saveMcpBinding({
    ...f.store.listMcpBindings()[0]!,
    serverRevision: 1,
    tools: [{ name: f.tool.name, hash: f.tool.hash, readOnly: true }],
  });
  const liveSnapshot = { ...f.snapshot, bindingRevision: 2, readOnly: true };
  f.run('live');
  const live = f.execution('live', 'running', liveSnapshot);
  f.store.beginMcpCall({ executionId: live.executionId, runId: 'live', snapshot: liveSnapshot });
  storageFailed = false;
  const view = await service.api.request({ action: 'list' });
  const audit = view.calls.find((call) => call.executionId === ended.executionId)!;
  assert.equal(audit.status, 'unknown');
  assert.equal(f.store.getMcpCallStatus(live.executionId), 'pending');
  await service.api.request({
    action: 'resolve',
    executionId: ended.executionId,
    expectedRevision: audit.revision,
    conclusion: 'not-applied',
    note: 'Verified remote state',
  });
  assert.equal(f.store.getMcpCallStatus(ended.executionId), 'resolved');
});

test('tool list notifications immediately revoke snapshots and rediscover a new generation', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  let callbacks: Parameters<McpClientFactory>[0] | undefined;
  let connects = 0;
  let calls = 0;
  const permissions = createToolPermissions(f.asyncStore, createWorkspacePaths());
  const service = createMcpService({
    store: f.asyncStore,
    approve: permissions.authorizeMcp,
    host: async () => ({ ok: false, code: 'unused' }),
    client: async (options) => {
      callbacks = options;
      connects++;
      return {
        discover: async () => [f.tool],
        validate: () => {},
        call: async () => {
          calls++;
          return f.result;
        },
        close: async () => {},
      };
    },
  });
  t.after(() => service.dispose());
  const run = f.run('r', 'work', 'full');
  await service.prepare(run);
  const old = service.definitions(run)[0]!;
  callbacks!.onToolsChanged();
  assert.deepEqual(service.definitions(run), []);
  await service.api.request({ action: 'list' });
  const fresh = service.definitions(run)[0]!;
  assert.equal(connects, 2);
  const { generation: oldGeneration, ...oldSnapshot } = old.authorizationContext as McpSnapshot;
  const { generation: freshGeneration, ...freshSnapshot } =
    fresh.authorizationContext as McpSnapshot;
  assert.notEqual(oldGeneration, freshGeneration);
  assert.deepEqual(oldSnapshot, freshSnapshot, 'only the connection generation changed');
  const execution = f.execution('r', 'input-streaming', old.authorizationContext as McpSnapshot);
  await assert.rejects(
    service.authorize(run, execution, new AbortController().signal, async () => {}, old),
    /mcp-config-changed/,
  );
  assert.equal(calls, 0);
  assert.equal(f.store.listApprovals(run.sessionId).length, 0);
  const freshExecution = f.execution(
    'r',
    'input-streaming',
    fresh.authorizationContext as McpSnapshot,
  );
  const result = await dispatchTool({
    record: freshExecution,
    input: { text: 'hello' },
    definition: fresh,
    store: f.asyncStore,
    workspaceRoot: 'E:\\fixture',
    signal: new AbortController().signal,
    publish: () => {},
    readToolEffectStatus: (id) => f.asyncStore.getMcpCallStatus(id),
    authorize: (record, signal, pending) => service.authorize(run, record, signal, pending, fresh),
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(calls, 1);
  assert.equal(f.store.getMcpCallStatus(freshExecution.executionId), 'completed');
  callbacks!.onClose();
  assert.deepEqual(service.definitions(run), []);
  await service.api.request({ action: 'list' });
  assert.equal(connects, 2);
});

for (const change of ['disable', 'endpoint'] as const)
  test(`queued ${change} supersedes rediscovery from an old tool-list notification`, async (t) => {
    const f = await mcpFixture();
    t.after(() => f.db.close());
    let notify = () => {},
      connects = 0;
    const service = createMcpService({
      store: f.asyncStore,
      approve: async () => {
        throw Error('unused');
      },
      host: async () => ({ ok: false, code: 'unused' }),
      client: async (options) => {
        connects++;
        notify = options.onToolsChanged;
        return {
          discover: async () => [f.tool],
          validate: () => {},
          call: async () => f.result,
          close: async () => {},
        };
      },
    });
    t.after(() => service.dispose());
    await service.prepare(f.run());
    const view = await service.api.request({ action: 'list' });
    const server = view.servers[0]!;
    const action =
      change === 'disable'
        ? service.api.request({
            action: 'bind',
            input: { ...view.bindings[0]!, serverRevision: server.revision, enabled: false },
          })
        : service.api.request({
            action: 'save',
            serverId: server.serverId,
            expectedRevision: server.revision,
            name: server.name,
            url: 'https://other.example/mcp',
            timeoutMs: server.timeoutMs,
            credentials: 'keep',
          });
    notify();
    await action;
    const current = await service.api.request({ action: 'list' });
    assert.equal(current.servers[0]?.state, 'disconnected');
    assert.equal(connects, 1);
    if (change === 'disable') assert.equal(current.bindings[0]?.enabled, false);
    else assert.equal(current.servers[0]?.url, 'https://other.example/mcp');
  });
