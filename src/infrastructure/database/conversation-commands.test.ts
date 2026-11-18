import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import type { ConversationCommandReceipt } from '../../shared/contracts/conversation-commands.ts';
import { openDatabase } from './open-database.ts';
import type { StorageError } from './errors.ts';

const code = (expected: string) => (e: unknown) => (e as StorageError).detail?.code === expected;
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-conversation-commands-'));
  const options = {
    databasePath: join(directory, 'commands.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  let database = await openDatabase(options);
  const raw = new DatabaseSync(options.databasePath);
  let n = 0;
  const begin = (
    sessionId = 'main',
    content = '普通问题',
    command?: ConversationCommandReceipt,
  ) => {
    const suffix = String(++n);
    const input: BeginRun = {
      sessionId,
      runId: `r${suffix}`,
      requestKey: command?.runRequestKey ?? `k${suffix}`,
      inputMessageId: `i${suffix}`,
      outputMessageId: `o${suffix}`,
      content,
      ...(command
        ? { conversationCommand: { requestKey: command.requestKey, attempt: command.attempt } }
        : {}),
    };
    return database.store.beginRun(input);
  };
  const finish = (
    runId: string,
    content = '普通模型回复',
    status: 'completed' | 'failed' | 'cancelled' = 'completed',
  ) => database.store.finishRun({ runId, revision: 1, content, status });
  database.store.createSession({ sessionId: 'main', title: '主会话' });
  return {
    get store() {
      return database.store;
    },
    raw,
    begin,
    finish,
    accept(command: 'compact' | 'branch' | 'side-chat', content = '', requestKey = `c${++n}`) {
      return database.store.acceptConversationCommand({
        requestKey,
        sourceSessionId: 'main',
        command,
        content,
      });
    },
    prepare(c: ConversationCommandReceipt) {
      return database.store.prepareConversationCommandTarget({
        requestKey: c.requestKey,
        attempt: c.attempt,
      });
    },
    async restart() {
      database.close();
      database = await openDatabase(options);
    },
    async close() {
      raw.close();
      database.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('命令受理冻结最新已完成回复，重发只返回原分支并核对参数', async () => {
  const f = await fixture();
  try {
    assert.throws(() => f.accept('branch'), code('conversation-command-anchor-missing'));
    const first = f.begin();
    f.finish(first.runId);
    const running = f.begin();
    const c = f.accept('branch', '继续', 'branch-request');
    assert.equal(c.anchorMessageId, first.outputMessageId);
    f.finish(running.runId, '新回复');
    assert.equal(
      f.accept('branch', '继续', 'branch-request').anchorMessageId,
      first.outputMessageId,
    );
    assert.throws(() => f.accept('branch', '不同', 'branch-request'), code('request-key-conflict'));
    const prepared = f.prepare(c);
    assert.equal(f.store.listMessages({ sessionId: prepared.targetSessionId }).items.length, 2);
    assert.equal(f.prepare(c).targetSessionId, prepared.targetSessionId);
    const run = f.begin(prepared.targetSessionId, prepared.content, prepared);
    assert.equal(f.store.getConversationCommand(c.requestKey)?.targetRunId, run.runId);
    assert.equal(f.store.getConversationCommand(c.requestKey)?.bodyDispatched, true);
    f.finish(run.runId, '模型错误', 'failed');
    assert.equal(f.store.retryConversationCommand(c.requestKey).targetRunId, run.runId);
    assert.equal(f.raw.prepare('SELECT count(*) n FROM conversation_branches').get()!.n, 1);
  } finally {
    await f.close();
  }
});

test('侧聊准入原子保存焦点，取消与错误参数不能留下运行', async () => {
  const f = await fixture();
  try {
    const first = f.begin();
    f.finish(first.runId);
    const c = f.prepare(f.accept('side-chat', '解释这条回复'));
    assert.throws(
      () => f.begin(c.targetSessionId, '被更改的正文', c),
      code('conversation-command-admission-conflict'),
    );
    assert.equal(f.store.getActiveRun(c.targetSessionId), null);
    assert.equal(f.store.listSideChatTurns(c.targetSessionId).length, 0);
    const run = f.begin(c.targetSessionId, c.content, c);
    const turn = f.store.listSideChatTurns(c.targetSessionId)[0]!;
    assert.equal(turn.runId, run.runId);
    assert.equal(turn.focusMessageId, first.outputMessageId);
    assert.equal(turn.throughSequence, 2);
    assert.throws(() => f.accept('side-chat', '新问题'), code('session-busy'));
    const open = f.prepare(f.accept('side-chat'));
    assert.equal(open.targetSessionId, c.targetSessionId);
    assert.equal(open.stage, 'completed');
    const branch = f.prepare(f.accept('branch', '未来正文'));
    const stopped = f.store.cancelConversationCommand({ requestKey: branch.requestKey });
    assert.notEqual(stopped.cancelRequestedAt, null);
    assert.throws(
      () => f.begin(branch.targetSessionId, branch.content, branch),
      code('conversation-command-cancelled'),
    );
    assert.equal(f.store.getActiveRun(branch.targetSessionId), null);
    assert.ok(f.store.getSession(branch.targetSessionId));
    assert.equal(stopped.targetCreated, true, '已创建后取消仍可打开原目标');
    const notCreated = f.accept('branch', '尚未创建目标');
    assert.equal(notCreated.targetCreated, false);
    const cancelledBeforeTarget = f.store.cancelConversationCommand({
      requestKey: notCreated.requestKey,
    });
    assert.equal(cancelledBeforeTarget.targetCreated, false, '预分配身份不能当作已创建的会话');
    assert.equal(f.store.getSession(notCreated.targetSessionId), null);
  } finally {
    await f.close();
  }
});

test('未派发压缩正文与本地结果不污染历史、归档、标题、记忆或复制分支', async () => {
  const f = await fixture();
  try {
    f.store.updateMemorySettings({
      requestKey: 'enable',
      expectedRevision: f.store.getMemorySettings().revision,
      enabled: true,
      profileEnabled: true,
      workspaceEnabled: true,
      characterEnabled: true,
      pluginsEnabled: false,
      modelSelection: { profileId: 'test', offeringId: 'test' },
      fingerprint: 'a'.repeat(64),
    });
    const first = f.begin();
    f.finish(first.runId, '合法回复');
    const c = f.prepare(f.accept('compact', '绝不能提前投递正文'));
    const pending = f.begin('main', c.content, c);
    assert.equal(f.store.getMessage(pending.inputMessageId)?.command?.modelVisible, false);
    assert.equal(f.store.getSession('main')?.preview, '合法回复');
    assert.equal(f.store.listMessages({ sessionId: 'main', modelHistory: true }).items.length, 2);
    assert.equal(
      f.raw.prepare('SELECT count(*) n FROM memory_run_scopes WHERE run_id=?').get(pending.runId)!
        .n,
      1,
    );
    f.finish(pending.runId, '压缩失败本地提示', 'failed');
    assert.equal(f.store.getSession('main')?.preview, '合法回复');
    const next = f.begin('main', '真实后续问题');
    f.finish(next.runId, '真实后续回复');
    const pure = f.prepare(f.accept('compact'));
    const pureRun = f.begin('main', '', pure);
    f.store.setConversationCommandCompaction({
      requestKey: pure.requestKey,
      attempt: 1,
      throughSequence: 0,
      completed: true,
    });
    f.finish(pureRun.runId, '无需压缩');
    assert.equal(f.store.getConversationCommand(pure.requestKey)?.result, '无需压缩');
    assert.equal(
      f.raw.prepare('SELECT count(*) n FROM memory_sources WHERE run_id=?').get(pureRun.runId)!.n,
      0,
    );
    const branch = f.prepare(f.accept('branch'));
    assert.equal(branch.anchorMessageId, next.outputMessageId);
    const copied = f.store.listMessages({ sessionId: branch.targetSessionId });
    assert.equal(copied.items.length, 6);
    assert.equal(copied.items.filter((m) => m.command?.modelVisible === false).length, 2);
    assert.equal(
      f.store.listMessages({ sessionId: branch.targetSessionId, modelHistory: true }).items.length,
      4,
    );
    assert.equal(
      f.store.readSideChatSource({
        parentSessionId: 'main',
        afterSequence: 0,
        throughSequence: 8,
        limit: 100,
      }).length,
      4,
    );
    const archiveRun = f.begin();
    assert.equal(
      f.store.measureContextArchiveHistory({ runId: archiveRun.runId, afterSequence: 0 })
        .messageCount,
      4,
    );
    let job = f.store.prepareContextArchive({
      runId: archiveRun.runId,
      throughSequence: 6,
      expectedThroughSequence: 0,
      ruleVersion: 'commands-test-v1',
    });
    while (job.status === 'freezing')
      job = f.store.freezeContextArchive({
        runId: archiveRun.runId,
        jobId: job.jobId,
        generation: job.generation,
      });
    const chunks = f.store.listContextArchiveChunks({
      runId: archiveRun.runId,
      jobId: job.jobId,
      generation: job.generation,
      limit: 32,
    });
    const text = chunks.items.map((c) => c.text).join('');
    assert.match(text, /真实后续问题/);
    assert.doesNotMatch(text, /绝不能提前投递正文|压缩失败本地提示|无需压缩/);
    const lease = { runId: archiveRun.runId, jobId: job.jobId, generation: job.generation };
    f.store.beginContextArchiveAttempt({
      ...lease,
      attemptId: 'leaf-attempt',
      modelId: 'test',
      pageId: 'leaf',
      title: '归档材料',
      level: 0,
      inputs: chunks.items.map((c) => ({
        kind: 'chunk' as const,
        id: c.chunkId,
        hash: c.hash,
        start: 0,
        end: c.text.length,
      })),
    });
    const leaf = f.store.saveContextArchivePage({
      ...lease,
      attemptId: 'leaf-attempt',
      content: '只有正常问答的摘要',
    });
    f.store.beginContextArchiveAttempt({
      ...lease,
      attemptId: 'root-attempt',
      modelId: 'test',
      pageId: 'root',
      title: '归档入口',
      level: 1,
      inputs: [
        { kind: 'page', id: leaf.pageId, hash: leaf.hash, start: 0, end: leaf.content.length },
      ],
    });
    const root = f.store.saveContextArchivePage({
      ...lease,
      attemptId: 'root-attempt',
      content: '合法的新摘要',
    });
    f.store.publishContextArchive({ ...lease, rootPageId: root.pageId });
    assert.equal(f.store.getContextCompaction('main')?.throughSequence, 6);
    assert.equal(f.store.getContextCompaction('main')?.summary, '合法的新摘要');
    // Legacy summaries with no projection provenance cannot claim to have filtered
    // command rows; current summaries remain valid despite those sequence gaps.
    f.raw
      .prepare('UPDATE context_compactions SET model_history_version=0 WHERE session_id=?')
      .run('main');
    assert.equal(f.store.getContextCompaction('main'), null);
    f.raw
      .prepare('UPDATE context_compactions SET model_history_version=1 WHERE session_id=?')
      .run('main');
    f.finish(archiveRun.runId);
    const subsequent = f.begin();
    assert.equal(
      f.store.measureContextArchiveHistory({
        runId: subsequent.runId,
        afterSequence: f.store.getContextCompaction('main')!.throughSequence,
      }).messageCount,
      2,
    );
    const further = f.store.prepareContextArchive({
      runId: subsequent.runId,
      throughSequence: 10,
      expectedThroughSequence: 6,
      ruleVersion: 'commands-test-v1',
    });
    assert.equal(further.previousRootPageId, root.pageId);
  } finally {
    await f.close();
  }
});

test('压缩期间的人工记忆截止不会被延后正文派发绕过', async () => {
  const f = await fixture();
  try {
    f.store.updateMemorySettings({
      requestKey: 'enable',
      expectedRevision: f.store.getMemorySettings().revision,
      enabled: true,
      profileEnabled: true,
      workspaceEnabled: true,
      characterEnabled: true,
      pluginsEnabled: false,
      modelSelection: { profileId: 'test', offeringId: 'test' },
      fingerprint: 'a'.repeat(64),
    });
    const c = f.prepare(f.accept('compact', '我的新偏好'));
    const run = f.begin('main', c.content, c);
    const bucket = f.store.getMemoryOverview().buckets[0]!;
    const mutation = f.store.mutateMemory({
      op: 'add',
      requestKey: 'manual-cutoff',
      bucketId: bucket.bucketId,
      expectedVersion: bucket.version,
      text: '人工保留内容',
    });
    assert.equal(mutation.epoch, bucket.epoch + 1);
    f.store.setConversationCommandCompaction({
      requestKey: c.requestKey,
      attempt: 1,
      throughSequence: 0,
      completed: true,
    });
    f.store.dispatchConversationCommandBody({
      requestKey: c.requestKey,
      attempt: 1,
      runId: run.runId,
    });
    f.finish(run.runId);
    const source = f.raw
      .prepare('SELECT state,reason,learning_epoch FROM memory_sources WHERE run_id=?')
      .get(run.runId)!;
    assert.equal(source.state, 'skipped');
    assert.equal(source.reason, 'manual_cutoff');
    assert.equal(source.learning_epoch, bucket.epoch);
  } finally {
    await f.close();
  }
});

test('本地命令不占用首次正文标题，实际派发后才更新标题', async () => {
  const f = await fixture();
  try {
    f.store.updateSessionSidebar({ sessionId: 'main', title: '新会话' });
    const pure = f.prepare(f.accept('compact'));
    const local = f.begin('main', '', pure);
    f.store.setConversationCommandCompaction({
      requestKey: pure.requestKey,
      attempt: 1,
      throughSequence: 0,
      completed: true,
    });
    f.finish(local.runId, '无需压缩');
    assert.equal(f.store.getSession('main')?.title, '新会话');
    const body = f.prepare(f.accept('compact', '正式问题标题'));
    const run = f.begin('main', body.content, body);
    assert.equal(f.store.getSession('main')?.title, '新会话');
    f.store.setConversationCommandCompaction({
      requestKey: body.requestKey,
      attempt: 1,
      throughSequence: 0,
      completed: true,
    });
    f.store.dispatchConversationCommandBody({
      requestKey: body.requestKey,
      attempt: 1,
      runId: run.runId,
    });
    assert.equal(f.store.getSession('main')?.title, '正式问题标题');
    assert.equal(f.store.getSession('main')?.preview, '正式问题标题');
  } finally {
    await f.close();
  }
});

test('持久取消在运行句柄建立前生效，重启只恢复记录且重试不漂移目标', async () => {
  const f = await fixture();
  try {
    const first = f.begin();
    f.finish(first.runId);
    const c = f.prepare(f.accept('compact', '压缩后才能发送'));
    const run = f.begin('main', c.content, c);
    f.store.setConversationCommandCompaction({
      requestKey: c.requestKey,
      attempt: 1,
      throughSequence: 0,
      completed: true,
    });
    f.store.cancelConversationCommand({ requestKey: c.requestKey });
    assert.throws(
      () =>
        f.store.dispatchConversationCommandBody({
          requestKey: c.requestKey,
          attempt: 1,
          runId: run.runId,
        }),
      code('conversation-command-cancelled'),
    );
    await f.restart();
    const interrupted = f.store.getConversationCommand(c.requestKey)!;
    assert.equal(interrupted.bodyDispatched, false);
    assert.notEqual(interrupted.cancelRequestedAt, null);
    assert.equal(f.store.getActiveRun('main'), null);
    const retry = f.prepare(f.store.retryConversationCommand(c.requestKey));
    assert.equal(retry.attempt, 2);
    assert.equal(retry.compactionThroughSequence, 0);
    assert.equal(retry.compactionCompleted, true);
    const second = f.begin('main', retry.content, retry);
    assert.throws(
      () =>
        f.store.dispatchConversationCommandBody({
          requestKey: c.requestKey,
          attempt: 1,
          runId: second.runId,
        }),
      code('conversation-command-attempt-conflict'),
    );
    f.store.dispatchConversationCommandBody({
      requestKey: c.requestKey,
      attempt: 2,
      runId: second.runId,
    });
    assert.equal(f.store.getMessage(second.inputMessageId)?.command?.modelVisible, true);
    assert.equal(f.store.getMessage(run.inputMessageId)?.command?.modelVisible, false);
    await f.restart();
    const done = f.store.retryConversationCommand(c.requestKey);
    assert.equal(done.attempt, 2);
    assert.equal(done.targetRunId, second.runId);
    assert.equal(done.bodyDispatched, true);
  } finally {
    await f.close();
  }
});
