import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src', 'infrastructure', 'database', 'migrations');

type Store = Awaited<ReturnType<typeof openDatabase>>['store'];

async function withStore(action: (store: Store) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-branches-'));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: migrations,
  });
  try {
    await action(database.store);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const run = (sessionId: string, key: string): BeginRun => ({
  sessionId,
  runId: `${sessionId}-${key}`,
  requestKey: key,
  inputMessageId: `${sessionId}-${key}-user`,
  outputMessageId: `${sessionId}-${key}-assistant`,
  content: `问题 ${key}`,
  modelRef: 'test/model',
});

function finish(store: Store, input: BeginRun, text = `回答 ${input.requestKey}`) {
  const parts = store.getMessage(input.outputMessageId)?.parts ?? [];
  // 已有工具分块的输出须按有序分块收尾，不能再用旧的整段正文覆盖。
  if (parts.length)
    store.finishRun({ runId: input.runId, revision: 2, parts, status: 'completed' });
  else store.finishRun({ runId: input.runId, revision: 1, content: text, status: 'completed' });
}

/** 在运行中记录一次成功的读图，返回执行标识；执行记录始终归属这一运行。 */
async function readImage(store: Store, input: BeginRun) {
  const executionId = randomUUID();
  const stepId = `${input.runId}-step`;
  await store.beginModelStep({ runId: input.runId, stepId, ordinal: 0 });
  const inputJson = JSON.stringify({ file_path: 'a.png' });
  await store.beginTool({
    name: 'ReadImage',
    executionId,
    runId: input.runId,
    stepId,
    callId: 'call-1',
    messageId: input.outputMessageId,
    partId: 'tool-1',
    ordinal: 0,
    revision: 1,
    parts: [
      {
        partId: 'tool-1',
        kind: 'tool',
        ordinal: 0,
        text: inputJson,
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
        tool: {
          executionId,
          stepId,
          callId: 'call-1',
          name: 'ReadImage',
          status: 'input-streaming',
          inputText: inputJson,
          startedAt: null,
          finishedAt: null,
        },
      },
    ],
  });
  await store.finishModelStep(stepId);
  await store.queueTool({ executionId, input: { file_path: 'a.png' } });
  await store.claimTool(executionId);
  await store.finishTool({
    executionId,
    status: 'succeeded',
    result: {
      type: 'image-reference',
      imageRefId: executionId,
      filePath: 'a.png',
      mediaType: 'image/png',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
    },
  });
  return executionId;
}

const contents = (store: Store, sessionId: string) =>
  store.listMessages({ sessionId, limit: 100 }).items.map((m) => `${m.sequence}:${m.role}`);

test('分支继承分叉时的压力裁剪标记与步骤检查点', async () => {
  await withStore(async (store) => {
    store.createSession({ sessionId: 'source', title: '压缩状态' });
    const first = run('source', 'r1');
    store.beginRun(first);
    const execution = await readImage(store, first);
    await store.markToolResultsPruned({
      sessionId: 'source',
      executionIds: [execution],
    });
    await store.beginContextCompactionAttempt({
      attemptId: 'checkpoint-attempt',
      sessionId: 'source',
      runId: first.runId,
      modelId: 'test/model',
    });
    await store.saveRunStepCheckpoint({
      attemptId: 'checkpoint-attempt',
      sessionId: 'source',
      runId: first.runId,
      throughPartOrdinal: 0,
      expectedThroughPartOrdinal: -1,
      summary: '旧步骤摘要',
    });
    finish(store, first);
    assert.deepEqual(await store.listToolResultPrunes('source'), [execution]);

    store.createConversationBranch({
      sessionId: 'source',
      messageId: first.outputMessageId,
      branchSessionId: 'branch',
      title: '分支',
    });
    assert.deepEqual(await store.listToolResultPrunes('branch'), [execution]);
    const assistant = store
      .listMessages({ sessionId: 'branch', limit: 100 })
      .items.find((message) => message.role === 'assistant')!;
    const checkpoint = await store.getRunStepCheckpoint({
      runId: assistant.runId,
      sessionId: 'branch',
    });
    assert.equal(checkpoint?.throughPartOrdinal, 0);
    assert.equal(checkpoint?.summary, '旧步骤摘要');
  });
});

test('分支复制截至锚点的历史，两边独立续聊，工具执行保留原始归属', async () => {
  await withStore(async (store) => {
    store.createSession({ sessionId: 'source', title: '方案讨论' });
    const first = run('source', 'r1');
    store.beginRun(first);
    const execution = await readImage(store, first);
    finish(store, first);
    const second = run('source', 'r2');
    store.beginRun(second);
    finish(store, second);
    const third = run('source', 'r3');
    store.beginRun(third);
    finish(store, third);

    const branch = store.createConversationBranch({
      sessionId: 'source',
      messageId: second.outputMessageId,
      branchSessionId: 'branch',
      title: '方案讨论（分支）',
    });
    assert.equal(branch.title, '方案讨论（分支）');
    assert.deepEqual(contents(store, 'branch'), ['1:user', '2:assistant', '3:user', '4:assistant']);
    const copied = store.listMessages({ sessionId: 'branch', limit: 100 }).items;
    assert.ok(
      copied.every((m) => !m.messageId.startsWith('source')),
      '分支持有新的消息标识',
    );
    const toolPart = store
      .getMessage(copied[1]!.messageId)!
      .parts!.find((part) => part.kind === 'tool');
    assert.equal(toolPart?.tool?.executionId, execution, '工具分块引用原执行记录');
    assert.equal(store.getToolExecution(execution)?.runId, first.runId, '执行记录不改归属');

    // 继承读取授权只覆盖分叉前的来源运行。
    assert.equal(store.canSessionReadRun({ sessionId: 'branch', runId: first.runId }), true);
    assert.equal(store.canSessionReadRun({ sessionId: 'branch', runId: third.runId }), false);
    assert.equal(store.canSessionReadRun({ sessionId: 'source', runId: first.runId }), true);
    assert.equal(store.getBranchSourceRun(copied[1]!.runId), first.runId);
    assert.deepEqual(store.getConversationBranch('branch'), {
      sourceSessionId: 'source',
      sourceMessageId: second.outputMessageId,
      sourceSequence: 4,
      sourceTitle: '方案讨论',
      createdAt: store.getConversationBranch('branch')!.createdAt,
    });

    // 两边各自续聊，序号与时间线互不影响。
    const branchNext = run('branch', 'b1');
    store.beginRun(branchNext);
    finish(store, branchNext);
    const sourceNext = run('source', 'r4');
    store.beginRun(sourceNext);
    finish(store, sourceNext);
    assert.deepEqual(contents(store, 'branch').slice(-2), ['5:user', '6:assistant']);
    assert.deepEqual(contents(store, 'source').slice(-2), ['7:user', '8:assistant']);
    assert.equal(
      store.listMessages({ sessionId: 'branch', limit: 100 }).items.length,
      6,
      '来源后续消息不进入分支',
    );

    // 二次分支带上分支当时可见的完整前史，继承授权仍指向最初运行。
    store.createConversationBranch({
      sessionId: 'branch',
      messageId: branchNext.outputMessageId,
      branchSessionId: 'grandchild',
      title: '二次分支',
    });
    assert.deepEqual(contents(store, 'grandchild'), [
      '1:user',
      '2:assistant',
      '3:user',
      '4:assistant',
      '5:user',
      '6:assistant',
    ]);
    const inherited = store.listMessages({ sessionId: 'grandchild', limit: 2 }).items;
    assert.ok(inherited.length > 0);
    assert.equal(store.canSessionReadRun({ sessionId: 'grandchild', runId: first.runId }), true);
    assert.equal(
      store.getBranchSourceRun(
        store.listMessages({ sessionId: 'grandchild', limit: 100 }).items[1]!.runId,
      ),
      first.runId,
    );

    // 来源归档后分支仍可打开。
    store.updateSessionSidebar({ sessionId: 'source', archived: true });
    assert.equal(store.getSession('branch')?.archivedAt, null);
    assert.equal(contents(store, 'branch').length, 6);
  });
});

test('分支继承来源当时的图片省略，此后的省略只记在分支自己', async () => {
  await withStore(async (store) => {
    store.createSession({ sessionId: 'source', title: '读图' });
    const first = run('source', 'r1');
    store.beginRun(first);
    const execution = await readImage(store, first);
    finish(store, first);
    const later = run('source', 'r2');
    store.beginRun(later);
    store.omitImageOccurrences({ runId: later.runId, executionIds: [execution] });
    finish(store, later);
    store.createConversationBranch({
      sessionId: 'source',
      messageId: first.outputMessageId,
      branchSessionId: 'branch',
      title: '分支',
    });
    assert.deepEqual(store.listImageOmissions('branch'), [execution], '复制来源当时的省略');

    store.createSession({ sessionId: 'fresh', title: '未省略来源' });
    const fresh = run('fresh', 'f1');
    store.beginRun(fresh);
    const freshExecution = await readImage(store, fresh);
    finish(store, fresh);
    store.createConversationBranch({
      sessionId: 'fresh',
      messageId: fresh.outputMessageId,
      branchSessionId: 'fresh-branch',
      title: '分支',
    });
    assert.deepEqual(store.listImageOmissions('fresh-branch'), []);
    const branchRun = run('fresh-branch', 'b1');
    store.beginRun(branchRun);
    store.omitImageOccurrences({ runId: branchRun.runId, executionIds: [freshExecution] });
    assert.deepEqual(store.listImageOmissions('fresh-branch'), [freshExecution]);
    assert.deepEqual(store.listImageOmissions('fresh'), [], '分支省略不影响来源');

    // 无关会话不能借分支授权省略别人的图片。
    store.createSession({ sessionId: 'other', title: '无关' });
    const other = run('other', 'o1');
    store.beginRun(other);
    assert.throws(
      () => store.omitImageOccurrences({ runId: other.runId, executionIds: [freshExecution] }),
      /图片执行不属于本会话/,
    );
  });
});

test('分支点必须是已结束运行的助手消息，重试幂等，标识冲突时拒绝', async () => {
  await withStore(async (store) => {
    store.createSession({ sessionId: 'source', title: '来源' });
    const first = run('source', 'r1');
    store.beginRun(first);
    finish(store, first);
    const running = run('source', 'r2');
    store.beginRun(running);

    assert.throws(
      () =>
        store.createConversationBranch({
          sessionId: 'source',
          messageId: first.inputMessageId,
          branchSessionId: 'b-user',
          title: '分支',
        }),
      /只能从已完成的助手消息分支/,
    );
    assert.throws(
      () =>
        store.createConversationBranch({
          sessionId: 'source',
          messageId: running.outputMessageId,
          branchSessionId: 'b-running',
          title: '分支',
        }),
      /只能从已完成的助手消息分支/,
    );
    assert.equal(store.getSession('b-user'), null, '失败不留下半成品会话');

    // 运行中的后续轮次不进入分支，也不阻止从更早的消息分支。
    const input = {
      sessionId: 'source',
      messageId: first.outputMessageId,
      branchSessionId: 'branch',
      title: '分支',
    };
    const created = store.createConversationBranch(input);
    assert.deepEqual(store.createConversationBranch(input), created, '同一请求重试返回原分支');
    assert.deepEqual(contents(store, 'branch'), ['1:user', '2:assistant']);
    assert.equal(store.getActiveRun('branch'), null, '不继承运行中的轮次');
    assert.throws(
      () => store.createConversationBranch({ ...input, messageId: running.inputMessageId }),
      /会话标识已用于不同内容/,
    );
    assert.throws(
      () => store.createConversationBranch({ ...input, branchSessionId: 'source' }),
      /会话标识已用于不同内容/,
    );
  });
});
