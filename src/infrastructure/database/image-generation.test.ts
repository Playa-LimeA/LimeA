import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { migrateDatabase, loadMigrations } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import { recoverImageOutputs } from './image-outputs.ts';
import { createHistoryProjector } from '../../application/conversations/history-projection.ts';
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
type RunMode = 'work' | 'chat';
function beginRun(
  store: Store,
  sessionId: string,
  runId: string,
  conversationMode: RunMode = 'work',
  content = '生成图片',
  workspaceRoot?: string,
) {
  const messageId = runId + '-out';
  store.beginRun({
    sessionId,
    runId,
    requestKey: runId,
    inputMessageId: runId + '-in',
    outputMessageId: messageId,
    createSession: true,
    conversationMode,
    content,
    ...(workspaceRoot ? { workspaceRoot } : {}),
  });
  return messageId;
}
async function running(
  store: Store,
  sessionId: string,
  runId: string,
  {
    executionId = randomUUID(),
    conversationMode = 'work',
    workspaceRoot,
  }: {
    executionId?: string;
    conversationMode?: RunMode;
    workspaceRoot?: string;
  } = {},
) {
  const messageId = beginRun(store, sessionId, runId, conversationMode, '生成图片', workspaceRoot);
  const stepId = runId + '-step';
  const partId = randomUUID();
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
const imageLink = (executionId: string) => `![商品图](generated:${executionId})`;

function succeed(store: Store, executionId: string, revision: number) {
  assert.equal(store.beginImageDispatch({ executionId, revision }), true);
  store.finishTool({
    executionId,
    status: 'succeeded',
    result: { type: 'generated-image', image: snapshot(executionId) },
  });
}

function finish(store: Store, run: Awaited<ReturnType<typeof running>>, text?: string) {
  const parts = store.getMessage(run.messageId)!.parts;
  if (text)
    parts.push({
      partId: randomUUID(),
      kind: 'text',
      ordinal: parts.length,
      state: 'complete',
      text,
      startedAt: 1,
      endedAt: 2,
    });
  store.finishRun({ runId: run.runId, revision: 2, parts, status: 'completed' });
}

test('重启恢复已生成图片，并保留同会话写盘核对和排他重试', async (t) => {
  const { db, store, config } = await fixture(t);
  const root = process.platform === 'win32' ? 'C:\\fixture' : '/fixture';
  const run = await running(store, 'image-workspace', 'saving', { workspaceRoot: root });
  const id = run.executionId;
  const image = snapshot(id);
  const target = { root, rootIdentity: '1:2', path: 'images/cover.png' };
  assert.equal(store.beginImageDispatch({ executionId: id, revision: config.revision }), true);
  assert.equal(
    store.stageImageOutput({ executionId: id, target, image, sourceDigest: image.sha256 }),
    true,
  );
  assert.equal(store.claimImageOutput(id, 'ready'), true);
  assert.equal(store.claimImageOutput(id, 'ready'), false);
  assert.equal(store.setImageOutputDigest(id, image.sha256), true);
  store.interruptRuns('process-interrupted');

  assert.equal(store.getToolExecution(id)?.status, 'succeeded');
  assert.equal(store.getImageDispatchStatus(id), 'completed');
  assert.equal(store.readImageOutput({ ...run, sessionId: 'other' }), null);
  assert.equal(store.readImageOutput({ ...run, messageId: 'other' }), null);
  assert.equal(store.readImageOutput(run)?.status, 'unknown');
  assert.equal(store.imageOutputSourceRetained(id), true);
  assert.equal(store.claimImageOutput(id, 'unknown'), true);
  recoverImageOutputs(db);
  assert.equal(store.readImageOutput(run)?.status, 'unknown');
  assert.equal(
    store.finishImageOutput({ executionId: id, from: 'unknown', status: 'saved' }),
    true,
  );
  assert.equal(store.imageOutputSourceRetained(id), false);
});

test('原图还未暂存时恢复图库，保存状态只投影到原会话原消息的模型历史', async (t) => {
  const { store, config } = await fixture(t);
  const root = process.platform === 'win32' ? 'C:\\fixture' : '/fixture';
  const run = await running(store, 'image-workspace', 'staging', { workspaceRoot: root });
  const id = run.executionId;
  const image = snapshot(id);
  const target = { root, rootIdentity: '1:2', path: 'images/cover.png' };
  assert.equal(store.beginImageDispatch({ executionId: id, revision: config.revision }), true);
  assert.equal(
    store.stageImageOutput({ executionId: id, target, image, sourceDigest: image.sha256 }),
    true,
  );
  store.interruptRuns('process-interrupted');
  assert.deepEqual(
    store.resolveGenerationReference({
      sessionId: run.sessionId,
      messageId: run.messageId,
      reference: image.filePath,
      preview: 'gallery',
    }),
    image,
  );
  const original = store.getToolExecution(id)?.result;
  assert.equal(original?.type, 'generated-image');
  assert.deepEqual(original.output, { path: target.path, status: 'failed' });

  assert.equal(store.claimImageOutput(id, 'failed'), true);
  assert.equal(store.setImageOutputDigest(id, image.sha256), true);
  assert.equal(
    store.finishImageOutput({ executionId: id, from: 'writing', status: 'saved' }),
    true,
  );
  let lookupUnavailable = false;
  const project = createHistoryProjector(
    {
      conversations: {
        getToolExecution: async (executionId) => store.getToolExecution(executionId),
        getQuestion: async (executionId) => store.getQuestion(executionId),
        readImageOutput: async (input) => {
          if (lookupUnavailable) throw new Error('current save status unavailable');
          return store.readImageOutput(input);
        },
      },
    },
    'next',
  );
  const message = store.getMessage(run.messageId)!;
  for (const [scope, expected, unavailable] of [
    [message, 'saved', false],
    [{ ...message, sessionId: 'another-session' }, 'failed', false],
    [{ ...message, messageId: 'another-message' }, 'failed', false],
    [message, 'failed', true],
  ] as const) {
    lookupUnavailable = unavailable;
    const result = (await project(scope)).messages.find((entry) => entry.role === 'tool');
    const output = result?.content.find((part) => part.type === 'tool-result')?.output;
    assert.equal(output?.type, 'text');
    assert.deepEqual(JSON.parse(output.value).output, { path: target.path, status: expected });
  }
  assert.deepEqual(store.getToolExecution(id)?.result, original);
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

test('多协议与高级配置字段持久保存且缺省回落默认值', async (t) => {
  const { store, config } = await fixture(t);
  assert.equal(config.protocol, 'openai-images');
  assert.equal(config.editTransport, 'auto');
  assert.equal(config.referenceLimit, null);
  assert.equal(config.resolution, 'auto');

  const updated = store.saveImageService({
    enabled: true,
    protocol: 'google-gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-3-pro-image-preview',
    references: 'images',
    editTransport: 'edits-json',
    referenceLimit: 8,
    resolution: '2K',
    expectedRevision: config.revision,
    credential: 'gemini-ciphertext',
  });
  assert.equal(updated.protocol, 'google-gemini');
  assert.equal(updated.editTransport, 'edits-json');
  assert.equal(updated.referenceLimit, 8);
  assert.equal(updated.resolution, '2K');
  assert.deepEqual(store.getImageService(), updated);
});

test('分支只引用分叉点以前的成功结果与自己绑定的附件', async (t) => {
  const { db, store, config } = await fixture(t);
  async function draw(runId: string) {
    const run = await running(store, 'source', runId, { conversationMode: 'chat' });
    succeed(store, run.executionId, config.revision);
    finish(store, run, imageLink(run.executionId));
    return run;
  }
  const first = await draw('one');
  const attachment = randomUUID();
  db.prepare(
    "INSERT INTO message_attachments(attachment_id,state,session_id,message_id,ordinal,kind,name,media_type,bytes,image_json,created_at) VALUES(?,'bound','source','one-in',0,'image','商品.png','image/png',300,?,1)",
  ).run(attachment, JSON.stringify(snapshot(attachment)));
  const later = await draw('two');
  store.createConversationBranch({
    sessionId: 'source',
    messageId: first.messageId,
    branchSessionId: 'branch',
    title: '分支',
  });
  const branchMessageId = beginRun(store, 'branch', 'followup', 'chat');
  store.saveOutput({
    runId: 'followup',
    revision: 1,
    content: [imageLink(first.executionId), imageLink(later.executionId)].join('\n\n'),
  });
  const other = await running(store, 'other', 'unrelated');
  const read = (
    sessionId: string,
    messageId: string,
    reference: string,
    preview?: 'gallery' | 'message',
  ) =>
    store.resolveGenerationReference({
      sessionId,
      messageId,
      reference,
      ...(preview && { preview }),
    });
  const ref = 'generated:' + first.executionId;
  const laterRef = 'generated:' + later.executionId;
  assert.equal(read('branch', branchMessageId, ref)?.imageRefId, first.executionId);
  assert.equal(read('branch', branchMessageId, ref, 'message')?.imageRefId, first.executionId);
  assert.equal(read('branch', branchMessageId, laterRef), null);
  assert.equal(read('branch', branchMessageId, laterRef, 'message'), null);
  assert.equal(read('source', 'one-in', ref), null);
  assert.equal(read('other', other.messageId, ref), null);
  assert.equal(read('branch', branchMessageId, ref, 'gallery'), null);
  assert.equal(read('source', first.messageId, ref, 'gallery')?.imageRefId, first.executionId);
  assert.equal(read('source', first.messageId, ref, 'message')?.imageRefId, first.executionId);
  const copiedMessage = db
    .prepare(
      'SELECT b.message_id FROM conversation_branch_messages b JOIN messages m USING (message_id) WHERE m.session_id=? AND b.source_message_id=?',
    )
    .get('branch', first.messageId)!;
  assert.equal(
    read('branch', String(copiedMessage.message_id), ref, 'message')?.imageRefId,
    first.executionId,
  );
  const copy = db
    .prepare("SELECT attachment_id FROM message_attachments WHERE session_id='branch'")
    .get()!;
  assert.equal(read('branch', branchMessageId, 'attachment:' + attachment), null);
  assert.equal(
    read('branch', branchMessageId, 'attachment:' + copy.attachment_id)?.imageRefId,
    attachment,
  );
});

test('正文预览只允许助手已保存的显式图片和当时可见的成功来源', async (t) => {
  const { db, store, config } = await fixture(t);
  async function settle(sessionId: string, runId: string, options?: Parameters<typeof running>[3]) {
    const run = await running(store, sessionId, runId, { conversationMode: 'chat', ...options });
    succeed(store, run.executionId, config.revision);
    finish(store, run);
    return run;
  }

  const first = await settle('source', 'first');
  const outside = await settle('work', 'outside', { conversationMode: 'work' });
  const unsuccessful = [];
  for (const status of ['cancelled', 'failed', 'unknown'] as const) {
    const run = await running(store, 'source', status, { conversationMode: 'chat' });
    store.finishTool({ executionId: run.executionId, status });
    finish(store, run);
    unsuccessful.push(run.executionId);
  }

  const messageId = beginRun(store, 'source', 'anchor', 'chat', imageLink(first.executionId));
  const read = (executionId: string, anchor = messageId) =>
    store.resolveGenerationReference({
      sessionId: 'source',
      messageId: anchor,
      reference: 'generated:' + executionId,
      preview: 'message',
    });
  assert.equal(read(first.executionId), null);
  assert.equal(read(first.executionId, 'anchor-in'), null);
  const reason = {
    partId: randomUUID(),
    kind: 'reasoning' as const,
    ordinal: 0,
    state: 'complete' as const,
    text: imageLink(first.executionId),
    startedAt: 1,
    endedAt: 2,
  };
  const textPart = {
    partId: randomUUID(),
    kind: 'text' as const,
    ordinal: 1,
    state: 'streaming' as const,
    text: [
      `\`${imageLink(first.executionId)}\``,
      `[普通链接](generated:${first.executionId})`,
      imageLink(first.executionId).slice(0, -1),
      '![引用式图片][reference]',
      `[reference]: generated:${first.executionId}`,
    ].join('\n\n'),
    startedAt: 2,
    endedAt: null,
  };
  store.saveOutput({ runId: 'anchor', revision: 1, parts: [reason, textPart] });
  assert.equal(read(first.executionId), null);

  const futureId = randomUUID();
  const ids = [first.executionId, outside.executionId, futureId, ...unsuccessful];
  store.finishRun({
    runId: 'anchor',
    revision: 2,
    status: 'completed',
    parts: [
      reason,
      {
        ...textPart,
        state: 'complete',
        text: [textPart.text, ...ids.map(imageLink)].join('\n\n'),
        endedAt: 3,
      },
    ],
  });
  await settle('source', 'future', { executionId: futureId });
  assert.equal(read(first.executionId)?.imageRefId, first.executionId);
  for (const id of ids.slice(1)) assert.equal(read(id), null);

  const hide = db.prepare(
    "INSERT INTO conversation_command_messages (message_id,request_key,command,model_visible) VALUES (?,'test','compact',0)",
  );
  hide.run(messageId);
  assert.equal(read(first.executionId), null);
  db.prepare('DELETE FROM conversation_command_messages WHERE message_id=?').run(messageId);
  hide.run(first.messageId);
  assert.equal(read(first.executionId), null);

  const workMessageId = beginRun(store, 'work', 'work-anchor', 'work');
  store.saveOutput({
    runId: 'work-anchor',
    revision: 1,
    content: imageLink(outside.executionId),
  });
  const workReference = { sessionId: 'work', reference: 'generated:' + outside.executionId };
  assert.equal(
    store.resolveGenerationReference({
      ...workReference,
      messageId: workMessageId,
      preview: 'message',
    }),
    null,
  );
  assert.equal(
    store.resolveGenerationReference({ ...workReference, messageId: workMessageId })?.imageRefId,
    outside.executionId,
  );
  assert.equal(
    store.resolveGenerationReference({
      ...workReference,
      messageId: outside.messageId,
      preview: 'gallery',
    })?.imageRefId,
    outside.executionId,
  );
});
