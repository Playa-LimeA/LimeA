import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpFixture } from '../../../tests/fixtures/mcp.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './open-database.ts';

test('unchanged catalog only rotates generation and rejects the old dispatch snapshot', async (t) => {
  const f = await mcpFixture();
  t.after(() => f.db.close());
  f.run();
  const oldExecution = f.execution('r');
  const beforeServer = f.store.listMcpServers()[0]!;
  const beforeBinding = f.store.listMcpBindings()[0]!;
  f.store.publishMcpCatalog({
    serverId: f.server.serverId,
    expectedRevision: beforeServer.revision,
    generation: 'reconnected',
    tools: [f.tool],
  });
  const afterServer = f.store.listMcpServers()[0]!;
  assert.deepEqual(afterServer, { ...beforeServer, generation: 'reconnected' });
  assert.deepEqual(f.store.listMcpBindings()[0], beforeBinding);
  assert.throws(
    () =>
      f.store.beginMcpCall({
        executionId: oldExecution.executionId,
        runId: 'r',
        snapshot: f.snapshot,
      }),
    /mcp-config-changed/,
  );
  assert.equal(f.store.getMcpCallStatus(oldExecution.executionId), null);
  const freshSnapshot = { ...f.snapshot, generation: afterServer.generation! };
  const freshExecution = f.execution('r', 'running', freshSnapshot);
  assert.equal(
    f.store.beginMcpCall({
      executionId: freshExecution.executionId,
      runId: 'r',
      snapshot: freshSnapshot,
    }),
    true,
  );
});

for (const relation of ['side-chat', 'subagent'] as const)
  test(`MCP dispatch rejects ${relation} ownership even with an otherwise valid approved work run`, async (t) => {
    const f = await mcpFixture();
    t.after(() => f.db.close());
    const parent = f.run('parent');
    const child = f.run('child');
    const execution = f.execution('child');
    if (relation === 'side-chat') {
      f.db
        .prepare(
          'INSERT INTO side_chats(parent_session_id,side_session_id,created_at) VALUES(?,?,0)',
        )
        .run(parent.sessionId, child.sessionId);
    } else {
      f.db
        .prepare(
          'INSERT INTO subagent_sessions(child_session_id,root_session_id,agent_id) VALUES(?,?,?)',
        )
        .run(child.sessionId, parent.sessionId, 'agent');
      f.db
        .prepare(
          "INSERT INTO subagent_tasks(task_id,agent_id,root_session_id,child_session_id,parent_run_id,child_run_id,execution_id,title,task,preset_json,status,created_at) VALUES('task','agent',?,?,?,?,?,'task','task','{}','running',0)",
        )
        .run(parent.sessionId, child.sessionId, parent.runId, child.runId, 'spawn');
    }
    const request = {
      executionId: execution.executionId,
      runId: child.runId,
      snapshot: f.snapshot,
    };
    assert.throws(() => f.store.beginMcpCall(request), /mcp-unavailable/);
    assert.equal(f.store.getMcpCallStatus(execution.executionId), null);
    // Remove only the tested ownership constraint; all other authorization facts stay identical.
    if (relation === 'side-chat')
      f.db.prepare('DELETE FROM side_chats WHERE side_session_id=?').run(child.sessionId);
    else f.db.prepare('DELETE FROM subagent_tasks WHERE child_session_id=?').run(child.sessionId);
    assert.equal(f.store.beginMcpCall(request), true);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
  });

for (const readOnly of [false, true])
  for (const status of ['pending', 'responded'] as const)
    test(`database startup settles ${status} ${readOnly ? 'read-only' : 'potential-effect'} audit left by an ended run`, async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'limea-mcp-recovery-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      const path = join(directory, 'state.sqlite');
      const f = await mcpFixture(path);
      let executionId: string;
      try {
        if (readOnly)
          f.store.saveMcpBinding({
            ...f.store.listMcpBindings()[0]!,
            serverRevision: 1,
            tools: [{ name: f.tool.name, hash: f.tool.hash, readOnly }],
          });
        const snapshot = { ...f.snapshot, readOnly, bindingRevision: readOnly ? 2 : 1 };
        f.run();
        executionId = f.execution('r', 'running', snapshot).executionId;
        f.store.beginMcpCall({ executionId, runId: 'r', snapshot });
        if (status === 'responded')
          f.store.finishMcpCall({
            executionId,
            generation: snapshot.generation,
            status,
            result: f.result,
          });
        // Simulate an earlier cleanup storage failure. No active run remains for interruptRuns to settle.
        f.db.prepare("UPDATE runs SET status='failed',finished_at=1 WHERE run_id='r'").run();
        assert.equal(f.store.getMcpCallStatus(executionId), status);
      } finally {
        // Bypass graceful application shutdown so the next open must perform recovery.
        f.db.close();
      }
      const before = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(
          before.prepare('SELECT status FROM mcp_calls WHERE execution_id=?').get(executionId)!
            .status,
          status,
        );
        assert.equal(
          before
            .prepare("SELECT json_extract(data,'$.generation') AS generation FROM mcp_servers")
            .get()!.generation,
          'generation',
        );
      } finally {
        before.close();
      }
      const reopened = await openDatabase({
        databasePath: path,
        migrationsDirectory: resolve('src/infrastructure/database/migrations'),
      });
      try {
        assert.equal(reopened.store.getMcpCallStatus(executionId), readOnly ? 'failed' : 'unknown');
        assert.equal(reopened.store.listMcpServers()[0]!.generation, null);
        if (readOnly) assert.equal(reopened.store.getToolExecution(executionId)!.status, 'failed');
        const audit = new DatabaseSync(path, { readOnly: true });
        try {
          assert.equal(audit.prepare('SELECT count(*) AS count FROM mcp_calls').get()!.count, 1);
          assert.equal(
            audit.prepare('SELECT dispatch_active FROM mcp_calls').get()!.dispatch_active,
            0,
          );
          assert.deepEqual(audit.prepare('PRAGMA foreign_key_check').all(), []);
        } finally {
          audit.close();
        }
      } finally {
        reopened.close();
      }
    });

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
