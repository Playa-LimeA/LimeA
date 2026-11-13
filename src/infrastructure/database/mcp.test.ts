import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpFixture } from '../../../tests/fixtures/mcp.ts';

test('MCP global gate, exact dispatch ownership and atomic result commit', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run('one');
  f.run('two');
  const a = f.execution('one'),
    b = f.execution('two');
  const start = { executionId: a.executionId, runId: a.runId, snapshot: f.snapshot };
  assert.equal(f.store.beginMcpCall(start), true);
  assert.equal(f.store.beginMcpCall(start), false);
  assert.throws(
    () => f.store.beginMcpCall({ ...start, executionId: b.executionId, runId: b.runId }),
    /mcp-write-blocked/,
  );
  assert.throws(
    () => f.store.finishTool({ executionId: a.executionId, status: 'succeeded', result: f.result }),
    /mcp-result-unknown/,
  );
  f.store.finishMcpCall({
    executionId: a.executionId,
    generation: f.snapshot.generation,
    status: 'responded',
    result: f.result,
  });
  assert.throws(
    () => f.store.beginMcpCall({ ...start, executionId: b.executionId, runId: b.runId }),
    /mcp-write-blocked/,
  );
  f.store.finishTool({ executionId: a.executionId, status: 'succeeded', result: f.result });
  assert.equal(f.store.getMcpCallStatus(a.executionId), 'completed');
  assert.equal(
    f.store.beginMcpCall({ ...start, executionId: b.executionId, runId: b.runId }),
    true,
  );
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('same-process failure settles responded audit and rejects late response after manual review', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run();
  const a = f.execution('r');
  f.store.beginMcpCall({ executionId: a.executionId, runId: 'r', snapshot: f.snapshot });
  f.store.finishMcpCall({
    executionId: a.executionId,
    generation: f.snapshot.generation,
    status: 'responded',
    result: f.result,
  });
  // Simulate finishTool storage failure before terminal run cleanup.
  f.db.exec(
    "CREATE TEMP TRIGGER fail_mcp_finish BEFORE UPDATE OF status ON tool_executions WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT,'disk failure'); END",
  );
  assert.throws(
    () => f.store.finishTool({ executionId: a.executionId, status: 'succeeded', result: f.result }),
    /disk failure/,
  );
  assert.equal(f.store.getMcpCallStatus(a.executionId), 'responded');
  f.store.finishRun({
    runId: 'r',
    revision: 1,
    status: 'failed',
    content: '',
    errorCode: 'conversation-storage-failed',
  });
  assert.equal(f.store.getMcpCallStatus(a.executionId), 'unknown');
  const audit = f.store.listMcpUnresolved()[0]!;
  assert.throws(
    () =>
      f.store.resolveMcpCall({
        executionId: a.executionId,
        expectedRevision: audit.revision - 1,
        conclusion: 'applied',
        note: 'checked',
      }),
    /mcp-resolution-stale/,
  );
  f.store.resolveMcpCall({
    executionId: a.executionId,
    expectedRevision: audit.revision,
    conclusion: 'applied',
    note: 'checked remotely',
  });
  f.store.finishMcpCall({
    executionId: a.executionId,
    generation: f.snapshot.generation,
    status: 'responded',
    result: f.result,
  });
  assert.equal(f.store.getMcpCallStatus(a.executionId), 'resolved');
  assert.throws(() =>
    f.store.finishTool({ executionId: a.executionId, status: 'succeeded', result: f.result }),
  );
});

test('recovery and service removal keep global unknown facts and disable removed bindings', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run();
  const a = f.execution('r');
  f.store.beginMcpCall({ executionId: a.executionId, runId: 'r', snapshot: f.snapshot });
  assert.throws(
    () =>
      f.store.resolveMcpCall({
        executionId: a.executionId,
        expectedRevision: 0,
        conclusion: 'applied',
        note: 'too early',
      }),
    /mcp-resolution-stale/,
  );
  f.store.interruptRuns('process-interrupted');
  assert.equal(f.store.getMcpCallStatus(a.executionId), 'unknown');
  f.store.saveMcpServer({
    server: { ...f.server, revision: 2, removed: true, encryptedHeaders: null },
    expectedRevision: 1,
  });
  assert.equal(f.store.listMcpUnresolved()[0]?.snapshot.serverId, f.server.serverId);
  assert.deepEqual(f.store.listMcpBindings()[0]?.tools, []);
  assert.equal(f.store.listMcpBindings()[0]?.enabled, false);
});

test('first read-only grant rejects a server edit after the host reviewed the old endpoint', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  // A first binding has no prior binding revision to invalidate on configuration edits.
  f.db.prepare('DELETE FROM mcp_bindings').run();
  const grant = {
    serverId: f.server.serverId,
    serverRevision: 1,
    workspaceId: 'w',
    revision: 0,
    enabled: true,
    tools: [{ name: f.tool.name, hash: f.tool.hash, readOnly: true }],
  };
  f.store.saveMcpServer({
    server: { ...f.server, revision: 2, url: 'https://other.example/mcp' },
    expectedRevision: 1,
  });
  assert.throws(() => f.store.saveMcpBinding(grant), /mcp-config-changed/);
  assert.equal(f.store.listMcpBindings().length, 0);
  f.store.saveMcpBinding({ ...grant, serverRevision: 2 });
  assert.equal(f.store.listMcpBindings()[0]?.tools[0]?.readOnly, true);
});

test('config, catalog, binding and generation changes invalidate old approval snapshots', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run();
  const a = f.execution('r');
  f.store.disconnectMcpServer({ serverId: f.server.serverId, generation: 'old' });
  assert.equal(f.store.listMcpServers()[0]?.generation, 'generation');
  f.store.publishMcpCatalog({
    serverId: f.server.serverId,
    expectedRevision: 1,
    generation: 'new',
    tools: [{ ...f.tool, hash: 'b'.repeat(64) }],
  });
  assert.equal(f.store.listMcpBindings()[0]?.tools.length, 0);
  assert.throws(
    () => f.store.beginMcpCall({ executionId: a.executionId, runId: 'r', snapshot: f.snapshot }),
    /mcp-config-changed/,
  );
});

test('MCP mode and policy checks reject automatic potential writes outside full access', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run('r', 'work', 'auto');
  const a = f.execution('r', 'running', f.snapshot, true);
  assert.throws(
    () => f.store.beginMcpCall({ executionId: a.executionId, runId: 'r', snapshot: f.snapshot }),
    /mcp-approval-denied/,
  );
  f.run('learn', 'learn');
  const b = f.execution('learn');
  assert.throws(
    () =>
      f.store.beginMcpCall({ executionId: b.executionId, runId: 'learn', snapshot: f.snapshot }),
    /mcp-unavailable/,
  );
});

test('run recovery preserves read-only failure classification in both audit and tool history', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.store.saveMcpBinding({
    ...f.store.listMcpBindings()[0]!,
    serverRevision: 1,
    tools: [{ name: f.tool.name, hash: f.tool.hash, readOnly: true }],
  });
  const snapshot = { ...f.snapshot, bindingRevision: 2, readOnly: true };
  f.run();
  const execution = f.execution('r', 'running', snapshot, true);
  f.store.beginMcpCall({ executionId: execution.executionId, runId: 'r', snapshot });
  f.store.finishRun({ runId: 'r', revision: 1, status: 'failed', content: '' });
  assert.equal(f.store.getMcpCallStatus(execution.executionId), 'failed');
  assert.equal(f.store.getToolExecution(execution.executionId)?.status, 'failed');
  assert.equal(f.store.listMcpUnresolved().length, 0);
});
