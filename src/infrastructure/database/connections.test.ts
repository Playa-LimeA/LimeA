import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createDatabaseClient } from './client.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import { DEFAULT_CONNECTION_STATE } from '../../application/ports/connection-store.ts';
import { resolveGithubToolWrite } from '../../application/connections/providers/github-operations.ts';
import { resolveGmailToolWrite } from '../../application/connections/providers/gmail-operations.ts';
import { resolveTodoistToolWrite } from '../../application/connections/providers/todoist-operations.ts';
import { resolveDida365ToolWrite } from '../../application/connections/providers/dida365-operations.ts';
import { resolveBaiduNetdiskToolWrite } from '../../application/connections/providers/baidu-netdisk-operations.ts';
import { canonicalNotionWrite } from '../../application/connections/credential-write.ts';
import { pluginToolName } from '../../plugins/backend/tool-registry.ts';

test('0061 preserves pre-existing approval rows and their foreign keys', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
    await migrateDatabase(
      db,
      migrations.filter((m) => m.id < '0061'),
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    store.createSession({ sessionId: 's', title: 'Previous' });
    store.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'req',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'before',
    });
    db.prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('step','r',0,'streaming',0)",
    ).run();
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('e','r','step','c','o','part',0,'Read','running','{}',0,0)",
    ).run();
    db.prepare(
      "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('old','e','file','file','read','{}','approved',0,0)",
    ).run();
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    assert.equal(
      db.prepare("SELECT status FROM tool_approvals WHERE approval_id='old'").get()?.['status'],
      'approved',
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='approvals_status'")
        .get(),
    );
  } finally {
    db.close();
  }
});

