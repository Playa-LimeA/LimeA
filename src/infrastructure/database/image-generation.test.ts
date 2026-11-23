import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { migrateDatabase, loadMigrations } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    loadMigrations(fileURLToPath(new URL('./migrations', import.meta.url))),
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  const config = store.saveImageService({
    enabled: true,
    endpoint: 'https://image.example/v1',
    model: 'custom',
    references: 'images',
    expectedRevision: 0,
    credential: 'fixture-ciphertext',
  });
  return { db, store, config };
}
type Store = ReturnType<typeof createRepositories>;
async function running(store: Store, sessionId: string, runId: string) {
  const messageId = runId + '-out';
  store.beginRun({
    sessionId,
    runId,
    requestKey: runId,
    inputMessageId: runId + '-in',
    outputMessageId: messageId,
    createSession: true,
    content: '生成图片',
  });
  const stepId = runId + '-step',
    executionId = randomUUID(),
    partId = randomUUID();
  await store.beginModelStep({ runId, stepId, ordinal: 0 });
  await store.beginTool({
    name: 'GenerateImage',
    runId,
    stepId,
    executionId,
    messageId,
    partId,
    ordinal: 0,
    callId: 'call',
    revision: 1,
    parts: [
      {
        partId,
        kind: 'tool',
        ordinal: 0,
        text: '',
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
        tool: {
          executionId,
          stepId,
          callId: 'call',
          name: 'GenerateImage',
          status: 'input-streaming',
          inputText: '',
          startedAt: null,
          finishedAt: null,
        },
      },
    ],
  });
  await store.finishModelStep(stepId);
  await store.queueTool({ executionId, input: { prompt: 'cover' } });
  assert.equal((await store.claimTool(executionId)).claimed, true);
  return { executionId, sessionId, messageId, runId };
}
const snapshot = (id: string): ImageReadResult => ({
  type: 'image-reference',
  imageRefId: id,
  filePath: 'generated:' + id,
  sizeBytes: 300,
  sha256: 'a'.repeat(64),
  mediaType: 'image/png',
  width: 50,
  height: 32,
});

for (const stop of ['process-interrupted', 'app-shutdown'])
  test('按发送和提交事实恢复生图 ' + stop, async (t) => {
    const { store, config } = await fixture(t);
    const cases = ['prepared', 'sent', 'response', 'rejected', 'committed'] as const;
    const executions = [];
    for (const name of cases) {
      const { executionId } = await running(store, name, name);
      executions.push(executionId);
      if (name === 'prepared') continue;
      const intent = { executionId, revision: config.revision };
      assert.equal(store.beginImageDispatch(intent), true);
      assert.equal(store.beginImageDispatch(intent), false);
      if (name === 'rejected' || name === 'response')
        store.recordImageResponse({
          executionId,
          rejected: name === 'rejected',
          detail: 'Request ID: fixture',
        });
      if (name === 'committed') {
        await assert.rejects(
          async () =>
            store.finishTool({
              executionId,
              status: 'succeeded',
              result: { type: 'generated-image', image: snapshot(randomUUID()) },
            }),
          /image-result-conflict/,
        );
        assert.equal(store.getImageDispatchStatus(executionId), 'pending');
        const same = {
          executionId,
          status: 'succeeded' as const,
          result: { type: 'generated-image' as const, image: snapshot(executionId) },
        };
        await store.finishTool(same);
        await store.finishTool(same);
      }
    }
    assert.equal(store.interruptRuns(stop), 5);
    assert.equal(store.interruptRuns(stop), 0);
    const records = await Promise.all(executions.map((id) => store.getToolExecution(id)));
    assert.deepEqual(
      records.map((r) => r?.status),
      ['cancelled', 'unknown', 'unknown', 'failed', 'succeeded'],
    );
    assert.equal(records[2]?.errorMessage, 'Request ID: fixture');
    assert.deepEqual(
      executions.map((id) => store.getImageDispatchStatus(id)),
      [null, 'pending', 'pending', 'failed', 'completed'],
    );
    for (const executionId of executions)
      assert.equal(store.beginImageDispatch({ executionId, revision: config.revision }), false);
  });

test('密钥与根地址绑定，关闭、换模型与重复保存使旧调用失效', async (t) => {
  const { store, config } = await fixture(t);
  const { executionId } = await running(store, 's', 'r');
  const edit = {
    enabled: true,
    model: 'new-model',
    references: 'auto' as const,
    expectedRevision: config.revision,
    endpoint: config.endpoint,
  };
  assert.throws(
    () => store.saveImageService({ ...edit, endpoint: 'https://new.example/v1' }),
    /image-key-required/,
  );
  assert.equal(store.saveImageService(edit).credential, config.credential);
  assert.throws(() => store.saveImageService(edit), /image-config-changed/);
  const off = store.saveImageService({
    ...edit,
    enabled: false,
    expectedRevision: config.revision + 1,
  });
  for (const revision of [config.revision, off.revision])
    assert.equal(store.beginImageDispatch({ executionId, revision }), false);
  assert.equal(store.getImageDispatchStatus(executionId), null);
});

test('分支只引用分叉点以前的成功结果与自己绑定的附件', async (t) => {
  const { db, store, config } = await fixture(t);
  async function finish(runId: string) {
    const run = await running(store, 'source', runId);
    store.beginImageDispatch({ revision: config.revision, executionId: run.executionId });
    await store.finishTool({
      executionId: run.executionId,
      status: 'succeeded',
      result: { type: 'generated-image', image: snapshot(run.executionId) },
    });
    store.finishRun({
      runId,
      revision: 2,
      parts: store.getMessage(run.messageId)!.parts,
      status: 'completed',
    });
    return run;
  }
  const first = await finish('one');
  const attachment = randomUUID();
  db.prepare(
    "INSERT INTO message_attachments(attachment_id,state,session_id,message_id,ordinal,kind,name,media_type,bytes,image_json,created_at) VALUES(?,'bound','source','one-in',0,'image','商品.png','image/png',300,?,1)",
  ).run(attachment, JSON.stringify(snapshot(attachment)));
  const later = await finish('two');
  store.createConversationBranch({
    sessionId: 'source',
    messageId: first.messageId,
    branchSessionId: 'branch',
    title: '分支',
  });
  const branch = await running(store, 'branch', 'followup');
  const other = await running(store, 'other', 'unrelated');
  const read = (sessionId: string, messageId: string, reference: string, preview = false) =>
    store.resolveGenerationReference({ sessionId, messageId, reference, preview });
  const ref = 'generated:' + first.executionId;
  assert.equal(read('branch', branch.messageId, ref)?.imageRefId, first.executionId);
  assert.equal(read('branch', branch.messageId, 'generated:' + later.executionId), null);
  assert.equal(read('source', 'one-in', ref), null);
  assert.equal(read('other', other.messageId, ref), null);
  assert.equal(read('branch', branch.messageId, ref, true), null);
  assert.equal(read('source', first.messageId, ref, true)?.imageRefId, first.executionId);
  const copy = db
    .prepare("SELECT attachment_id FROM message_attachments WHERE session_id='branch'")
    .get()!;
  assert.equal(read('branch', branch.messageId, 'attachment:' + attachment), null);
  assert.equal(
    read('branch', branch.messageId, 'attachment:' + copy.attachment_id)?.imageRefId,
    attachment,
  );
});
