import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpFixture } from '../../../tests/fixtures/mcp.ts';
import { receipt } from '../../shared/contracts/computer-use.ts';
import { createRepositories } from './repositories.ts';
import { DatabaseSync } from 'node:sqlite';
function action(f: Awaited<ReturnType<typeof mcpFixture>>, id: string) {
  const run = f.run(id);
  f.db
    .prepare(
      "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at,finished_at) VALUES(?,?,1,'complete',0,0)",
    )
    .run(id, id);
  f.db
    .prepare(
      "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) VALUES(?,?,?,?,?,?,1,'ComputerAct','running',?,0,0)",
    )
    .run(
      id,
      id,
      id,
      id,
      run.outputMessageId,
      id,
      JSON.stringify({ action: 'invoke', token: randomUUID() }),
    );
}
test('电脑写入全局互斥，持久待核对项在重启后仍阻止写入，无回执不能成功', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-action-'));
  let open: DatabaseSync | undefined;
  t.after(async () => {
    open?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const path = join(root, 'local.sqlite'),
    f = await mcpFixture(path);
  open = f.db;
  action(f, 'a');
  action(f, 'b');
  assert.ok(f.store.beginComputerAction('a'));
  assert.equal(f.store.beginComputerAction('b'), false);
  assert.throws(() =>
    f.store.finishTool({
      executionId: 'a',
      status: 'succeeded',
      result: receipt('review', 'done'),
    }),
  );
  assert.equal(f.store.computerActionStatus('a'), 'pending');
  f.store.recordComputerReply('a', 'responded', true);
  f.store.finishTool({ executionId: 'a', status: 'succeeded', result: receipt('review', 'done') });
  assert.equal(f.store.computerActionStatus('a'), 'completed');
  assert.equal(f.store.pendingComputerAction()?.id, 'a');
  assert.throws(() => f.store.resolveComputerAction('a', true));
  f.db.prepare("UPDATE runs SET status='completed',finished_at=1 WHERE run_id='a'").run();
  f.db.close();
  const db = (open = new DatabaseSync(path));
  const store = createRepositories(db);
  assert.equal(store.beginComputerAction('b'), false);
  store.resolveComputerAction('a', true);
  assert.equal(store.computerActionStatus('a'), 'resolved');
  assert.equal(store.beginComputerAction('b'), true);
  store.interruptRuns('process-interrupted');
  assert.equal(store.computerActionStatus('b'), 'unknown');
  assert.equal(store.pendingComputerAction()?.id, 'b');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