test('0062 preserves existing 0061 write intents and upgrades their recoverability', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
    await migrateDatabase(
      db,
      migrations.filter((m) => m.id < '0062'),
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    store.createSession({ sessionId: 's', title: 'Before migration' });
    store.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'request',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'x',
    });
    db.prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('step','r',0,'streaming',0)",
    ).run();
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('e','r','step','call','o','part',0,?,'running','{}',0,0)",
    ).run(pluginToolName('connectors.notion', 'request_write'));
    db.prepare(
      "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at) VALUES('e','r','original',1,'hash','pending',123)",
    ).run();
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const row = db
      .prepare(
        "SELECT connection_id,status,created_at,resolved_at FROM connection_writes WHERE execution_id='e'",
      )
      .get();
    assert.equal(row?.['connection_id'], 'original');
    assert.equal(row?.['status'], 'pending');
    assert.equal(row?.['created_at'], 123);
    assert.equal(row?.['resolved_at'], null);
    createRepositories(db).recoverConnectionWrites();
    assert.equal(
      db.prepare("SELECT status FROM connection_writes WHERE execution_id='e'").get()?.['status'],
      'unknown',
    );
    assert.equal(createRepositories(db).listUnresolvedConnectionWrites()[0]?.workspaceId, null);
    assert.equal(createRepositories(db).listUnresolvedConnectionWrites()[0]?.workspaceName, null);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('write intent requires a matching manual approval, survives recovery, and cannot be replayed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-write-recovery-'));
  const path = join(root, 'writes.sqlite');
  let db = new DatabaseSync(path);
  try {
    const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='approvals_status'")
        .get(),
    );
    let store = createRepositories(db);
    store.createSession({ sessionId: 's', title: 'Existing' });
    store.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'request',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'x',
    });
    db.prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('step','r',0,'streaming',0)",
    ).run();
    const payload = {
      method: 'POST',
      path: '/v1/pages',
      body: { parent: { page_id: 'abc' }, properties: {} },
    };
    const request = canonicalNotionWrite(payload);
    const addExecution = (id: string) =>
      db
        .prepare(
          "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES(?,'r','step',?,'o',?,0,?,'running',?,0,0)",
        )
        .run(
          id,
          id,
          id,
          pluginToolName('connectors.notion', 'request_write'),
          JSON.stringify(payload),
        );
    addExecution('e1');
    const connectionId = randomUUID();
    store.bindConnectionRun({
      runId: 'r',
      sessionId: 's',
      connectionId,
      generation: 1,
      grantVersion: 1,
      installationId: randomUUID(),
      digest: 'a'.repeat(64),
    });
    const intent = {
      runId: 'r',
      sessionId: 's',
      executionId: 'e1',
      connectionId,
      generation: 1,
      method: request.method,
      path: request.path,
      hash: request.hash,
      createdAt: Date.now(),
      workspaceId: 'original-workspace',
      workspaceName: '原始工作区',
    };
    // A semantic tool's automatic approval is valid only with a persisted permissive policy.
    const semantic = JSON.stringify({ body: payload.body });
    for (const [n, mode] of [
      [1, 'request'],
      [2, 'auto'],
      [3, 'full'],
    ] as const) {
      const e = 'semantic' + n;
      addExecution(e);
      db.prepare('UPDATE tool_executions SET name=?, input_json=? WHERE execution_id=?').run(
        pluginToolName('connectors.notion', 'create_page'),
        semantic,
        e,
      );
      if (n === 1) {
        db.prepare('INSERT INTO character_library(character_id, latest_revision) VALUES(?,1)').run(
          'role:test',
        );
        db.prepare(
          "INSERT INTO character_revisions(character_id,revision,summary,runtime,archive) VALUES(?,1,?,'{}',X'00')",
        ).run('role:test', JSON.stringify({ name: '西西' }));
        db.prepare("INSERT OR REPLACE INTO run_characters(run_id,snapshot) VALUES('r',?)").run(
          JSON.stringify({ characterId: 'role:test', revision: 1 }),
        );
      }
      const approval = store.createApproval({
        approvalId: 'approval-' + e,
        executionId: e,
        inputJson: semantic,
        path: request.method + ' ' + request.path,
        kind: 'connection-write',
        accessMode: 'write',
        automatic: true,
      });
      if (n === 1) {
        assert.equal(approval.actorName, '西西');
        db.prepare('UPDATE character_revisions SET summary=? WHERE character_id=?').run(
          JSON.stringify({ name: '新名字' }),
          'role:test',
        );
        assert.equal(store.getApproval(approval.request.approvalId)?.actorName, '西西');
      }
      const nextIntent = { ...intent, executionId: e };
      assert.throws(() => store.beginConnectionWrite(nextIntent), /策略/);
      db.prepare("UPDATE runs SET permission_mode=? WHERE run_id='r'").run(mode);
      store.captureToolPolicy({ executionId: e, permissionMode: mode });
      if (mode === 'request') assert.throws(() => store.beginConnectionWrite(nextIntent), /策略/);
      else {
        assert.throws(() => store.beginConnectionWrite({ ...nextIntent, hash: 'f'.repeat(64) }));
        store.beginConnectionWrite(nextIntent);
        store.finishConnectionWrite({ executionId: e, status: 'completed', code: null });
        db.prepare(
          "UPDATE tool_executions SET status='succeeded',result_json='{}',finished_at=1 WHERE execution_id=?",
        ).run(e);
      }
    }
    assert.throws(() => store.beginConnectionWrite(intent));
    db.prepare(
      "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('a1','e1',?,'connection-write','write',?,'approved',0,0)",
    ).run(`${request.method} ${request.path}`, JSON.stringify(payload));
    assert.throws(() => store.beginConnectionWrite({ ...intent, hash: 'b'.repeat(64) }));
    store.beginConnectionWrite(intent);
    assert.throws(() => store.beginConnectionWrite(intent));
    assert.throws(() =>
      store.resolveConnectionWrite({ executionId: 'e1', resolvedAt: Date.now() }),
    );
    assert.throws(() =>
      store.resolveConnectionWrite({ executionId: 'missing', resolvedAt: Date.now() }),
    );
    db.close();
    db = new DatabaseSync(path);
    store = createRepositories(db);
    store.recoverConnectionWrites();
    assert.equal(
      db.prepare("SELECT status FROM connection_writes WHERE execution_id='e1'").get()?.['status'],
      'unknown',
    );
    store.finishConnectionWrite({ executionId: 'e1', status: 'completed', code: null });
    assert.equal(
      db.prepare("SELECT status FROM connection_writes WHERE execution_id='e1'").get()?.['status'],
      'unknown',
    );
    addExecution('e2');
    db.prepare(
      "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('a2','e2',?,'connection-write','write',?,'approved',0,0)",
    ).run(`${request.method} ${request.path}`, JSON.stringify(payload));
    assert.throws(
      () => store.beginConnectionWrite({ ...intent, executionId: 'e2' }),
      (error: unknown) =>
        Boolean(
          error &&
          typeof error === 'object' &&
          'detail' in error &&
          (error.detail as { code?: string }).code === 'connection-write-in-progress',
        ),
    );
    assert.equal(store.getConnectionWriteStatus('e2'), null);
    assert.equal(store.listUnresolvedConnectionWrites()[0]?.executionId, 'e1');
    assert.deepEqual(JSON.parse(store.listUnresolvedConnectionWrites()[0]!.inputJson), payload);
    assert.equal(store.listUnresolvedConnectionWrites()[0]?.workspaceId, 'original-workspace');
    assert.equal(store.listUnresolvedConnectionWrites()[0]?.workspaceName, '原始工作区');
    db.prepare("UPDATE runs SET status='interrupted',finished_at=1 WHERE run_id='r'").run();
    store.beginRun({
      sessionId: 's',
      runId: 'r2',
      requestKey: 'request2',
      inputMessageId: 'i2',
      outputMessageId: 'o2',
      content: 'again',
    });
    db.prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('step2','r2',0,'streaming',0)",
    ).run();
    const changedPayload = {
      ...payload,
      body: { ...payload.body, properties: { title: 'different' } },
    };
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('e3','r2','step2','c3','o2','p3',0,?,'running',?,0,0)",
    ).run(pluginToolName('connectors.notion', 'request_write'), JSON.stringify(changedPayload));
    db.prepare(
      "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('a3','e3',?,'connection-write','write',?,'approved',0,0)",
    ).run(`${request.method} ${request.path}`, JSON.stringify(changedPayload));
    const secondConnection = randomUUID();
    store.bindConnectionRun({
      runId: 'r2',
      sessionId: 's',
      connectionId: secondConnection,
      generation: 2,
      grantVersion: 2,
      installationId: randomUUID(),
      digest: 'b'.repeat(64),
    });
    const changedIntent = {
      ...intent,
      runId: 'r2',
      executionId: 'e3',
      connectionId: secondConnection,
      generation: 2,
      hash: canonicalNotionWrite(changedPayload).hash,
    };
    assert.throws(
      () => store.beginConnectionWrite(changedIntent),
      (error: unknown) =>
        Boolean(
          error &&
          typeof error === 'object' &&
          'detail' in error &&
          (error.detail as { code?: string }).code === 'connection-write-in-progress',
        ),
    );
    assert.equal(store.getConnectionWriteStatus('e3'), null);
    const resolvedAt = Date.now();
    store.resolveConnectionWrite({ executionId: 'e1', resolvedAt });
    assert.equal(
      db.prepare("SELECT status FROM connection_writes WHERE execution_id='e1'").get()?.['status'],
      'resolved',
    );
    assert.equal(
      db.prepare("SELECT resolved_at FROM connection_writes WHERE execution_id='e1'").get()?.[
        'resolved_at'
      ],
      resolvedAt,
    );
    assert.equal(store.listUnresolvedConnectionWrites().length, 0);
    assert.equal(store.getConnectionWriteStatus('e1'), 'resolved');
    store.beginConnectionWrite(changedIntent);
    store.finishConnectionWrite({
      executionId: 'e3',
      status: 'failed',
      code: 'connection-capability-denied',
    });
    assert.equal(store.getConnectionWriteStatus('e3'), 'failed');
    db.prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('e4','r2','step2','c4','o2','p4',0,?,'running',?,0,0)",
    ).run(pluginToolName('connectors.notion', 'request_write'), JSON.stringify(changedPayload));
    db.prepare(
      "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('a4','e4',?,'connection-write','write',?,'approved',0,0)",
    ).run(`${request.method} ${request.path}`, JSON.stringify(changedPayload));
    store.beginConnectionWrite({ ...changedIntent, executionId: 'e4' });
    store.finishConnectionWrite({
      executionId: 'e4',
      status: 'failed',
      code: 'connection-capability-denied',
    });
    const addCurrentExecution = (id: string) => {
      db.prepare(
        "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES(?,'r2','step2',?,'o2',?,0,?,'running',?,0,0)",
      ).run(
        id,
        id,
        id,
        pluginToolName('connectors.notion', 'request_write'),
        JSON.stringify(changedPayload),
      );
      db.prepare(
        "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES(?,?,?,'connection-write','write',?,'approved',0,0)",
      ).run(
        `approval_${id}`,
        id,
        `${request.method} ${request.path}`,
        JSON.stringify(changedPayload),
      );
    };
    addCurrentExecution('e5');
    addCurrentExecution('e6');
    store.beginConnectionWrite({ ...changedIntent, executionId: 'e5' });
    store.finishConnectionWrite({ executionId: 'e5', status: 'completed', code: null });
    assert.throws(() => store.beginConnectionWrite({ ...changedIntent, executionId: 'e6' }));
    assert.equal(store.listUnresolvedConnectionWrites().length, 0);
    db.prepare(
      "UPDATE tool_executions SET status='unknown',finished_at=1 WHERE execution_id='e5'",
    ).run();
    assert.equal(store.listUnresolvedConnectionWrites()[0]?.executionId, 'e5');
    store.resolveConnectionWrite({ executionId: 'e5', resolvedAt: Date.now() });
    store.beginConnectionWrite({ ...changedIntent, executionId: 'e6' });
    store.finishConnectionWrite({ executionId: 'e6', status: 'completed', code: null });
    // A lost finishTool reply must not turn a persisted successful tool into an unknown write.
    db.prepare(
      "UPDATE tool_executions SET status='succeeded',result_json='{}',finished_at=1 WHERE execution_id='e6'",
    ).run();
    addCurrentExecution('e7');
    store.beginConnectionWrite({ ...changedIntent, executionId: 'e7' });
    store.finishConnectionWrite({ executionId: 'e7', status: 'completed', code: null });
    // Simulate finishTool not being committed before process termination.
    db.close();
    db = new DatabaseSync(path);
    store = createRepositories(db);
    store.recoverConnectionWrites();
    assert.equal(store.getConnectionWriteStatus('e6'), 'completed');
    assert.equal(store.getConnectionWriteStatus('e7'), 'unknown');
    assert.equal(store.listUnresolvedConnectionWrites()[0]?.executionId, 'e7');
    addCurrentExecution('e8');
    assert.throws(() => store.beginConnectionWrite({ ...changedIntent, executionId: 'e8' }));
    store.resolveConnectionWrite({ executionId: 'e7', resolvedAt: Date.now() });
    store.beginConnectionWrite({ ...changedIntent, executionId: 'e8' });
    store.finishConnectionWrite({ executionId: 'e8', status: 'failed', code: null });
    assert.equal(
      db.prepare("SELECT status FROM connection_writes WHERE execution_id='e1'").get()?.['status'],
      'resolved',
    );
    assert.equal(
      db.prepare("SELECT resolved_at FROM connection_writes WHERE execution_id='e1'").get()?.[
        'resolved_at'
      ],
      resolvedAt,
    );
    for (let i = 0; i < 101; i++) {
      const id = `bulk_${i}`;
      db.prepare(
        "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES(?,'r2','step2',?,'o2',?,0,?,'running',?,0,0)",
      ).run(
        id,
        id,
        id,
        pluginToolName('connectors.notion', 'request_write'),
        JSON.stringify(payload),
      );
      db.prepare(
        "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at) VALUES(?,'r2',?,2,?,'unknown',?)",
      ).run(id, secondConnection, `hash_${i}`, i + 1);
    }
    const firstPage = store.listUnresolvedConnectionWrites();
    assert.equal(firstPage.length, 100);
    store.resolveConnectionWrite({
      executionId: firstPage[0]!.executionId,
      resolvedAt: Date.now(),
    });
    assert.equal(store.listUnresolvedConnectionWrites().length, 100);
    assert.ok(
      !store
        .listUnresolvedConnectionWrites()
        .some((row) => row.executionId === firstPage[0]!.executionId),
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
    assert.ok(root.startsWith(join(tmpdir(), 'limea-write-recovery-')));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('0060 upgrades existing databases, preserves conversations and uses revision CAS for encrypted connection state', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
    await migrateDatabase(
      db,
      migrations.filter((m) => m.id < '0060'),
      () => {},
      async () => {},
    );
    const old = createRepositories(db);
    old.createSession({ sessionId: 's', title: 'Existing' });
    old.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'request',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'Existing message',
    });
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    assert.equal(store.getRun('r')?.status, 'running');
    assert.deepEqual(store.getConnectionState(), DEFAULT_CONNECTION_STATE);
    store.saveConnectionState({
      expectedRevision: 0,
      state: { ...DEFAULT_CONNECTION_STATE, revision: 1 },
    });
    assert.throws(() =>
      store.saveConnectionState({
        expectedRevision: 0,
        state: { ...DEFAULT_CONNECTION_STATE, revision: 1 },
      }),
    );
    assert.equal(store.getConnectionState().revision, 1);
    const binding = {
      runId: 'r',
      sessionId: 's',
      connectionId: randomUUID(),
      generation: 1,
      grantVersion: 1,
      installationId: randomUUID(),
      digest: 'a'.repeat(64),
    };
    store.bindConnectionRun(binding);
    store.bindConnectionRun({ ...binding, connectionId: randomUUID() });
    assert.deepEqual(store.getConnectionRun('r'), binding);
    assert.throws(() => store.bindConnectionRun({ ...binding, sessionId: 'other' }));
    store.beginConnectionRead({
      id: 'read',
      runId: 'r',
      sessionId: 's',
      executionId: 'execution',
      connectionId: binding.connectionId,
      generation: 1,
      operation: 'search',
      createdAt: Date.now(),
    });
    store.recoverConnectionReads();
    assert.equal(
      db.prepare('SELECT status FROM connection_reads WHERE id=?').get('read')!['status'],
      'unknown',
    );
    store.finishConnectionRead({ id: 'read', status: 'completed', code: null });
    assert.equal(
      db.prepare('SELECT status FROM connection_reads WHERE id=?').get('read')!['status'],
      'unknown',
    );
    store.finishConnectionRun('r');
    assert.equal(store.getConnectionRun('r'), null);
  } finally {
    db.close();
  }
});

