import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './open-database.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src/infrastructure/database/migrations');

test('0023 upgrades a database that already has image omission rows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skills-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const databasePath = join(directory, 'limea.sqlite');

  const before = await migrationFixture(directory, 'migrations-before', '0020_image_uploads');
  let database = await openDatabase({ databasePath, migrationsDirectory: before });
  database.store.createSession({ sessionId: 's', title: 't' });
  database.store.beginRun({
    sessionId: 's',
    runId: 'r',
    requestKey: 'k',
    inputMessageId: 'u',
    outputMessageId: 'a',
    content: 'hello',
  });
  database.close();

  const raw = new DatabaseSync(databasePath);
  raw.exec('PRAGMA foreign_keys=OFF');
  raw
    .prepare(
      "INSERT INTO model_steps(step_id, run_id, ordinal, status, started_at, finished_at) VALUES('step','r',1,'complete',1,2)",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO tool_executions(execution_id, run_id, step_id, call_id, message_id, part_id, ordinal, name, status, result_json, created_at, started_at, finished_at) VALUES('e','r','step','c','a','p',0,'ReadImage','succeeded','{}',1,1,2)",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO message_parts(message_id, part_id, ordinal, kind, content, state, started_at, ended_at, tool_execution_id) VALUES('a','p',0,'tool','','complete',1,2,'e')",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO tool_approvals(approval_id, execution_id, path, kind, access_mode, input_json, status, automatic, created_at, decided_at) VALUES('ap','e','/tmp/x','file','read','{}','approved',1,1,2)",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO tool_execution_policies(execution_id, permission_mode, shell_snapshot, captured_at) VALUES('e','auto',NULL,1)",
    )
    .run();
  raw
    .prepare(
      `INSERT INTO command_executions(execution_id, session_id, origin_run_id, job_id, status, cleanup_state, revision, finished_at, notification, delivery_run_id, logs_cleared_at, payload)
       VALUES('e','s','r','job','exited','verified',1,2,'none',NULL,NULL,'{"executionId":"e","sessionId":"s","originRunId":"r","status":"exited","jobId":"job","revision":1,"cleanupState":"verified"}')`,
    )
    .run();
  raw
    .prepare(
      "INSERT INTO image_context_omissions(execution_id, session_id, omitted_by_run_id, reason, created_at) VALUES('e','s','r','request-budget',1)",
    )
    .run();
  const snapshots = {
    message_parts: raw.prepare('SELECT * FROM message_parts ORDER BY message_id, part_id').all(),
    toolApprovals: raw.prepare('SELECT * FROM tool_approvals ORDER BY approval_id').all(),
    commandExecutions: raw.prepare('SELECT * FROM command_executions ORDER BY execution_id').all(),
    policies: raw.prepare('SELECT * FROM tool_execution_policies ORDER BY execution_id').all(),
    toolExecutions: raw.prepare('SELECT * FROM tool_executions ORDER BY execution_id').all(),
  };
  raw.close();

  const after = await migrationFixture(directory, 'migrations-after', '0023_skills');
  database = await openDatabase({ databasePath, migrationsDirectory: after });
  try {
    assert.deepEqual(database.store.listImageOmissions('s'), ['e']);
    const preference = database.store.setSkillEnabled({ skillId: 'pdf-tools', enabled: false });
    assert.equal(preference.skillId, 'pdf-tools');
    assert.equal(preference.enabled, false);
  } finally {
    database.close();
  }

  const inspected = new DatabaseSync(databasePath);
  try {
    assert.equal(
      inspected
        .prepare(
          "SELECT tool_execution_id FROM message_parts WHERE message_id = 'a' AND part_id = 'p'",
        )
        .get()!['tool_execution_id'],
      'e',
    );
    assert.equal(
      inspected.prepare('SELECT status FROM tool_approvals WHERE approval_id = ?').get('ap')![
        'status'
      ],
      'approved',
    );
    assert.equal(
      inspected.prepare('SELECT status FROM command_executions WHERE execution_id = ?').get('e')![
        'status'
      ],
      'exited',
    );
    assert.equal(
      inspected
        .prepare('SELECT permission_mode FROM tool_execution_policies WHERE execution_id = ?')
        .get('e')!['permission_mode'],
      'auto',
    );
    assert.deepEqual(
      inspected.prepare('SELECT * FROM message_parts ORDER BY message_id, part_id').all(),
      snapshots.message_parts,
    );
    assert.deepEqual(
      inspected.prepare('SELECT * FROM tool_approvals ORDER BY approval_id').all(),
      snapshots.toolApprovals,
    );
    assert.deepEqual(
      inspected.prepare('SELECT * FROM command_executions ORDER BY execution_id').all(),
      snapshots.commandExecutions,
    );
    assert.deepEqual(
      inspected.prepare('SELECT * FROM tool_execution_policies ORDER BY execution_id').all(),
      snapshots.policies,
    );
    assert.deepEqual(
      inspected.prepare('SELECT * FROM tool_executions ORDER BY execution_id').all(),
      snapshots.toolExecutions,
    );
    for (const index of [
      'tools_run',
      'approvals_status',
      'command_single_lease',
      'commands_session',
      'commands_notifications',
      'image_context_omissions_session',
    ]) {
      assert.equal(
        inspected
          .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'index' AND name = ?")
          .get(index)!['n'],
        1,
        index,
      );
    }
    assert.equal(
      inspected
        .prepare(
          "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'trigger' AND name = 'tool_execution_policy_immutable'",
        )
        .get()!['n'],
      1,
    );
    inspected.exec('PRAGMA foreign_keys=OFF');
    const insertLease = inspected.prepare(
      `INSERT INTO command_executions(execution_id, session_id, origin_run_id, job_id, status, cleanup_state, revision, finished_at, notification, delivery_run_id, logs_cleared_at, payload)
       VALUES(?, 's', 'r', ?, 'running', 'pending', 1, NULL, 'none', NULL, NULL, ?)`,
    );
    const leasePayload = (executionId: string, jobId: string) =>
      JSON.stringify({
        executionId,
        sessionId: 's',
        originRunId: 'r',
        status: 'running',
        jobId,
        revision: 1,
        cleanupState: 'pending',
      });
    insertLease.run('lease-1', 'lease-job', leasePayload('lease-1', 'lease-job'));
    assert.throws(
      () => insertLease.run('lease-2', 'lease-job-2', leasePayload('lease-2', 'lease-job-2')),
      /UNIQUE constraint failed/,
    );
    assert.throws(
      () =>
        inspected
          .prepare(
            "UPDATE tool_execution_policies SET permission_mode = 'full' WHERE execution_id = 'e'",
          )
          .run(),
      /tool-execution-policy-immutable/,
    );
  } finally {
    inspected.close();
  }
});

async function migrationFixture(directory: string, name: string, lastId: string): Promise<string> {
  const destination = join(directory, name);
  await cp(migrations, destination, { recursive: true });
  const manifest = JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8')).filter(
    (entry: { id: string }) => entry.id <= lastId,
  );
  await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest));
  return destination;
}