test('real database worker persists connection snapshots across close/reopen and rejects stale writers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-connection-db-'));
  const options = {
    workerPath: fileURLToPath(new URL('./worker.ts', import.meta.url)),
    databasePath: join(root, 'limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  let client = createDatabaseClient(options);
  try {
    await client.ready;
    const state = {
      ...DEFAULT_CONNECTION_STATE,
      revision: 1,
      current: {
        id: randomUUID(),
        generation: 1,
        credentialVersion: 1,
        status: 'connected' as const,
        identity: { workspaceName: 'Fixture' },
        credentials: 'encrypted-vault-envelope',
        expiresAt: null,
        expiryKnowledge: 'unknown' as const,
        remoteRevocation: 'not_requested' as const,
        error: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    };
    await client.store.saveConnectionState({ expectedRevision: 0, state });
    await assert.rejects(client.store.saveConnectionState({ expectedRevision: 0, state }));
    await client.close();
    client = createDatabaseClient(options);
    await client.ready;
    assert.deepEqual(await client.store.getConnectionState(), state);
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const registration of ['google', 'github', 'todoist', 'dida365', 'baidu-netdisk'] as const)
  test(`${registration} and Notion isolate state, run bindings and exact approved writes`, async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
      await migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {},
      );
      const repo = createRepositories(db);
      const next = { ...DEFAULT_CONNECTION_STATE, revision: 1 };
      repo.saveConnectionState({ state: next, expectedRevision: 0 });
      assert.equal(repo.getConnectionState(registration).revision, 0);
      repo.saveConnectionState({ registration: registration, state: next, expectedRevision: 0 });
      repo.saveConnectionState({
        registration: registration,
        state: { ...next, revision: 2 },
        expectedRevision: 1,
      });
      assert.equal(repo.getConnectionState().revision, 1);
      assert.equal(repo.getConnectionState(registration).revision, 2);
      repo.createSession({ sessionId: 'both', title: 'Two connections' });
      repo.beginRun({
        sessionId: 'both',
        runId: 'shared',
        requestKey: 'both',
        inputMessageId: 'msg',
        content: 'test',
        outputMessageId: 'reply',
      });
      const run = {
        runId: 'shared',
        sessionId: 'both',
        connectionId: randomUUID(),
        generation: 1,
        grantVersion: 1,
        installationId: randomUUID(),
        digest: 'a'.repeat(64),
      };
      repo.bindConnectionRun(run);
      const mail = {
        ...run,
        connectionId: randomUUID(),
        permissionSet:
          registration === 'github'
            ? ('github-repository' as const)
            : registration === 'todoist'
              ? ('todoist-read-write' as const)
              : registration === 'dida365'
                ? ('dida365-read-write' as const)
                : registration === 'baidu-netdisk'
                  ? ('baidu-netdisk-read-write' as const)
                  : ('gmail-modify' as const),
      };
      repo.bindConnectionRun(mail, registration);
      assert.equal(repo.getConnectionRun('shared')?.connectionId, run.connectionId);
      assert.equal(repo.getConnectionRun('shared', registration)?.connectionId, mail.connectionId);
      const name = pluginToolName(
        registration === 'github'
          ? 'connectors.github'
          : registration === 'todoist'
            ? 'connectors.todoist'
            : registration === 'dida365'
              ? 'connectors.dida365'
              : registration === 'baidu-netdisk'
                ? 'connectors.baidu-netdisk'
                : 'connectors.gmail',
        registration === 'github'
          ? 'write'
          : registration === 'todoist' || registration === 'dida365'
            ? 'create_task'
            : registration === 'baidu-netdisk'
              ? 'create_folder'
              : 'send_message',
      );
      const input =
        registration === 'github'
          ? {
              method: 'PUT',
              path: '/repos/Playa-LimeA/LimeA-Rules/contents/test.md',
              body: { message: 'Update', content: 'Zml4dHVyZQ==', sha: 'base' },
            }
          : registration === 'todoist'
            ? { content: 'Prepare release', priority: 4 }
            : registration === 'dida365'
              ? { title: '准备发布', priority: 5 }
              : registration === 'baidu-netdisk'
                ? { path: '/apps/LimeA/Docs' }
                : { to: ['owner@example.org'], subject: 'Meeting', text: 'Confirmed' };
      const resolveWrite =
        registration === 'github'
          ? resolveGithubToolWrite
          : registration === 'todoist'
            ? resolveTodoistToolWrite
            : registration === 'dida365'
              ? resolveDida365ToolWrite
              : registration === 'baidu-netdisk'
                ? resolveBaiduNetdiskToolWrite
                : resolveGmailToolWrite;
      const request = resolveWrite(name, input);
      db.prepare(
        "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES('step','shared',0,'streaming',0)",
      ).run();
      db.prepare(
        "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES('mail','shared','step','call','reply','part',0,?,'running',?,0,0)",
      ).run(name, JSON.stringify(input));
      const intent = {
        registration,
        runId: 'shared',
        sessionId: 'both',
        executionId: 'mail',
        connectionId: mail.connectionId,
        generation: 1,
        method: request.method,
        path: request.path,
        hash: request.hash,
        createdAt: 1,
      };
      assert.throws(() => repo.beginConnectionWrite(intent));
      db.prepare(
        "INSERT INTO tool_approvals(approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at) VALUES('approve','mail',?,'connection-write','write',?,'approved',0,0)",
      ).run(request.method + ' ' + request.path, JSON.stringify(input));
      assert.throws(() =>
        repo.beginConnectionWrite({
          ...intent,
          registration: 'notion',
          connectionId: run.connectionId,
        }),
      );
      const replacement = resolveWrite(
        name,
        registration === 'github'
          ? {
              ...(input as { method: string; path: string; body: Record<string, unknown> }),
              body: {
                ...(input as { body: Record<string, unknown> }).body,
                content: 'b3RoZXI=',
              },
            }
          : registration === 'todoist'
            ? { content: 'Different task', priority: 4 }
            : registration === 'dida365'
              ? { title: '另一项任务', priority: 5 }
              : registration === 'baidu-netdisk'
                ? { path: '/apps/LimeA/Other' }
                : { ...(input as Record<string, unknown>), to: ['other@example.org'] },
      );
      assert.throws(() => repo.beginConnectionWrite({ ...intent, hash: replacement.hash }));
      repo.beginConnectionWrite(intent);
      repo.finishConnectionWrite({
        executionId: 'mail',
        status: 'unknown',
        code: 'connection-write-unknown',
      });
      assert.equal(repo.listUnresolvedConnectionWrites('notion').length, 0);
      assert.equal(repo.listUnresolvedConnectionWrites(registration)[0]?.executionId, 'mail');
      assert.throws(() =>
        repo.resolveConnectionWrite({ registration: 'notion', executionId: 'mail', resolvedAt: 2 }),
      );
      repo.resolveConnectionWrite({
        registration: registration,
        executionId: 'mail',
        resolvedAt: 2,
      });
      repo.finishConnectionRun('shared', registration);
      assert.ok(repo.getConnectionRun('shared'));
      assert.equal(repo.getConnectionRun('shared', registration), null);
    } finally {
      db.close();
    }
  });
