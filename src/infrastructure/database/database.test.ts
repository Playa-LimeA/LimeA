import { serializePluginPrompt } from '../../shared/plugin-prompt.ts';
import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../filesystem/workspace-paths.ts';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import { openDatabase } from './open-database.ts';
import { restoreDatabase } from './restore-database.ts';
import { createDatabaseClient } from './client.ts';
import { createFileChangeRewindService } from '../../application/files/file-change-rewind.ts';
import type { FileChangeStore } from '../../application/ports/file-change-store.ts';
import { createFileMutationStore } from '../filesystem/file-mutation-store.ts';
import { StorageError } from './errors.ts';
import type { DatabaseProgress, StorageFailure } from '../../shared/contracts/database.ts';
import type { DatabaseEvent, StoreMethod } from './protocol.ts';
import type { BeginRun, FinishRun } from '../../harness/ports/run-store.ts';
import type { ChatMessagePart, ChatMessagePartState } from '../../shared/contracts/chat.ts';
import { browserAssistanceQuestion } from '../../shared/contracts/browser-assistance.ts';
import type { AskInput } from '../../shared/contracts/tools/ask.ts';
import type { ToolInput } from '../../shared/contracts/tools/tool.ts';
import { emptyModelResponse } from '../../shared/contracts/model-attempts.ts';
import type { FileChangeCard, FileChangePreview } from '../../shared/contracts/file-changes.ts';
import {
  FILE_CHANGE_DIFF_MAX_BYTES,
  FILE_CHANGE_DIFF_MAX_LINES,
} from '../../shared/contracts/file-change-diff.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const resources = join(project, 'src/infrastructure/database/migrations');
const baselineCount: number = JSON.parse(
  await readFile(join(resources, 'manifest.json'), 'utf8'),
).length;
const highestMigrationId = Math.max(
  ...(JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8')) as { id: string }[]).map(
    (m) => Number(m.id.slice(0, 4)),
  ),
);
const nextMigration = (suffix: string, offset = 1): string =>
  String(highestMigrationId + offset).padStart(4, '0') + '_' + suffix;
const workerPath = join(project, 'src/infrastructure/database/worker.ts');
// 返回类型带上宽松索引签名：无效快照用例需要携带契约之外的追加字段，
// 而接口类型本身没有隐式索引签名，无法赋给 ChatMessagePart & Record<string, unknown>。
const part = (
  partId: string,
  kind: ChatMessagePart['kind'],
  ordinal: number,
  text: string,
  state: ChatMessagePartState = 'streaming',
): ChatMessagePart & Record<string, unknown> => ({
  partId,
  kind,
  ordinal,
  text,
  state,
  startedAt: 10 + ordinal,
  endedAt: state === 'streaming' ? null : 100 + ordinal,
});
const runInput = (index = 1): BeginRun => ({
  sessionId: 'session',
  runId: `run-${index}`,
  requestKey: `request-${index}`,
  inputMessageId: `user-${index}`,
  outputMessageId: `assistant-${index}`,
  content: `用户输入 ${index}`,
  modelRef: 'test/model',
});

async function temporary(
  action: (directory: string, databasePath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-database-'));
  try {
    await action(directory, join(directory, 'limea.sqlite'));
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-database-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** 直接打开的 store 是同步实现；显式转成异步端口，端口签名变化时这里会编译报错。 */
function asFileChangeStore(
  store: Awaited<ReturnType<typeof openDatabase>>['store'],
): FileChangeStore {
  return {
    beginFileChange: async (input) => store.beginFileChange(input),
    abandonFileChange: async (input) => store.abandonFileChange(input),
    settleFileChange: async (input) => store.settleFileChange(input),
    getFileChange: async (input) => store.getFileChange(input),
    listFileChangeIntents: async (input) => store.listFileChangeIntents(input),
    listFileChangeRunIntents: async (input) => store.listFileChangeRunIntents(input),
    queryFileChangeCard: async (input) => store.queryFileChangeCard(input),
    queryLatestFileChangeCard: async (input) => store.queryLatestFileChangeCard(input),
    queryFileChangeDiff: async (input) => store.queryFileChangeDiff(input),
    loadFileChangeRewindContext: async (input) => store.loadFileChangeRewindContext(input),
    beginFileChangeRewind: async (input) => store.beginFileChangeRewind(input),
    recordFileChangeRewindJournal: async (input) => store.recordFileChangeRewindJournal(input),
    settleFileChangeRewindItem: async (input) => store.settleFileChangeRewindItem(input),
    settleFileChangeRewind: async (input) => store.settleFileChangeRewind(input),
    getFileChangeRewind: async (input) => store.getFileChangeRewind(input),
    readFileChangeBlob: async (input) => store.readFileChangeBlob(input),
    maintainFileChanges: async () => store.maintainFileChanges(),
  };
}

// 打开数据库失败一定是 StorageError，校验失败码时先确认这一事实。
function failureOf(error: unknown): StorageFailure {
  assert.ok(error instanceof StorageError);
  return error.detail;
}

// node:sqlite 的 get() 可能返回 undefined；断言需要确定的行，缺失即测试失败。
interface SqliteProbe {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: SQLInputValue[]): Record<string, SQLOutputValue>;
    run(...params: SQLInputValue[]): unknown;
    all(...params: SQLInputValue[]): unknown[];
  };
}

function inspect<Result>(path: string, action: (db: SqliteProbe) => Result): Result {
  const connection = new DatabaseSync(path);
  const db: SqliteProbe = {
    exec: (sql) => connection.exec(sql),
    prepare: (sql) => {
      const statement = connection.prepare(sql);
      return {
        get: (...params) => {
          const row = statement.get(...params);
          assert.ok(row);
          return row;
        },
        run: (...params) => statement.run(...params),
        all: (...params) => statement.all(...params),
      };
    },
  };
  try {
    return action(db);
  } finally {
    connection.close();
  }
}

async function migrationFixture(
  directory: string,
  extras: [string, string][] = [],
): Promise<string> {
  const destination = join(directory, 'migrations');
  await cp(resources, destination, { recursive: true });
  const manifest = JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8'));
  for (const [id, sql] of extras) {
    await writeFile(join(destination, `${id}.sql`), sql);
    manifest.push({
      id,
      file: `${id}.sql`,
      sha256: createHash('sha256').update(sql).digest('hex'),
    });
  }
  await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest));
  return destination;
}

test('0088 升级后的附件队首照常显示与派发，不能引导，纯文字领取被拒，删除时清理附件', async () => {
  await temporary(async (directory, databasePath) => {
    const oldResources = await migrationFixture(directory);
    const manifestFile = join(oldResources, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as { id: string }[];
    await writeFile(manifestFile, JSON.stringify(manifest.filter((row) => row.id < '0089')));
    const sessionId = 'session';
    const first = {
      action: 'enqueue',
      sessionId,
      requestKey: 'with-file',
      content: '读一下附件',
    } as const;
    let db = await openDatabase({ databasePath, migrationsDirectory: oldResources });
    try {
      db.store.createSession({ sessionId, title: '队列' });
      const inputId = db.store.sessionInputAction(first).inputId!;
      assert.equal(db.store.nextSessionInput({ sessionId })?.inputId, inputId);
      assert.equal(db.store.sessionInputAction(first).outcome, 'ok');
      db.close();
      db = await openDatabase({ databasePath, migrationsDirectory: resources });
      inspect(databasePath, (raw) => {
        raw
          .prepare('UPDATE session_inputs SET attachment_ids=? WHERE input_id=?')
          .run('["file"]', inputId);
        raw
          .prepare(
            `INSERT INTO message_attachments(attachment_id,state,input_id,session_id,ordinal,kind,name,media_type,bytes,text_content,created_at)
          VALUES('file','queued',?,?,0,'text','note.txt','text/plain',4,'keep',0)`,
          )
          .run(inputId, sessionId);
      });
      const { store } = db;
      const { queue } = store.sessionInputAction({ action: 'resume', sessionId });
      const item = queue.items[0]!;
      // 附件版本已接入：队列快照带出附件，带附件的消息不能引导。
      assert.deepEqual(
        item.attachments?.map((attachment) => attachment.name),
        ['note.txt'],
      );
      assert.equal(item.steerable, false);
      const target = { sessionId, inputId, version: item.version };
      assert.equal(
        store.sessionInputAction({ action: 'steer', ...target, runId: 'run' }).outcome,
        'not-steerable',
      );
      const second = store.sessionInputAction({
        ...first,
        requestKey: 'plain',
        content: '下一条',
      }).inputId;
      // 队首照常可派发，候选带出有序附件；不带附件列表的纯文字领取被拒。
      assert.deepEqual(store.nextSessionInput({ sessionId })?.attachmentIds, ['file']);
      assert.throws(
        () =>
          store.beginRun({
            ...runInput(),
            content: first.content,
            requestKey: 'session-input:' + inputId,
            queuedInput: { inputId, version: item.version, generation: queue.generation },
          }),
        /排队消息/,
      );
      assert.equal(store.getRun('run-1'), null);
      assert.equal(
        inspect(
          databasePath,
          (raw) =>
            raw
              .prepare("SELECT text_content FROM message_attachments WHERE attachment_id='file'")
              .get()['text_content'],
        ),
        'keep',
      );
      assert.throws(() => store.sessionInputAction(first), /重复请求/);
      assert.equal(store.sessionInputAction({ action: 'delete', ...target }).outcome, 'ok');
      assert.equal(
        inspect(
          databasePath,
          (raw) => raw.prepare('SELECT count(*) AS n FROM message_attachments').get()['n'],
        ),
        0,
      );
      assert.equal(store.nextSessionInput({ sessionId })?.inputId, second);
      assert.throws(() => store.sessionInputAction(first), /重复请求/);
      // 附件版允许用户先移除排队附件再派发；最初的 ID 只参与幂等核对。
      inspect(databasePath, (raw) =>
        raw
          .prepare('UPDATE session_inputs SET attachment_ids=? WHERE input_id=?')
          .run('["removed"]', second!),
      );
      assert.equal(store.nextSessionInput({ sessionId })?.inputId, second);
      assert.throws(
        () => store.sessionInputAction({ ...first, requestKey: 'plain', content: '下一条' }),
        /重复请求/,
      );
    } finally {
      db.close();
    }
  });
});

test('首建、输入去重、输出版本、终态和序号在整个数据库重启后保留', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '真实会话' });
      const run = store.beginRun(runInput());
      assert.deepEqual(
        store.beginRun({
          ...runInput(),
          runId: 'retried',
          inputMessageId: 'new-input',
          outputMessageId: 'new-output',
        }),
        run,
      );
      assert.throws(
        () => store.beginRun({ ...runInput(), content: '重复键的另一段输入' }),
        /重复请求/,
      );
      assert.throws(() => store.beginRun(runInput(2)), /已有运行/);
      store.saveOutput({ runId: run.runId, revision: 1, content: '部分回答' });
      assert.throws(
        () => store.saveOutput({ runId: run.runId, revision: 1, content: '冲突回答' }),
        /版本/,
      );
      const finish: FinishRun = {
        runId: run.runId,
        revision: 2,
        content: '完整回答',
        status: 'completed',
      };
      const completed = store.finishRun(finish);
      assert.deepEqual(store.finishRun(finish), completed);
      assert.throws(() => store.finishRun({ ...finish, status: 'cancelled' }), /终态/);
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      const reopened = database.store.getMessage('assistant-1');
      assert.ok(reopened);
      assert.equal(reopened.content, '完整回答');
      const reopenedRun = database.store.getRun('run-1');
      assert.ok(reopenedRun);
      assert.equal(reopenedRun.status, 'completed');
      const page = database.store.listMessages({ sessionId: 'session' });
      assert.deepEqual(
        page.items.map((item) => item.sequence),
        [1, 2],
      );
      assert.ok(page.items.every((item) => !('content' in item)));
      inspect(databasePath, (db) =>
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
          baselineCount,
        ),
      );
    } finally {
      database.close();
    }
  });
});

test('模型重试上限迁移保留历史请求、用量和关联状态', async () =>
  temporary(async (directory, databasePath) => {
    const migrationsDirectory = await migrationFixture(directory);
    const manifestPath = join(migrationsDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { id: string }[];
    // 模拟停在 0031 的旧库：滤掉 0032 及其后所有迁移（清单尾部会继续追加）。
    await writeFile(
      manifestPath,
      JSON.stringify(manifest.filter((item) => item.id < '0032_model_retry_limit')),
    );
    let database = await openDatabase({ databasePath, migrationsDirectory });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '迁移' });
      store.beginRun(runInput());
      const attempt = {
        attemptId: 'old-attempt',
        runId: 'run-1',
        sessionId: 'session',
        stepId: 'old-step',
        stepOrdinal: 0,
        attempt: 1,
        providerId: 'test',
        providerName: 'test',
        modelId: 'test',
        modelName: 'test',
        protocol: 'responses',
        status: 'requesting' as const,
        startedAt: 10,
        finishedAt: null,
        outputCommitted: false,
        failure: null,
        response: emptyModelResponse(),
        usage: null,
      };
      store.saveModelAttempt(attempt);
      store.saveModelAttempt({
        ...attempt,
        status: 'succeeded',
        finishedAt: 20,
        usage: {
          inputTokens: 11,
          outputTokens: 7,
          totalTokens: 18,
          reasoningTokens: 3,
          cacheReadTokens: 2,
          cacheWriteTokens: null,
        },
      });
      store.saveModelRetryState({
        runId: 'run-1',
        stepId: 'old-step',
        attemptId: 'old-attempt',
        attempt: 1,
        maxAttempts: 3,
        state: 'completed',
        category: null,
        statusCode: null,
        stopReason: null,
        nextAttemptAt: null,
      });
    } finally {
      database.close();
    }
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const attempts = database.store.listModelAttempts({ sessionId: 'session', runId: 'run-1' });
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0]!.usage?.reasoningTokens, 3);
      assert.equal(database.store.getModelRetryState('run-1')?.maxAttempts, 3);
      inspect(databasePath, (db) => {
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(
          db
            .prepare("SELECT reasoning_tokens FROM model_attempts WHERE attempt_id='old-attempt'")
            .get().reasoning_tokens,
          3,
        );
      });
    } finally {
      database.close();
    }
  }));

test('长运行的步骤和请求超过旧上限后仍完整保存，重启查询不截断', async () =>
  temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '长运行' });
      store.beginRun(runInput());
      for (let ordinal = 0; ordinal < 151; ordinal++) {
        const stepId = `step-${ordinal}`;
        await store.beginModelStep({ runId: 'run-1', stepId, ordinal });
        const attempt = {
          attemptId: `attempt-${ordinal}`,
          runId: 'run-1',
          sessionId: 'session',
          stepId,
          stepOrdinal: ordinal,
          attempt: 1,
          providerId: 'test',
          providerName: 'test',
          modelId: 'test',
          modelName: 'test',
          protocol: 'responses',
          status: 'requesting' as const,
          startedAt: ordinal * 10,
          finishedAt: null,
          outputCommitted: false,
          failure: null,
          response: emptyModelResponse(),
          usage: null,
        };
        store.saveModelAttempt(attempt);
        store.saveModelAttempt({ ...attempt, status: 'succeeded', finishedAt: ordinal * 10 + 1 });
        await store.finishModelStep(stepId);
      }
      store.saveModelRetryState({
        runId: 'run-1',
        stepId: 'step-150',
        attemptId: 'attempt-150',
        attempt: 1,
        maxAttempts: 3,
        state: 'completed',
        category: null,
        statusCode: null,
        stopReason: null,
        nextAttemptAt: null,
      });
      store.finishRun({ runId: 'run-1', revision: 1, content: '完成', status: 'completed' });
    } finally {
      database.close();
    }
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const attempts = database.store.listModelAttempts({ sessionId: 'session', runId: 'run-1' });
      assert.equal(attempts.length, 151);
      assert.equal(attempts[150]!.stepOrdinal, 150);
      assert.equal(attempts[150]!.status, 'succeeded');
      assert.equal(database.store.getModelRetryState('run-1')?.stepId, 'step-150');
      inspect(databasePath, (db) => {
        assert.equal(db.prepare('SELECT count(*) AS n FROM model_steps').get().n, 151);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        assert.throws(
          () => db.exec('UPDATE model_steps SET ordinal=-1 WHERE ordinal=150'),
          /CHECK/,
        );
        assert.throws(
          () => db.exec('UPDATE model_attempts SET step_ordinal=-1 WHERE step_ordinal=150'),
          /CHECK/,
        );
        assert.throws(
          () => db.exec('UPDATE model_attempts SET attempt=7 WHERE step_ordinal=150'),
          /CHECK/,
        );
      });
    } finally {
      database.close();
    }
  }));

test('Work 待处理摘要覆盖后台询问、浏览器协助及可操作审批，更新不受通知故障影响', async () =>
  temporary(async (_directory, databasePath) => {
    let invalidations = 0;
    const client = createDatabaseClient({
      databasePath,
      migrationsDirectory: resources,
      workerPath,
      onWorkSessionAttentionChanged() {
        invalidations++;
        throw Error('侧栏事件暂不可用');
      },
    });
    const { store } = client;
    const prepare = async (
      index: number,
      sessionId: string,
      name: 'Ask' | 'Read' | 'BrowserControl',
      input: ToolInput,
      conversationMode: 'work' | 'chat' = 'work',
    ) => {
      const { runId, outputMessageId } = runInput(index);
      const executionId = `execution-${index}`;
      const stepId = `step-${index}`;
      await store.createSession({ sessionId, title: sessionId, conversationMode });
      await store.beginRun({ ...runInput(index), sessionId, conversationMode });
      await store.beginModelStep({ runId, stepId, ordinal: 0 });
      await store.beginTool({
        name,
        executionId,
        runId,
        stepId,
        callId: executionId,
        messageId: outputMessageId,
        partId: executionId,
        ordinal: 0,
        revision: 1,
        parts: [
          {
            ...part(executionId, 'tool', 0, ''),
            tool: {
              executionId,
              stepId,
              callId: executionId,
              name,
              status: 'input-streaming',
              inputText: '',
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });
      await store.finishModelStep(stepId);
      await store.queueTool({ executionId, input });
      if (name !== 'Read') await store.claimTool(executionId);
      return { sessionId, runId, outputMessageId, executionId };
    };
    const questions: AskInput = {
      questions: [
        {
          id: 'confirm',
          question: '确认选项',
          type: 'single',
          options: [{ label: '继续' }, { label: '返回' }],
        },
      ],
    };
    const assist = { action: 'assist' as const, pageId: 'page', reason: '需要操作网页' };
    const read = { file_path: 'notes.txt' };
    try {
      await client.ready;
      const approval = await prepare(1, 'approval', 'Read', read);
      const ask = await prepare(2, 'ask', 'Ask', questions);
      const browser = await prepare(3, 'browser', 'BrowserControl', assist);
      const chat = await prepare(4, 'chat', 'Ask', questions, 'chat');
      const delegated = await prepare(5, 'delegated', 'Ask', questions);
      const askQuestion = (executionId: string) =>
        store.createQuestion({ questionId: executionId, executionId, questions, timeoutMs: null });
      const createApproval = (
        approvalId: string,
        path: string,
        automatic = false,
        kind: 'file' | 'connection-write' | 'mcp-tool' = 'file',
      ) =>
        store.createApproval({
          approvalId,
          executionId: approval.executionId,
          path,
          inputJson: JSON.stringify(read),
          automatic,
          kind,
        });
      const expectAttention = (sessionId: string, runId: string, kind: string) => ({
        sessionId,
        runId,
        kind,
      });
      const approvalAttention = expectAttention(approval.sessionId, approval.runId, 'approval');
      const askAttention = expectAttention(ask.sessionId, ask.runId, 'question');
      const browserAttention = expectAttention(
        browser.sessionId,
        browser.runId,
        'browser-assistance',
      );

      assert.deepEqual(await store.listWorkSessionAttention(), []);
      assert.equal((await createApproval('auto', 'notes.txt', true)).status, 'approved');
      assert.equal(invalidations, 0);
      await createApproval('connection-write', 'POST /resource', false, 'connection-write');
      await askQuestion(ask.executionId);
      await store.createQuestion({
        questionId: browser.executionId,
        executionId: browser.executionId,
        toolName: 'BrowserControl',
        questions: browserAssistanceQuestion(assist),
        timeoutMs: null,
      });
      assert.equal(invalidations, 3);
      await askQuestion(chat.executionId);
      inspect(databasePath, (db) => {
        db.prepare('INSERT INTO team_work_selections(source_run_id,workspace_id) VALUES(?,?)').run(
          chat.runId,
          'project',
        );
        db.prepare(
          `INSERT INTO team_work_tasks(task_id,source_run_id,source_session_id,source_execution_id,
          character_id,workspace_id,permission_mode,title,instructions,request_key,work_session_id,
          work_run_id,created_at,updated_at) VALUES('task',?,?,?,'role','project','request','标题','任务说明',?,?,?,1,1)`,
        ).run(
          chat.runId,
          chat.sessionId,
          'dispatch',
          'delegated-request',
          delegated.sessionId,
          delegated.runId,
        );
      });
      assert.ok((await askQuestion(delegated.executionId)).delegatedTo);
      assert.deepEqual(await store.listWorkSessionAttention(), [
        approvalAttention,
        askAttention,
        browserAttention,
      ]);

      const denied = await store.decideApproval({
        approvalId: 'connection-write',
        approved: false,
      });
      assert.equal(denied.status, 'denied');
      assert.equal(
        await store.getActiveRun(approval.sessionId).then((run) => run?.runId),
        approval.runId,
      );
      assert.deepEqual(await store.listWorkSessionAttention(), [askAttention, browserAttention]);
      await store.answerQuestion({
        questionId: ask.executionId,
        answers: [{ id: 'confirm', selected: ['继续'] }],
      });
      await store.finishRun({
        runId: browser.runId,
        revision: 2,
        status: 'cancelled',
        parts: (await store.getMessage(browser.outputMessageId))!.parts.map((item) => ({
          ...item,
          state: 'cancelled',
          endedAt: Date.now(),
        })),
      });
      assert.deepEqual(await store.listWorkSessionAttention(), []);

      const server = {
        serverId: 'ed436de5-1515-46ef-a6f8-f1657037fcdb',
        name: '服务',
        url: 'https://example.com/mcp',
        revision: 1,
        credentialVersion: 0,
        catalogRevision: 0,
        generation: null,
        encryptedHeaders: null,
        removed: false,
        timeoutMs: 5000,
        tools: [],
      };
      await store.saveMcpServer({ server, expectedRevision: 0 });
      await createApproval('mcp', JSON.stringify({ serverId: server.serverId }), false, 'mcp-tool');
      assert.deepEqual(await store.listWorkSessionAttention(), [approvalAttention]);
      const beforeRevocation = invalidations;
      await store.saveMcpServer({
        server: { ...server, revision: 2, removed: true },
        expectedRevision: 1,
      });
      assert.equal(invalidations, beforeRevocation + 1);
      assert.deepEqual(await store.listWorkSessionAttention(), []);

      await createApproval('interrupted-tool', 'other.txt');
      assert.deepEqual(await store.listWorkSessionAttention(), [approvalAttention]);
      const beforeToolEnded = invalidations;
      await store.finishTool({ executionId: approval.executionId, status: 'cancelled' });
      assert.equal(invalidations, beforeToolEnded + 1);
      assert.deepEqual(await store.listWorkSessionAttention(), []);
    } finally {
      await client.close();
    }
  }));

test('文件工具迁移保留旧工具、审批和执行策略记录', async () =>
  temporary(async (directory, databasePath) => {
    const migrationsDirectory = await migrationFixture(directory);
    const manifestPath = join(migrationsDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, JSON.stringify(manifest.slice(0, -1)));

    let database = await openDatabase({ databasePath, migrationsDirectory });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '迁移保留' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      const input = { file_path: 'notes.txt' };
      const inputJson = JSON.stringify(input);
      await store.beginTool({
        name: 'Read',
        executionId: 'execution-1',
        runId: 'run-1',
        stepId: 'step-1',
        callId: 'call-1',
        messageId: 'assistant-1',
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
            startedAt: 10,
            endedAt: 11,
            tool: {
              executionId: 'execution-1',
              stepId: 'step-1',
              callId: 'call-1',
              name: 'Read',
              status: 'input-streaming',
              inputText: inputJson,
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });
      await store.finishModelStep('step-1');
      await store.queueTool({ executionId: 'execution-1', input });
      await store.claimTool('execution-1');
      store.createApproval({
        approvalId: 'approval-1',
        executionId: 'execution-1',
        path: 'C:/workspace/notes.txt',
        inputJson,
        automatic: true,
        kind: 'file',
        accessMode: 'read',
      });
      await store.captureToolPolicy({ executionId: 'execution-1', permissionMode: 'request' });
      await store.finishTool({
        executionId: 'execution-1',
        status: 'succeeded',
        result: {
          type: 'text',
          filePath: 'C:/workspace/notes.txt',
          content: '1\told content',
          startLine: 1,
          endLine: 1,
          nextOffset: null,
          truncated: false,
          truncationReason: null,
          isPartialView: false,
          sizeBytes: 11,
          mtimeMs: 10,
          revision: 'a'.repeat(64),
        },
      });
    } finally {
      database.close();
    }

    database = await openDatabase({
      databasePath,
      migrationsDirectory: resources,
    });
    try {
      const execution = database.store.getToolExecution('execution-1');
      assert.ok(execution);
      assert.equal(execution.status, 'succeeded');
      const executionResult = execution.result;
      assert.ok(executionResult && executionResult.type === 'text');
      assert.equal(executionResult.content, '1\told content');
      const approval = database.store.getApproval('approval-1');
      assert.ok(approval);
      assert.equal(approval.status, 'approved');
      inspect(databasePath, (db) => {
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(
          db
            .prepare(
              "SELECT count(*) AS n FROM tool_execution_policies WHERE execution_id='execution-1'",
            )
            .get().n,
          1,
        );
        assert.match(
          String(
            db
              .prepare(
                "SELECT sql FROM sqlite_schema WHERE type='table' AND name='tool_executions'",
              )
              .get().sql,
          ),
          /'Edit','Write'/,
        );
      });
    } finally {
      database.close();
    }
  }));

test('失败输入原子回滚，取消/失败保存部分输出，分页不重复也不加载正文', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '分页' });
      for (let index = 1; index <= 65; index++) {
        store.beginRun(runInput(index));
        store.finishRun({
          runId: `run-${index}`,
          revision: 1,
          content: '长回答'.repeat(3000),
          status: index % 3 === 0 ? 'failed' : index % 3 === 1 ? 'completed' : 'cancelled',
        });
      }
      assert.throws(() => store.beginRun({ ...runInput(66), outputMessageId: 'assistant-1' }));
      assert.equal(store.getRun('run-66'), null);
      assert.throws(
        () => store.beginRun({ ...runInput(66), content: '大'.repeat(400_000) }),
        /MiB/,
      );
      store.beginRun(runInput(66));
      const userMessage = store.getMessage('user-66');
      assert.ok(userMessage);
      assert.equal(userMessage.sequence, 131);
      store.finishRun({ runId: 'run-66', revision: 1, content: '', status: 'cancelled' });
      const seen = new Set<string>();
      let before: ReturnType<typeof store.listMessages>['nextCursor'] = null;
      do {
        const page = store.listMessages({
          sessionId: 'session',
          limit: 7,
          ...(before ? { before } : {}),
        });
        assert.ok(page.items.length <= 7);
        for (const item of page.items) {
          assert.ok(!seen.has(item.messageId));
          assert.ok(!('content' in item));
          assert.ok(item.preview.length <= 160);
          seen.add(item.messageId);
        }
        before = page.nextCursor;
      } while (before);
      assert.equal(seen.size, 132);
      const cancelledRun = store.getRun('run-2');
      const failedRun = store.getRun('run-3');
      assert.ok(cancelledRun);
      assert.ok(failedRun);
      assert.equal(cancelledRun.status, 'cancelled');
      assert.equal(failedRun.status, 'failed');
      assert.throws(() => store.listMessages({ sessionId: 'session', limit: 101 }));
    } finally {
      database.close();
    }
  });
});

test('工作线程排空已接受写入，拒绝新操作，重复关闭共用一次清理', async () => {
  await temporary(async (_directory, databasePath) => {
    let client = createDatabaseClient({ workerPath, databasePath, migrationsDirectory: resources });
    await client.ready;
    const writes = Array.from({ length: 100 }, (_, index) =>
      client.store.createSession({ sessionId: `session-${index}`, title: `${index}` }),
    );
    const closing = client.close();
    assert.equal(client.close(), closing);
    await assert.rejects(client.store.createSession({ sessionId: 'late', title: 'late' }), /关闭/);
    await Promise.all(writes);
    await closing;
    client = createDatabaseClient({ workerPath, databasePath, migrationsDirectory: resources });
    await client.ready;
    try {
      const first = await client.store.listSessions({ limit: 70 });
      const second = await client.store.listSessions({
        limit: 70,
        before: first.nextCursor ?? undefined,
      });
      assert.equal(
        new Set([...first.items, ...second.items].map((item) => item.sessionId)).size,
        100,
      );
      assert.equal(await client.store.getSession('late'), null);
    } finally {
      await client.close();
    }
  });
});

test('后台标题一次领取，核对首条输入，手动同名和归档均使结果失效', async () => {
  await temporary(async (_directory, databasePath) => {
    let client = createDatabaseClient({ workerPath, databasePath, migrationsDirectory: resources });
    const start = async (index: number, options: Partial<BeginRun> = {}) => {
      const input = {
        ...runInput(index),
        sessionId: `title-session-${index}`,
        createSession: true,
        title: '本地标题',
        ...options,
      };
      await client.store.beginRun(input);
      return { sessionId: input.sessionId, inputMessageId: input.inputMessageId };
    };
    const finish = (index: number) =>
      client.store.finishRun({
        runId: `run-${index}`,
        revision: 1,
        content: '回复',
        status: 'completed',
      });
    try {
      await client.ready;
      const first = await start(1);
      const wrongMessage = { ...first, inputMessageId: 'assistant-1' };
      assert.equal(await client.store.claimAutoSessionTitle(wrongMessage), false);
      assert.equal(await client.store.commitAutoSessionTitle({ ...first, title: '未领取' }), false);
      assert.deepEqual(
        await Promise.all([
          client.store.claimAutoSessionTitle(first),
          client.store.claimAutoSessionTitle(first),
        ]),
        [true, false],
      );
      await finish(1);
      const before = await client.store.updateSessionSidebar({
        sessionId: first.sessionId,
        pinned: true,
        unread: true,
      });
      assert.equal(
        await client.store.commitAutoSessionTitle({ ...wrongMessage, title: '错误' }),
        false,
      );
      assert.equal(
        await client.store.commitAutoSessionTitle({ ...first, title: '生成标题' }),
        true,
      );
      assert.deepEqual(await client.store.getSession(first.sessionId), {
        ...before,
        title: '生成标题',
      });
      assert.equal(await client.store.commitAutoSessionTitle({ ...first, title: '重复' }), false);
      assert.equal(await client.store.claimAutoSessionTitle(first), false);

      const renamed = await start(2);
      assert.equal(await client.store.claimAutoSessionTitle(renamed), true);
      await client.store.updateSessionSidebar({ sessionId: renamed.sessionId, title: '本地标题' });
      assert.equal(await client.store.commitAutoSessionTitle({ ...renamed, title: '迟到' }), false);
      assert.equal(await client.store.claimAutoSessionTitle(renamed), false);

      const archived = await start(3);
      await finish(3);
      assert.equal(await client.store.claimAutoSessionTitle(archived), true);
      await client.store.updateSessionSidebar({ sessionId: archived.sessionId, archived: true });
      await client.store.updateSessionSidebar({ sessionId: archived.sessionId, archived: false });
      assert.equal(
        await client.store.commitAutoSessionTitle({ ...archived, title: '迟到' }),
        false,
      );
      assert.equal(await client.store.claimAutoSessionTitle(archived), false);

      assert.equal(
        await client.store.claimAutoSessionTitle(await start(4, { origin: 'plugin' })),
        false,
      );
      assert.equal(
        await client.store.claimAutoSessionTitle(await start(5, { content: ' \n ' })),
        false,
      );
      const claimed = await start(6);
      assert.equal(await client.store.claimAutoSessionTitle(claimed), true);
      const unclaimed = await start(7);
      await client.close();
      client = createDatabaseClient({ workerPath, databasePath, migrationsDirectory: resources });
      await client.ready;
      assert.equal(
        await client.store.commitAutoSessionTitle({ ...claimed, title: '重启后' }),
        false,
      );
      assert.equal(await client.store.claimAutoSessionTitle(claimed), false);
      assert.equal(await client.store.claimAutoSessionTitle(unclaimed), false);
      assert.equal((await client.store.getSession(claimed.sessionId))?.title, '本地标题');
    } finally {
      await client.close();
    }
  });
});

test('标题生成迁移保留历史会话标题，升级后不领取历史首条消息', async () => {
  await temporary(async (directory, databasePath) => {
    const oldResources = await migrationFixture(directory);
    const manifestFile = join(oldResources, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as { id: string }[];
    await writeFile(manifestFile, JSON.stringify(manifest.filter((row) => row.id < '0118')));
    const input = { ...runInput(), createSession: true, title: '历史标题' };
    const { sessionId, inputMessageId } = input;
    const claim = { sessionId, inputMessageId };
    let database = await openDatabase({ databasePath, migrationsDirectory: oldResources });
    try {
      database.store.beginRun(input);
      assert.equal(database.store.claimAutoSessionTitle(claim), false);
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      assert.equal(database.store.getSession(sessionId)?.title, '历史标题');
      assert.equal(database.store.claimAutoSessionTitle(claim), false);
    } finally {
      database.close();
    }
  });
});

test('最终消息与运行终态写入失败时一起回滚，保留上一次输出快照', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      database.store.createSession({ sessionId: 'session', title: '事务边界' });
      database.store.beginRun(runInput());
      database.store.saveOutput({ runId: 'run-1', revision: 1, content: '上一版输出' });
      inspect(databasePath, (db) =>
        db.exec(
          "CREATE TRIGGER reject_finish BEFORE UPDATE OF status ON runs WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'finish failed'); END;",
        ),
      );
      assert.throws(
        () =>
          database.store.finishRun({
            runId: 'run-1',
            revision: 2,
            content: '未提交最终输出',
            status: 'completed',
          }),
        /finish failed/,
      );
      const stillRunning = database.store.getRun('run-1');
      const snapshot = database.store.getMessage('assistant-1');
      assert.ok(stillRunning);
      assert.ok(snapshot);
      assert.equal(stillRunning.status, 'running');
      assert.equal(snapshot.content, '上一版输出');
      assert.equal(snapshot.revision, 1);
      assert.equal(snapshot.status, 'partial');
    } finally {
      database.close();
    }
  });
});

test('数据库线程异常结束后，重启保留部分输出并标记中断，不自动重跑', async () => {
  await temporary(async (_directory, databasePath) => {
    const worker = new Worker(workerPath, {
      workerData: { databasePath, migrationsDirectory: resources },
    });
    const ready = new Promise<void>((resolve) =>
      worker.on('message', (event: DatabaseEvent) => {
        if (event.type === 'ready') resolve();
      }),
    );
    await ready;
    let sequence = 0;
    const request = (method: StoreMethod, input: unknown): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const id = ++sequence;
        const listener = (event: DatabaseEvent) => {
          if (event.type !== 'reply' || event.id !== id) return;
          worker.off('message', listener);
          if (event.error) reject(new Error(event.error.message));
          else resolve(event.value);
        };
        worker.on('message', listener);
        worker.postMessage({ id, method, args: [input] });
      });
    try {
      await request('createSession', { sessionId: 'session', title: '异常恢复' });
      await request('beginRun', runInput());
      await request('saveOutput', {
        runId: 'run-1',
        revision: 1,
        parts: [
          part('reasoning-1', 'reasoning', 0, '崩溃前可见推理', 'complete'),
          part('text-1', 'text', 1, '崩溃前已保存'),
        ],
      });
    } finally {
      await worker.terminate();
    }
    const client = createDatabaseClient({
      workerPath,
      databasePath,
      migrationsDirectory: resources,
    });
    await client.ready;
    try {
      const interruptedRun = await client.store.getRun('run-1');
      const restoredMessage = await client.store.getMessage('assistant-1');
      assert.ok(interruptedRun);
      assert.ok(restoredMessage);
      assert.equal(interruptedRun.status, 'interrupted');
      assert.equal(interruptedRun.errorCode, 'process-interrupted');
      assert.equal(restoredMessage.content, '崩溃前已保存');
      assert.equal(restoredMessage.status, 'interrupted');
      const message = restoredMessage;
      assert.equal(message.revision, 2);
      assert.equal(message.parts[0].state, 'complete');
      assert.equal(message.parts[0].text, '崩溃前可见推理');
      assert.equal(message.parts[1].state, 'interrupted');
      assert.ok((message.parts[1].endedAt ?? 0) >= message.parts[1].startedAt);
      assert.equal(await client.store.getActiveRun('session'), null);
      // 仓储方法名白名单：未登记的方法会被 worker 拒绝，这里守住跨进程调用面。
      assert.deepEqual(await client.store.listWorkspaceRoots(), []);
    } finally {
      await client.close();
    }
  });
});

test('退出保存状态失败保留首因，回收线程后再次启动能核对遗留运行', async () => {
  await temporary(async (_directory, databasePath) => {
    const client = createDatabaseClient({
      workerPath,
      databasePath,
      migrationsDirectory: resources,
    });
    await client.ready;
    await client.store.createSession({ sessionId: 'session', title: '失败退出' });
    await client.store.beginRun(runInput());
    await client.store.saveOutput({ runId: 'run-1', revision: 1, content: '仍需保留的输出' });
    inspect(databasePath, (db) =>
      db.exec(
        "CREATE TRIGGER reject_shutdown BEFORE UPDATE OF status ON runs WHEN NEW.status = 'interrupted' BEGIN SELECT RAISE(ABORT, 'shutdown-state-rejected'); END;",
      ),
    );
    await assert.rejects(client.close(), /shutdown-state-rejected/);
    inspect(databasePath, (db) => db.exec('DROP TRIGGER reject_shutdown'));
    const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const leftoverRun = reopened.store.getRun('run-1');
      const leftoverMessage = reopened.store.getMessage('assistant-1');
      assert.ok(leftoverRun);
      assert.ok(leftoverMessage);
      assert.equal(leftoverRun.status, 'interrupted');
      assert.equal(leftoverMessage.content, '仍需保留的输出');
    } finally {
      reopened.close();
    }
  });
});

test('冻结基线连续升级，历史被改、缺失和未来数据库版本均拒绝打开', async () => {
  await temporary(async (directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.store.createSession({ sessionId: 'session', title: '旧数据' });
    database.close();
    const migrationsDirectory = await migrationFixture(directory, [
      [nextMigration('note'), "ALTER TABLE sessions ADD COLUMN note TEXT NOT NULL DEFAULT '';"],
      [nextMigration('backfill', 2), "UPDATE sessions SET note = title || ' migrated';"],
    ]);
    database = await openDatabase({ databasePath, migrationsDirectory });
    database.close();
    inspect(databasePath, (db) => {
      assert.equal(db.prepare('SELECT note FROM sessions').get().note, '旧数据 migrated');
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        baselineCount + 2,
      );
    });
    const snapshots = await readdir(join(directory, 'backups'));
    assert.equal(snapshots.length, 1);
    inspect(join(directory, 'backups', snapshots[0]), (db) => {
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        baselineCount,
      );
      assert.equal(db.prepare('SELECT title FROM sessions').get().title, '旧数据');
    });
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory: resources }),
      (error) => failureOf(error).migrationId === nextMigration('note'),
    );
    const manifestFile = join(migrationsDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    // 检出后旧迁移可能是 CRLF；校验脚本按 loadMigrations 的规则先规范化行尾再计算。
    const modified =
      (await readFile(join(migrationsDirectory, manifest[0].file), 'utf8')).replace(/\r\n/g, '\n') +
      '\n-- 修改旧内容';
    await writeFile(join(migrationsDirectory, manifest[0].file), modified);
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => failureOf(error).code === 'migration-resource-changed',
    );
    // 与 loadMigrations 一致按 LF 计算摘要；Windows 工作树可能保留 CRLF。
    manifest[0].sha256 = createHash('sha256').update(modified.replace(/\r\n/g, '\n')).digest('hex');
    await writeFile(manifestFile, JSON.stringify(manifest));
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => failureOf(error).code === 'migration-history-incompatible',
    );
    manifest.shift();
    await writeFile(manifestFile, JSON.stringify(manifest));
    await assert.rejects(openDatabase({ databasePath, migrationsDirectory }), /历史不兼容/);
  });
});

test('转换失败及账本写入失败均回滚数据，保留阶段和迁移编号', async () => {
  for (const ledgerFailure of [false, true]) {
    await temporary(async (directory, databasePath) => {
      const database = await openDatabase({ databasePath, migrationsDirectory: resources });
      database.close();
      const sql = `CREATE TABLE rollback_probe(value TEXT); ${ledgerFailure ? "INSERT INTO rollback_probe VALUES ('not committed');" : 'INSERT INTO missing_table VALUES (1);'}`;
      const migrationsDirectory = await migrationFixture(directory, [
        [nextMigration('failure'), sql],
      ]);
      if (ledgerFailure)
        inspect(databasePath, (db) =>
          db.exec(
            "CREATE TRIGGER reject_ledger BEFORE INSERT ON _limea_migrations BEGIN SELECT RAISE(ABORT, 'ledger rejected'); END;",
          ),
        );
      await assert.rejects(
        openDatabase({ databasePath, migrationsDirectory }),
        (error) =>
          failureOf(error).migrationId === nextMigration('failure') &&
          failureOf(error).stage === 'migrating',
      );
      inspect(databasePath, (db) => {
        assert.equal(
          db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'rollback_probe'").get()
            .n,
          0,
        );
        assert.equal(
          db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
          baselineCount,
        );
      });
    });
  }
});

test('升级前备份失败会阻止迁移，旧结构和账本保持原状', async () => {
  await temporary(async (directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.close();
    const migrationsDirectory = await migrationFixture(directory, [
      [nextMigration('backup_required'), 'CREATE TABLE should_not_exist(value TEXT);'],
    ]);
    await writeFile(join(directory, 'backups'), '阻止创建备份目录');
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => failureOf(error).stage === 'backing-up',
    );
    inspect(databasePath, (db) => {
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        baselineCount,
      );
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'should_not_exist'").get()
          .n,
        0,
      );
    });
  });
});

test('锁等待可见，释放后锁内复查；两个初始化者只应用一次迁移', { timeout: 15_000 }, async () => {
  await temporary(async (directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.close();
    const migrationsDirectory = await migrationFixture(directory, [
      [nextMigration('once'), 'CREATE TABLE applied_once(value TEXT);'],
    ]);
    const blocker = new DatabaseSync(databasePath);
    blocker.exec('BEGIN IMMEDIATE');
    const waiting = Promise.withResolvers<void>();
    const first = createDatabaseClient({
      workerPath,
      databasePath,
      migrationsDirectory,
      onProgress: (progress) => {
        if (progress.phase === 'waiting-for-lock') waiting.resolve();
      },
    });
    const second = createDatabaseClient({ workerPath, databasePath, migrationsDirectory });
    try {
      await waiting.promise;
      assert.equal(
        inspect(
          databasePath,
          (db) => db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        ),
        baselineCount,
      );
      blocker.exec('ROLLBACK');
      await Promise.all([first.ready, second.ready]);
      assert.equal(
        inspect(
          databasePath,
          (db) => db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        ),
        baselineCount + 1,
      );
    } finally {
      if (blocker.isTransaction) blocker.exec('ROLLBACK');
      blocker.close();
      await Promise.all([first.close(), second.close()]);
    }
  });
});

test('提交前进程结束会回滚，提交后结束重启不重复应用数据转换', { timeout: 15_000 }, async () => {
  for (const point of ['before', 'after']) {
    await temporary(async (directory, databasePath) => {
      const database = await openDatabase({ databasePath, migrationsDirectory: resources });
      database.store.createSession({ sessionId: 'session', title: '旧标题' });
      database.close();
      const migrationsDirectory = await migrationFixture(directory, [
        [nextMigration('title'), "UPDATE sessions SET title = title || '升级';"],
      ]);
      const child = spawn(
        process.execPath,
        [
          join(project, 'tests/fixtures/database-migration-exit.ts'),
          databasePath,
          migrationsDirectory,
          point,
        ],
        { stdio: 'pipe' },
      );
      const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(8_000) });
      assert.equal(code, 77);
      assert.equal(
        inspect(databasePath, (db) => db.prepare('SELECT title FROM sessions').get().title),
        point === 'before' ? '旧标题' : '旧标题升级',
      );
      const reopened = await openDatabase({ databasePath, migrationsDirectory });
      try {
        assert.equal(reopened.store.getSession('session')?.title, '旧标题升级');
      } finally {
        reopened.close();
      }
    });
  }
});

test(
  '写锁等待到期明确失败，不进入可写就绪，释放锁后可正常再次启动',
  { timeout: 15_000 },
  async () => {
    await temporary(async (_directory, databasePath) => {
      const database = await openDatabase({ databasePath, migrationsDirectory: resources });
      database.close();
      const blocker = new DatabaseSync(databasePath);
      blocker.exec('BEGIN IMMEDIATE');
      const phases: DatabaseProgress['phase'][] = [];
      const client = createDatabaseClient({
        workerPath,
        databasePath,
        migrationsDirectory: resources,
        onProgress: (value) => phases.push(value.phase),
      });
      try {
        await assert.rejects(
          client.ready,
          (error) => failureOf(error).stage === 'waiting-for-lock',
        );
        await assert.rejects(client.close());
        assert.ok(phases.includes('waiting-for-lock'));
        assert.ok(!phases.includes('ready'));
      } finally {
        blocker.exec('ROLLBACK');
        blocker.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
    });
  },
);

test('一致性备份、实际恢复和坏备份拒绝；原库保留且恢复后业务可读取', async () => {
  await temporary(async (directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.store.createSession({ sessionId: 'session', title: '备份数据' });
    database.store.beginRun(runInput());
    database.store.finishRun({
      runId: 'run-1',
      revision: 1,
      content: '完整结果',
      status: 'completed',
    });
    const backupPath = join(directory, 'backup.sqlite');
    await database.backup(backupPath);
    database.store.createSession({ sessionId: 'new', title: '备份后的数据' });
    database.close();
    const bad = join(directory, 'broken.sqlite');
    await writeFile(bad, 'not sqlite');
    await assert.rejects(
      restoreDatabase({ databasePath, backupPath: bad, migrationsDirectory: resources }),
    );
    assert.equal(
      inspect(databasePath, (db) => db.prepare('SELECT count(*) AS n FROM sessions').get().n),
      2,
    );
    const future = join(directory, 'future.sqlite');
    await cp(backupPath, future);
    inspect(future, (db) =>
      db
        .prepare(
          'INSERT INTO _limea_migrations(id, checksum, applied_at, execution_ms) VALUES (?, ?, ?, ?)',
        )
        .run('9999_future', 'a'.repeat(64), 1, 0),
    );
    await assert.rejects(
      restoreDatabase({ databasePath, backupPath: future, migrationsDirectory: resources }),
      /历史不兼容/,
    );
    assert.equal(
      inspect(databasePath, (db) => db.prepare('SELECT count(*) AS n FROM sessions').get().n),
      2,
    );
    const restored = await restoreDatabase({
      databasePath,
      backupPath,
      migrationsDirectory: resources,
    });
    assert.ok(restored.previousPath);
    assert.equal(
      inspect(
        restored.previousPath,
        (db) => db.prepare('SELECT count(*) AS n FROM sessions').get().n,
      ),
      2,
    );
    const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      assert.equal(reopened.store.getSession('new'), null);
      assert.equal(reopened.store.getMessage('assistant-1')?.content, '完整结果');
    } finally {
      reopened.close();
    }
  });
});

test('错误数据库、资源缺失及线程启动失败不进入可写就绪并能结束线程', async () => {
  await temporary(async (directory, databasePath) => {
    inspect(databasePath, (db) => db.exec('CREATE TABLE unrelated(value TEXT)'));
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory: resources }),
      /不是兼容/,
    );
    await mkdir(join(directory, 'empty-migrations'));
    const client = createDatabaseClient({
      workerPath,
      databasePath: join(directory, 'other.sqlite'),
      migrationsDirectory: join(directory, 'empty-migrations'),
    });
    await assert.rejects(client.ready);
    await assert.rejects(client.close());
  });
});

test('0001 用户旧库升级回填正文分块，保留原标识顺序与旧版可恢复备份', async () => {
  await temporary(async (directory, databasePath) => {
    const legacyResources = join(directory, 'legacy-migrations');
    await mkdir(legacyResources);
    await cp(join(resources, '0001_initial.sql'), join(legacyResources, '0001_initial.sql'));
    const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'));
    await writeFile(join(legacyResources, 'manifest.json'), JSON.stringify(manifest.slice(0, 1)));
    const legacy = await openDatabase({ databasePath, migrationsDirectory: legacyResources });
    legacy.store.createSession({ sessionId: 'session', title: '旧正文档案' });
    legacy.close();
    inspect(databasePath, (db) => {
      db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;');
      const insertRun = db.prepare(
        'INSERT INTO runs(run_id, session_id, request_key, input_message_id, output_message_id, status, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const insertMessage = db.prepare(
        'INSERT INTO messages(message_id, session_id, run_id, sequence, role, status, revision, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const [index, status] of ['completed', 'cancelled', 'running'].entries()) {
        const run = runInput(index);
        insertRun.run(
          run.runId,
          run.sessionId,
          run.requestKey,
          run.inputMessageId,
          run.outputMessageId,
          status,
          10,
          status === 'running' ? null : 20,
        );
        insertMessage.run(
          run.inputMessageId,
          'session',
          run.runId,
          index * 2 + 1,
          'user',
          'complete',
          0,
          run.content,
          10,
          10,
        );
        insertMessage.run(
          run.outputMessageId,
          'session',
          run.runId,
          index * 2 + 2,
          'assistant',
          status === 'completed' ? 'complete' : status === 'running' ? 'partial' : 'interrupted',
          4,
          `原文 ${index} 😀`,
          10,
          20,
        );
      }
      db.exec('UPDATE sessions SET next_sequence = 7; COMMIT;');
    });
    const upgraded = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      for (const [index, state] of ['complete', 'cancelled', 'interrupted'].entries()) {
        const message = upgraded.store.getMessage(`assistant-${index}`);
        assert.ok(message);
        assert.equal(message.content, `原文 ${index} 😀`);
        assert.equal(message.sequence, index * 2 + 2);
        assert.equal(message.revision, index === 2 ? 5 : 4);
        assert.equal(message.parts.length, 1);
        assert.equal(message.parts[0].partId, `assistant-${index}:text:0`);
        assert.equal(message.parts[0].kind, 'text');
        assert.equal(message.parts[0].text, message.content);
        assert.equal(message.parts[0].state, state);
        assert.equal(upgraded.store.getMessage(`user-${index}`)?.parts[0].state, 'complete');
      }
      const legacyRun = upgraded.store.getRun('run-2');
      assert.ok(legacyRun);
      assert.equal(legacyRun.status, 'interrupted');
      assert.equal(upgraded.store.getActiveRun('session'), null);
      const snapshots = await readdir(join(directory, 'backups'));
      assert.equal(snapshots.length, 1);
      inspect(join(directory, 'backups', snapshots[0]), (db) => {
        assert.equal(
          db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'message_parts'").get()
            .n,
          0,
        );
        assert.equal(
          db.prepare("SELECT content FROM messages WHERE message_id = 'assistant-2'").get().content,
          '原文 2 😀',
        );
      });
    } finally {
      upgraded.close();
    }
  });
});

test('有序正文与推理同事务保存，兼容正文只拼正文，重复终态与重启不改变分块', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '分块顺序' });
      store.beginRun(runInput());
      const activeRun = store.getActiveRun('session');
      assert.ok(activeRun);
      assert.equal(activeRun.runId, 'run-1');
      const first = [
        part('r-1', 'reasoning', 0, '可见推理一', 'complete'),
        part('t-1', 'text', 1, '正文一', 'complete'),
        part('r-2', 'reasoning', 2, '可见推理二'),
      ];
      const summary = store.saveOutput({ runId: 'run-1', revision: 1, parts: first });
      assert.ok(summary && typeof summary === 'object' && 'preview' in summary);
      assert.equal(summary.preview, '正文一');
      assert.ok(!('parts' in summary));
      assert.equal(store.getMessage('assistant-1')?.content, '正文一');
      assert.deepEqual(store.getMessage('assistant-1')?.parts, first);
      const parts: ChatMessagePart[] = [
        ...first.slice(0, 2),
        { ...first[2], text: '可见推理二继续', state: 'complete', endedAt: 120 },
        part('t-2', 'text', 3, '正文二', 'complete'),
      ];
      const finish: FinishRun = { runId: 'run-1', revision: 2, parts, status: 'completed' };
      const run = store.finishRun(finish);
      assert.deepEqual(store.finishRun(finish), run);
      assert.equal(store.getMessage('assistant-1')?.content, '正文一正文二');
      assert.equal(store.getSession('session')?.preview, '正文一正文二');
      assert.equal(store.getActiveRun('session'), null);
      assert.ok(
        store.listMessages({ sessionId: 'session' }).items.every((item) => !('parts' in item)),
      );
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      assert.deepEqual(database.store.getMessage('assistant-1')?.parts, parts);
      assert.equal(database.store.getMessage('assistant-1')?.content, '正文一正文二');
    } finally {
      database.close();
    }
  });
});

test('分块快照拒绝身份重写、终态重写、乱序、删除和回退版本，旧快照不变', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '分块校验' });
      store.beginRun(runInput());
      const parts = [
        part('r-1', 'reasoning', 0, '已完成推理', 'complete'),
        part('t-1', 'text', 1, '回答'),
      ];
      store.saveOutput({ runId: 'run-1', revision: 2, parts });
      const before = store.getMessage('assistant-1');
      assert.ok(before);
      // 无效快照会故意改写甚至追加字段，因此放宽到允许额外属性。
      const invalid: (ChatMessagePart & Record<string, unknown>)[][] = [
        [{ ...parts[0], partId: 'another' }, parts[1]],
        [{ ...parts[0], kind: 'text' }, parts[1]],
        [{ ...parts[0], startedAt: 9 }, parts[1]],
        [{ ...parts[0], text: '篡改已结束内容' }, parts[1]],
        [{ ...parts[0], state: 'cancelled' }, parts[1]],
        [{ ...parts[0], endedAt: 101 }, parts[1]],
        [parts[0], { ...parts[1], text: '替换而非追加' }],
        [parts[0]],
        [
          { ...parts[1], ordinal: 0 },
          { ...parts[0], ordinal: 1 },
        ],
        [parts[0], { ...parts[1], ordinal: 4 }],
        [parts[0], { ...parts[1], partId: 'r-1' }],
        [parts[0], { ...parts[1], state: 'complete', endedAt: null }],
        [parts[0], { ...parts[1], endedAt: 200 }],
        [parts[0], { ...parts[1], state: 'complete', endedAt: 1 }],
        [parts[0], { ...parts[1], providerMetadata: { signature: 'private' } }],
      ];
      for (const snapshot of invalid) {
        assert.throws(() => store.saveOutput({ runId: 'run-1', revision: 3, parts: snapshot }));
        assert.deepEqual(store.getMessage('assistant-1'), before);
      }
      assert.throws(() => store.saveOutput({ runId: 'run-1', revision: 1, parts }), /版本/);
      assert.throws(
        () =>
          store.saveOutput({
            runId: 'run-1',
            revision: 2,
            parts: [parts[0], { ...parts[1], text: '回答追加' }],
          }),
        /版本/,
      );
      const repeated = store.saveOutput({ runId: 'run-1', revision: 2, parts });
      assert.ok(repeated && typeof repeated === 'object' && 'preview' in repeated);
      assert.deepEqual(repeated.preview, before.preview);
      assert.throws(
        () => store.finishRun({ runId: 'run-1', revision: 3, parts, status: 'completed' }),
        /已结束/,
      );
      assert.throws(
        () =>
          store.finishRun({
            runId: 'run-1',
            revision: 3,
            parts: [parts[0], { ...parts[1], state: 'truncated', endedAt: 200 }],
            status: 'completed',
          }),
        /成功/,
      );
      assert.deepEqual(store.getMessage('assistant-1'), before);
    } finally {
      database.close();
    }
  });
});

test('分块插入后正文投影或运行提交失败，整个事务回滚后可以重试同一版本', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '分块事务故障' });
      store.beginRun(runInput());
      const previous = [
        part('r-1', 'reasoning', 0, '推理', 'complete'),
        part('t-1', 'text', 1, '正文'),
      ];
      store.saveOutput({ runId: 'run-1', revision: 1, parts: previous });
      const before = store.getMessage('assistant-1');
      assert.ok(before);
      inspect(databasePath, (db) =>
        db.exec(
          "CREATE TRIGGER reject_projection BEFORE UPDATE OF content ON messages WHEN NEW.message_id = 'assistant-1' BEGIN SELECT RAISE(ABORT, 'projection failed'); END;",
        ),
      );
      const next: ChatMessagePart[] = [
        ...previous.slice(0, 1),
        { ...previous[1], text: '正文新增', state: 'complete', endedAt: 120 },
        part('r-2', 'reasoning', 2, '后续推理', 'complete'),
      ];
      assert.throws(
        () => store.saveOutput({ runId: 'run-1', revision: 2, parts: next }),
        /projection failed/,
      );
      assert.deepEqual(store.getMessage('assistant-1'), before);
      inspect(databasePath, (db) => {
        db.exec(
          "DROP TRIGGER reject_projection; CREATE TRIGGER reject_run BEFORE UPDATE OF status ON runs WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'run failed'); END;",
        );
      });
      const finish: FinishRun = { runId: 'run-1', revision: 2, parts: next, status: 'completed' };
      assert.throws(() => store.finishRun(finish), /run failed/);
      assert.deepEqual(store.getMessage('assistant-1'), before);
      const runningRun = store.getRun('run-1');
      assert.ok(runningRun);
      assert.equal(runningRun.status, 'running');
      inspect(databasePath, (db) => db.exec('DROP TRIGGER reject_run;'));
      store.finishRun(finish);
      assert.deepEqual(store.getMessage('assistant-1')?.parts, next);
      assert.equal(store.getMessage('assistant-1')?.content, '正文新增');
    } finally {
      database.close();
    }
  });
});

test('正文与推理共用 UTF-8 预算，超限整体拒绝，截断终态重启后保留', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '合计预算' });
      store.beginRun(runInput());
      const reasoning = '😀'.repeat(262_144);
      assert.equal(Buffer.byteLength(reasoning), 1_048_576);
      const atLimit = [part('r-1', 'reasoning', 0, reasoning)];
      store.saveOutput({ runId: 'run-1', revision: 1, parts: atLimit });
      const tooLarge: ChatMessagePart[] = [
        { ...atLimit[0], state: 'complete', endedAt: 120 },
        part('t-1', 'text', 1, 'a'),
      ];
      assert.throws(
        () => store.saveOutput({ runId: 'run-1', revision: 2, parts: tooLarge }),
        /合计超过/,
      );
      const overLimit = store.getMessage('assistant-1');
      assert.ok(overLimit);
      assert.equal(overLimit.revision, 1);
      assert.equal(overLimit.content, '');
      assert.throws(() =>
        store.saveOutput({
          runId: 'run-1',
          revision: 2,
          parts: Array.from({ length: 257 }, (_, index) =>
            part(`r-${index}`, 'reasoning', index, '', 'complete'),
          ),
        }),
      );
      const truncated: ChatMessagePart[] = [{ ...atLimit[0], state: 'truncated', endedAt: 120 }];
      store.finishRun({
        runId: 'run-1',
        revision: 2,
        parts: truncated,
        status: 'failed',
        errorCode: 'model-output-too-large',
      });
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      const message = database.store.getMessage('assistant-1');
      assert.ok(message);
      assert.equal(message.parts[0].state, 'truncated');
      assert.equal(message.parts[0].text, reasoning);
      assert.equal(message.content, '');
      assert.equal(message.status, 'interrupted');
      const truncatedRun = database.store.getRun('run-1');
      assert.ok(truncatedRun);
      assert.equal(truncatedRun.errorCode, 'model-output-too-large');
    } finally {
      database.close();
    }
  });
});

test('旧正文写入口仍生成稳定分块，但不能覆盖推理或多段正文', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '兼容保护' });
      store.beginRun(runInput());
      store.saveOutput({ runId: 'run-1', revision: 1, content: '第一段旧正文' });
      const firstRecord = store.getMessage('assistant-1');
      assert.ok(firstRecord);
      const first = firstRecord.parts[0];
      store.finishRun({ runId: 'run-1', revision: 2, content: '最终旧正文', status: 'completed' });
      const finished = store.getMessage('assistant-1');
      assert.ok(finished);
      assert.equal(finished.parts[0].partId, first.partId);
      assert.equal(finished.parts[0].text, finished.content);
      assert.equal(finished.parts[0].state, 'complete');
      store.beginRun(runInput(2));
      const parts: ChatMessagePart[] = [
        part('r-2', 'reasoning', 0, '不能丢失的推理', 'complete'),
        part('t-2', 'text', 1, '实际正文'),
      ];
      store.saveOutput({ runId: 'run-2', revision: 1, parts });
      assert.throws(
        () => store.saveOutput({ runId: 'run-2', revision: 2, content: '覆盖' }),
        /不能覆盖/,
      );
      assert.throws(
        () =>
          store.finishRun({ runId: 'run-2', revision: 2, content: '覆盖', status: 'completed' }),
        /不能覆盖/,
      );
      assert.deepEqual(store.getMessage('assistant-2')?.parts, parts);
      const runningRun = store.getRun('run-2');
      assert.ok(runningRun);
      assert.equal(runningRun.status, 'running');
      const completed: ChatMessagePart[] = [
        ...parts.slice(0, 1),
        { ...parts[1], state: 'complete', endedAt: 150 },
      ];
      store.finishRun({ runId: 'run-2', revision: 2, parts: completed, status: 'completed' });
    } finally {
      database.close();
    }
  });
});

test('正常关闭只结束接收中的分块，保留已完成推理与部分正文且不伪报完成', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.store.createSession({ sessionId: 'session', title: '关闭状态' });
    database.store.beginRun(runInput());
    const parts = [
      part('r-1', 'reasoning', 0, '已接收推理', 'complete'),
      part('t-1', 'text', 1, '仍在接收的正文'),
    ];
    database.store.saveOutput({ runId: 'run-1', revision: 1, parts });
    database.close();
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const message = database.store.getMessage('assistant-1');
      assert.deepEqual(message.parts[0], parts[0]);
      assert.equal(message.parts[1].text, parts[1].text);
      assert.equal(message.parts[1].state, 'interrupted');
      assert.equal(message.revision, 2);
      assert.equal(message.status, 'interrupted');
      assert.equal(database.store.getRun('run-1').status, 'interrupted');
      assert.equal(database.store.getRun('run-1').errorCode, 'app-shutdown');
      assert.equal(database.store.getActiveRun('session'), null);
    } finally {
      database.close();
    }
  });
});

test('未确认后的仅核对准入保留旧请求幂等性，拒绝新请求且不产生占位或序号', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '未确认核对' });
      const original = store.beginRun(runInput());
      store.finishRun({
        runId: original.runId,
        revision: 1,
        content: '持久终态',
        status: 'completed',
      });
      const completed = store.getRun(original.runId);
      assert.deepEqual(
        store.beginRun({
          ...runInput(),
          runId: 'retry-id',
          inputMessageId: 'retry-user',
          outputMessageId: 'retry-assistant',
          onlyExisting: true,
        }),
        completed,
      );
      assert.throws(
        () => store.beginRun({ ...runInput(), onlyExisting: true, content: '不能借旧键换内容' }),
        /重复请求/,
      );
      assert.throws(
        () => store.beginRun({ ...runInput(), onlyExisting: true, modelRef: 'changed/model' }),
        /重复请求/,
      );
      const before = store.listMessages({ sessionId: 'session' });
      assert.throws(
        () => store.beginRun({ ...runInput(2), onlyExisting: true }),
        (error) => (error as StorageError).detail.code === 'conversation-storage-failed',
      );
      assert.equal(store.getRun('run-2'), null);
      assert.equal(store.getMessage('user-2'), null);
      assert.equal(store.getMessage('assistant-2'), null);
      assert.deepEqual(store.listMessages({ sessionId: 'session' }), before);
      assert.equal(store.getActiveRun('session'), null);
      const admitted = store.beginRun(runInput(2));
      assert.equal(store.getMessage(admitted.inputMessageId).sequence, 3);
      assert.equal(store.getMessage(admitted.outputMessageId).sequence, 4);
      assert.deepEqual(
        store.beginRun({
          ...runInput(2),
          runId: 'running-retry',
          inputMessageId: 'running-retry-user',
          outputMessageId: 'running-retry-assistant',
          onlyExisting: true,
        }),
        admitted,
      );
      assert.throws(
        () => store.beginRun({ ...runInput(3), onlyExisting: true }),
        (error) => (error as StorageError).detail.code === 'conversation-storage-failed',
      );
      assert.equal(store.getRun('run-3'), null);
    } finally {
      database.close();
    }
  });
});

test('会话思考档位与权限档位同构：提交固化、即时改写、重启保留并拒绝越界值', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '档位会话' });
      store.beginRun({ ...runInput(), reasoningLevel: 'high' });
      assert.equal(store.getSession('session')?.reasoningLevel, 'high');
      const updated = store.setReasoningLevel({ sessionId: 'session', level: 'max' });
      assert.equal(updated.reasoningLevel, 'max');
      assert.throws(() => store.setReasoningLevel({ sessionId: 'session', level: 'x'.repeat(65) }));
      assert.throws(() => store.setReasoningLevel({ sessionId: 'missing', level: 'high' }));
      // 未传档位的后续运行不改写会话活值（通知续跑等无界面路径）。
      store.finishRun({ runId: 'run-1', revision: 1, content: '完成', status: 'completed' });
      store.beginRun({ ...runInput(2), runId: 'run-2' });
      assert.equal(store.getSession('session')?.reasoningLevel, 'max');
    } finally {
      database.close();
    }
    database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      assert.equal(database.store.getSession('session')?.reasoningLevel, 'max');
    } finally {
      database.close();
    }
  });
});

test('侧边栏会话状态和项目顺序归档在数据库重启后保留', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'sidebar-session', title: '初始标题' });
      const run = store.beginRun({
        sessionId: 'sidebar-session',
        runId: 'sidebar-run',
        requestKey: 'sidebar-request',
        inputMessageId: 'sidebar-user',
        outputMessageId: 'sidebar-assistant',
        content: '用户消息',
      });
      store.finishRun({
        runId: run.runId,
        revision: 1,
        content: '已完成回复',
        status: 'completed',
      });
      const updated = store.updateSessionSidebar({
        sessionId: 'sidebar-session',
        pinned: true,
        title: '重命名后的会话',
      });
      assert.equal(updated.title, '重命名后的会话');
      assert.ok(updated.pinnedAt);
      assert.equal(updated.isUnread, true);

      store.updateSessionSidebar({ sessionId: 'sidebar-session', archived: true });
      assert.equal(store.listSessions({ limit: 10 }).items.length, 0);
      assert.equal(
        store.listSessions({ limit: 10, archived: true }).items[0].sessionId,
        'sidebar-session',
      );
      store.updateSessionSidebar({
        sessionId: 'sidebar-session',
        archived: false,
        pinned: false,
        unread: false,
      });

      store.registerWorkspace({
        workspaceId: 'sidebar-project-a',
        root: 'E:/workspace-a',
        kind: 'project',
        selected: true,
      });
      store.registerWorkspace({
        workspaceId: 'sidebar-project-b',
        root: 'E:/workspace-b',
        kind: 'project',
        selected: true,
      });
      store.setWorkspaceOrder(['sidebar-project-a', 'sidebar-project-b']);
      assert.deepEqual(
        store.listWorkspaces().map((workspace) => workspace.workspaceId),
        ['sidebar-project-a', 'sidebar-project-b'],
      );
      store.setWorkspaceArchived({ workspaceId: 'sidebar-project-a', archived: true });
      assert.deepEqual(
        store.listArchivedWorkspaces().map((workspace) => workspace.workspaceId),
        ['sidebar-project-a'],
      );
      store.setWorkspaceArchived({ workspaceId: 'sidebar-project-a', archived: false });

      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      const restored = database.store.getSession('sidebar-session');
      assert.equal(restored.title, '重命名后的会话');
      assert.equal(restored.isUnread, false);
      assert.equal(restored.pinnedAt, null);
      assert.deepEqual(
        database.store.listWorkspaces().map((workspace) => workspace.workspaceId),
        ['sidebar-project-a', 'sidebar-project-b'],
      );
    } finally {
      database.close();
    }
  });
});

test('工作区登记按模式分开：同一目录的列表、排序、归档与移除互不影响', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.registerWorkspace(
        {
          workspaceId: 'mode-project-a',
          root: 'E:/mode-a',
          kind: 'project',
          selected: true,
        },
        'work',
      );
      store.registerWorkspace(
        {
          workspaceId: 'mode-project-b',
          root: 'E:/mode-b',
          kind: 'project',
          selected: true,
        },
        'work',
      );
      const ids = (items: { workspaceId: string }[]) => items.map((item) => item.workspaceId);
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b', 'mode-project-a']);
      // 工作模式登记的项目不自动出现在学习模式
      assert.deepEqual(store.listWorkspaces('learn'), []);
      // 在学习模式选中已登记的目录，即为该模式建立独立登记
      store.selectWorkspace('mode-project-a', 'learn');
      assert.deepEqual(ids(store.listWorkspaces('learn')), ['mode-project-a']);
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b', 'mode-project-a']);
      // 归档只作用于当前模式
      store.setWorkspaceArchived({ workspaceId: 'mode-project-a', archived: true }, 'learn');
      assert.deepEqual(ids(store.listArchivedWorkspaces('learn')), ['mode-project-a']);
      assert.deepEqual(store.listArchivedWorkspaces('work'), []);
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b', 'mode-project-a']);
      // 移除学习模式的登记不影响工作模式
      store.removeWorkspace('mode-project-a', 'learn');
      assert.deepEqual(store.listWorkspaces('learn'), []);
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b', 'mode-project-a']);
      // 没有任何模式登记后目录隐藏，但工作区身份保留
      store.removeWorkspace('mode-project-a', 'work');
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b']);
      assert.ok(store.getWorkspace('mode-project-a'));
      const again = store.registerWorkspace(
        {
          workspaceId: 'ignored',
          root: 'E:/mode-a',
          kind: 'project',
          selected: true,
        },
        'work',
      );
      assert.equal(again.workspaceId, 'mode-project-a');
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-a', 'mode-project-b']);
      // 排序按模式各自生效，不会改动另一模式
      store.setWorkspaceOrder(['mode-project-b', 'mode-project-a'], 'work');
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b', 'mode-project-a']);
      store.selectWorkspace('mode-project-a', 'learn');
      assert.deepEqual(ids(store.listWorkspaces('learn')), ['mode-project-a']);
      // 在 Work 移除后 Learn 仍保留自己的登记
      store.removeWorkspace('mode-project-a', 'work');
      assert.deepEqual(ids(store.listWorkspaces('work')), ['mode-project-b']);
      assert.deepEqual(ids(store.listWorkspaces('learn')), ['mode-project-a']);
      // 未在当前模式登记的项目不能在该模式移除
      assert.throws(() => store.removeWorkspace('mode-project-b', 'learn'), /项目未在当前模式登记/);
      // 内部白名单只看可见目录
      assert.deepEqual(store.listWorkspaceRoots(), ['E:/mode-a', 'E:/mode-b']);
    } finally {
      database.close();
    }
  });
});

test('文件改动快照：建表、幂等 begin、跨会话外键拦截与孤儿 blob 回收', async () => {
  await temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '改动快照' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      const inputJson = JSON.stringify({ file_path: 'notes.txt' });
      await store.beginTool({
        name: 'Edit',
        executionId: 'execution-1',
        runId: 'run-1',
        stepId: 'step-1',
        callId: 'call-1',
        messageId: 'assistant-1',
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
            startedAt: 10,
            endedAt: 11,
            tool: {
              executionId: 'execution-1',
              stepId: 'step-1',
              callId: 'call-1',
              name: 'Edit',
              status: 'input-streaming',
              inputText: inputJson,
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });

      const change = {
        sessionId: 'session',
        runId: 'run-1',
        messageId: 'assistant-1',
        executionId: 'execution-1',
        stepId: 'step-1',
        workspaceRoot: '/workspace',
        path: 'notes.txt',
        absolutePath: '/workspace/notes.txt',
        existedBefore: true,
        beforeContent: '旧内容',
        beforeRevision: sha('旧内容'),
        afterContent: '新内容',
        writeAdded: 1,
        writeDeleted: 1,
      };
      const first = await store.beginFileChange(change);
      assert.ok(first.recordable);
      // 同一执行、同一路径、同一内容重复 begin 复用同一条记录。
      assert.equal((await store.beginFileChange(change)).changeId, first.changeId);
      assert.throws(
        () => store.beginFileChange({ ...change, afterContent: '另一份内容' }),
        (error: unknown) => failureOf(error).code === 'file-change-duplicate-execution',
      );
      assert.equal((await store.listFileChangeIntents({ limit: 10 })).length, 1);
      await store.settleFileChange({ changeId: first.changeId, state: 'committed' });
      assert.equal((await store.listFileChangeIntents({ limit: 10 })).length, 0);
      assert.equal((await store.getFileChange(first.changeId))?.state, 'committed');

      // 快照与会话必须一致；跨会话的行由外键直接拒绝，不依赖应用层校验。
      store.createSession({ sessionId: 'other', title: '另一个会话' });

      inspect(databasePath, (db) => {
        const tables = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'file_change%' OR name = 'file_content_blobs')",
          )
          .all()
          .map((row) => String(row['name']));
        assert.deepEqual(tables.sort(), [
          'file_change_rewind_items',
          'file_change_rewinds',
          'file_change_snapshots',
          'file_content_blobs',
        ]);
        db.exec('PRAGMA foreign_keys = ON');
        db.prepare(
          'INSERT INTO file_content_blobs(sha256,content,size_bytes,ref_count,created_at) VALUES(?,?,?,0,?)',
        ).run('a'.repeat(64), Buffer.from('孤儿'), 6, Date.now());
        // 唯一索引只允许同一 run 最多一次进行中/成功/未知的撤销。
        assert.throws(
          () =>
            db
              .prepare(
                "INSERT INTO file_change_rewinds(rewind_id,session_id,run_id,status,plan_json,created_at,finished_at) VALUES('rewind-other','other','run-1','applied','{}',?,?)",
              )
              .run(Date.now(), Date.now()),
          /FOREIGN KEY/i,
        );
        const insertRewind = (rewindId: string) =>
          db
            .prepare(
              "INSERT INTO file_change_rewinds(rewind_id,session_id,run_id,status,plan_json,created_at,finished_at) VALUES(?,?,?,'applied','{}',?,?)",
            )
            .run(rewindId, 'session', 'run-1', Date.now(), Date.now());
        insertRewind('rewind-1');
        assert.throws(() => insertRewind('rewind-2'), /UNIQUE/);
        // 删除顺序 items → rewinds → snapshots → blobs 在开启外键时不报错。
        db.prepare(
          "INSERT INTO file_change_rewind_items(rewind_id,session_id,change_id,action,expected_sha,result) VALUES('rewind-1','session',?,'restore',?,'restored')",
        ).run(first.changeId, sha('新内容'));
        db.prepare('DELETE FROM file_change_rewind_items WHERE rewind_id = ?').run('rewind-1');
        db.prepare('DELETE FROM file_change_rewinds WHERE rewind_id = ?').run('rewind-1');
        db.prepare('DELETE FROM file_change_snapshots WHERE change_id = ?').run(first.changeId);
      });

      const maintenance = await store.maintainFileChanges();
      assert.equal(maintenance.removedBlobs, 1);
      // 原始删除没有递减引用计数，两个内容 blob 仍保留，只有孤儿被回收。
      inspect(databasePath, (db) =>
        assert.equal(
          Number(db.prepare('SELECT count(*) AS n FROM file_content_blobs').get()['n']),
          2,
        ),
      );
    } finally {
      database.close();
    }
  });
});

test('文件改动卡片：按轮聚合、净行数、无变化过滤与分页', async () =>
  temporary(async (_directory, databasePath) => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const cardInput = { sessionId: 'session', runId: 'run-1' };
      database.store.createSession({ sessionId: 'session', title: '改动卡片' });
      database.store.beginRun(runInput());
      await database.store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      // 直接写入快照行：卡片只读聚合，这里固定数据形态比重复构造工具调用更直接。
      inspect(databasePath, (db) => {
        const blob = (text: string): string => {
          const value = sha(text);
          db.prepare(
            'INSERT OR IGNORE INTO file_content_blobs(sha256,content,size_bytes,ref_count,created_at) VALUES(?,?,?,1,?)',
          ).run(value, Buffer.from(text), Buffer.byteLength(text), 1000);
          return value;
        };
        const snapshot = (input: {
          id: string;
          path: string;
          existedBefore: boolean;
          before: string | null;
          beforeSha?: string | null;
          after: string;
          state: string;
        }) => {
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, 'run-1', 'step-1', ?, 'assistant-1', ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(`execution-${input.id}`, `call-${input.id}`, `part-${input.id}`);
          db.prepare(
            `INSERT INTO file_change_snapshots(change_id,session_id,run_id,message_id,execution_id,workspace_root,path,absolute_path,existed_before,before_sha,after_sha,before_blob,after_blob,write_added,write_deleted,state,created_at,committed_at)
             VALUES(?, 'session', 'run-1', 'assistant-1', ?, '/workspace', ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 1000, ?)`,
          ).run(
            input.id,
            `execution-${input.id}`,
            input.path,
            `/workspace/${input.path}`,
            input.existedBefore ? 1 : 0,
            input.before === null ? (input.beforeSha ?? null) : sha(input.before),
            sha(input.after),
            input.before === null ? null : blob(input.before),
            blob(input.after),
            input.state,
            input.state === 'committed' ? 1001 : null,
          );
        };
        // 同一路径两轮编辑：首条 before 与末条 after 决定净变化。
        snapshot({
          id: 'c-1',
          path: 'src/a.txt',
          existedBefore: true,
          before: 'one\n',
          after: 'two\n',
          state: 'committed',
        });
        snapshot({
          id: 'c-2',
          path: 'src/a.txt',
          existedBefore: true,
          before: 'two\n',
          after: 'two\nthree\n',
          state: 'committed',
        });
        snapshot({
          id: 'c-3',
          path: 'src/new.txt',
          existedBefore: false,
          before: null,
          after: 'hello\n',
          state: 'committed',
        });
        // 改完又改回原内容：不列出。
        snapshot({
          id: 'c-4',
          path: 'src/same.txt',
          existedBefore: true,
          before: 'same\n',
          after: 'x\n',
          state: 'committed',
        });
        snapshot({
          id: 'c-5',
          path: 'src/same.txt',
          existedBefore: true,
          before: 'x\n',
          after: 'same\n',
          state: 'committed',
        });
        // intent 状态：整卡 unknown。
        snapshot({
          id: 'c-6',
          path: 'src/pending.txt',
          existedBefore: true,
          before: 'p\n',
          after: 'q\n',
          state: 'intent',
        });
        // abandoned 快照不参与聚合。
        snapshot({
          id: 'c-7',
          path: 'src/gone.txt',
          existedBefore: true,
          before: 'g\n',
          after: 'h\n',
          state: 'abandoned',
        });
        // 改动前内容超限：没有 before blob，列出但不可撤销、无行数。
        snapshot({
          id: 'c-8',
          path: 'src/big.txt',
          existedBefore: true,
          before: null,
          beforeSha: sha('超限内容'),
          after: 'small\n',
          state: 'committed',
        });
      });

      const card = await database.store.queryFileChangeCard(cardInput);
      assert.equal(card.status, 'unknown');
      assert.deepEqual(
        card.files.map((file) => file.path),
        ['src/a.txt', 'src/big.txt', 'src/new.txt', 'src/pending.txt'],
      );
      assert.equal(card.total, 4);
      // 合计按文件逐个累加：a +2/−1、new +1、pending +1/−1；big 无行数不计。
      assert.equal(card.netAdded, 4);
      assert.equal(card.netDeleted, 2);
      assert.equal(card.diffMissing, 1);

      const [edited, oversized, created, pending] = card.files;
      assert.deepEqual(
        [edited?.netAdded, edited?.netDeleted, edited?.availability, edited?.reason],
        [2, 1, 'available', null],
      );
      assert.deepEqual(
        [created?.existedBefore, created?.netAdded, created?.netDeleted],
        [false, 1, 0],
      );
      assert.deepEqual(
        [oversized?.availability, oversized?.diffAvailability, oversized?.netAdded],
        ['not_undoable', 'unavailable', null],
      );
      assert.equal(oversized?.reason, 'rollback-unavailable');
      assert.equal(pending?.availability, 'unknown');
      assert.equal(pending?.reason, 'state-unknown');

      const diff = await database.store.queryFileChangeDiff({ ...cardInput, path: 'src/a.txt' });
      assert.equal(diff.status, 'ready');
      assert.equal(diff.truncated, false);
      assert.deepEqual([diff.netAdded, diff.netDeleted], [2, 1]);
      assert.deepEqual(diff.hunks[0]?.lines, ['-one', '+two', '+three']);
      const newDiff = await database.store.queryFileChangeDiff({
        ...cardInput,
        path: 'src/new.txt',
      });
      assert.deepEqual(newDiff.hunks[0]?.lines, ['+hello']);
      for (const [path, reason] of [
        ['src/big.txt', 'before-missing'],
        ['src/pending.txt', 'state-unknown'],
        ['src/gone.txt', 'file-missing'],
        ['../../outside.txt', 'file-missing'],
      ]) {
        const unavailable = await database.store.queryFileChangeDiff({ ...cardInput, path: path! });
        assert.equal(unavailable.status, 'unavailable');
        assert.equal(unavailable.reason, reason);
        assert.deepEqual(unavailable.hunks, []);
      }
      const wrongSession = await database.store.queryFileChangeDiff({
        ...cardInput,
        sessionId: 'another-session',
        path: 'src/a.txt',
      });
      assert.equal(wrongSession.reason, 'run-missing');

      // total 与合计覆盖全部文件，offset/limit 只截断列表。
      const page = await database.store.queryFileChangeCard({ ...cardInput, offset: 1, limit: 2 });
      assert.deepEqual(
        page.files.map((file) => file.path),
        ['src/big.txt', 'src/new.txt'],
      );
      assert.equal(page.total, 4);
      assert.equal(page.netAdded, 4);
      assert.equal(page.netDeleted, 2);

      // 该轮有 applied 撤销，但仍含未落定的 c-6：未知优先，不能显示为已撤销。
      inspect(databasePath, (db) => {
        db.prepare(
          "INSERT INTO file_change_rewinds(rewind_id,session_id,run_id,status,plan_json,created_at,finished_at) VALUES('rewind-1','session','run-1','applied','{}',1002,1003)",
        ).run();
      });
      const reverted = await database.store.queryFileChangeCard(cardInput);
      assert.equal(reverted.status, 'unknown');
      assert.equal(reverted.rewindId, 'rewind-1');
      // 未落定写入收敛后，卡片才允许显示已撤销。
      inspect(databasePath, (db) =>
        db
          .prepare(
            "UPDATE file_change_snapshots SET state = 'committed', committed_at = 1001 WHERE change_id = 'c-6'",
          )
          .run(),
      );
      assert.equal((await database.store.queryFileChangeCard(cardInput)).status, 'reverted');
    } finally {
      database.close();
    }
    // 重启后同一轮卡片可重建，行数不变。
    const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const card = await reopened.store.queryFileChangeCard({
        sessionId: 'session',
        runId: 'run-1',
      });
      assert.equal(card.total, 4);
      assert.equal(card.netAdded, 4);
      assert.equal(card.netDeleted, 2);
      assert.equal(card.status, 'reverted');
      // 重启后仍显示该轮持久快照，不受磁盘后来修改、撤销状态影响。
      const diff = await reopened.store.queryFileChangeDiff({
        sessionId: 'session',
        runId: 'run-1',
        path: 'src/a.txt',
      });
      assert.equal(diff.status, 'ready');
      assert.deepEqual(diff.hunks[0]?.lines, ['-one', '+two', '+three']);
    } finally {
      reopened.close();
    }
  }));

test('审查入口：按持久轮次选最新非空改动，跳过空轮次且跨会话隔离', async () =>
  temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '审查' });
      store.createSession({ sessionId: 'other', title: '其他会话' });
      const latest = () => store.queryLatestFileChangeCard({ sessionId: 'session' });
      assert.equal(await latest(), null);
      assert.equal(await store.queryLatestFileChangeCard({ sessionId: 'missing' }), null);
      const addRun = async (
        index: number,
        after: string | null,
        state: 'committed' | 'abandoned' = 'committed',
        sessionId = 'session',
      ) => {
        const run = runInput(index);
        store.beginRun({ ...run, sessionId });
        if (after !== null) {
          await store.beginModelStep({ runId: run.runId, stepId: `step-${index}`, ordinal: 0 });
          inspect(databasePath, (db) =>
            db
              .prepare(
                `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
                 VALUES(?,?,?,?,?,?,0,'Edit','cancelled',1000,1000)`,
              )
              .run(
                `execution-${index}`,
                run.runId,
                `step-${index}`,
                `call-${index}`,
                run.outputMessageId,
                `part-${index}`,
              ),
          );
          const { changeId } = await store.beginFileChange({
            sessionId,
            runId: run.runId,
            messageId: run.outputMessageId,
            executionId: `execution-${index}`,
            stepId: `step-${index}`,
            workspaceRoot: '/workspace',
            path: `${index}.txt`,
            absolutePath: `/workspace/${index}.txt`,
            existedBefore: true,
            beforeContent: 'before\n',
            beforeRevision: createHash('sha256').update('before\n').digest('hex'),
            afterContent: after,
            writeAdded: 1,
            writeDeleted: 1,
          });
          if (state === 'abandoned') await store.abandonFileChange(changeId);
          else await store.settleFileChange({ changeId, state });
        }
        store.finishRun({ runId: run.runId, revision: 1, content: '', status: 'completed' });
      };
      await addRun(1, 'first\n');
      await addRun(2, null);
      assert.equal(store.listMessages({ sessionId: 'session', limit: 1 }).items[0]?.runId, 'run-2');
      assert.equal((await latest())?.runId, 'run-1');
      await addRun(3, 'before\n');
      await addRun(4, 'abandoned\n', 'abandoned');
      assert.equal((await latest())?.runId, 'run-1');
      await addRun(5, 'latest\n');
      await addRun(6, 'other session\n', 'committed', 'other');
      inspect(databasePath, (db) => {
        db.prepare("UPDATE runs SET started_at=1 WHERE run_id='run-5'").run();
        db.prepare("UPDATE file_change_snapshots SET created_at=1 WHERE run_id='run-5'").run();
      });
      const card = await latest();
      assert.equal(card?.runId, 'run-5');
      assert.deepEqual(
        card?.files.map((file) => file.path),
        ['5.txt'],
      );
      assert.equal((await store.queryLatestFileChangeCard({ sessionId: 'other' }))?.runId, 'run-6');
    } finally {
      database.close();
    }
    const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      assert.equal(
        (await reopened.store.queryLatestFileChangeCard({ sessionId: 'session' }))?.runId,
        'run-5',
      );
    } finally {
      reopened.close();
    }
  }));

test('文件改动差异：展示预算保留完整行数，丢失快照显式不可用', async () =>
  temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '差异预算' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      inspect(databasePath, (db) => {
        for (const id of ['lines', 'bytes'])
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, 'run-1', 'step-1', ?, 'assistant-1', ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(`execution-${id}`, `call-${id}`, `part-${id}`);
      });
      const begin = async (id: string, before: string, after: string) => {
        const snapshot = await store.beginFileChange({
          sessionId: 'session',
          runId: 'run-1',
          messageId: 'assistant-1',
          stepId: 'step-1',
          executionId: `execution-${id}`,
          workspaceRoot: '/workspace',
          path: `${id}.txt`,
          absolutePath: `/workspace/${id}.txt`,
          existedBefore: true,
          beforeContent: before,
          beforeRevision: createHash('sha256').update(before).digest('hex'),
          afterContent: after,
          writeAdded: 0,
          writeDeleted: 0,
        });
        await store.settleFileChange({ changeId: snapshot.changeId, state: 'committed' });
        return snapshot.changeId;
      };
      await begin('lines', '', '一行\n'.repeat(FILE_CHANGE_DIFF_MAX_LINES + 1));
      const lineDiff = await store.queryFileChangeDiff({
        sessionId: 'session',
        runId: 'run-1',
        path: 'lines.txt',
      });
      assert.equal(lineDiff.status, 'ready');
      assert.equal(lineDiff.truncated, true);
      assert.equal(lineDiff.netAdded, FILE_CHANGE_DIFF_MAX_LINES + 1);
      assert.equal(
        lineDiff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0),
        FILE_CHANGE_DIFF_MAX_LINES,
      );

      const bytesId = await begin('bytes', '甲'.repeat(50_000), '乙'.repeat(50_000));
      const bytesRequest = { sessionId: 'session', runId: 'run-1', path: 'bytes.txt' };
      const byteDiff = await store.queryFileChangeDiff(bytesRequest);
      assert.equal(byteDiff.status, 'ready');
      assert.equal(byteDiff.truncated, true);
      assert.deepEqual([byteDiff.netAdded, byteDiff.netDeleted], [1, 1]);
      assert.ok(
        byteDiff.hunks.reduce(
          (sum, hunk) => sum + hunk.lines.reduce((size, line) => size + Buffer.byteLength(line), 0),
          0,
        ) <= FILE_CHANGE_DIFF_MAX_BYTES,
      );
      inspect(databasePath, (db) =>
        db
          .prepare('UPDATE file_change_snapshots SET after_blob = NULL WHERE change_id = ?')
          .run(bytesId),
      );
      const missing = await store.queryFileChangeDiff(bytesRequest);
      assert.equal(missing.status, 'unavailable');
      assert.equal(missing.reason, 'after-missing');
      assert.deepEqual(missing.hunks, []);
      assert.equal(missing.netAdded, null);
    } finally {
      database.close();
    }
  }));

test('文件改动卡片：同路径未落定快照不被改回原样过滤，与撤销预览判定一致', async () =>
  temporary(async (_directory, databasePath) => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '卡片一致' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      inspect(databasePath, (db) => {
        for (const id of ['1', '2'])
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, 'run-1', 'step-1', ?, 'assistant-1', ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(`execution-${id}`, `call-${id}`, `part-${id}`);
      });
      const base = {
        sessionId: 'session',
        runId: 'run-1',
        messageId: 'assistant-1',
        stepId: 'step-1',
        workspaceRoot: '/workspace',
        path: 'src/a.txt',
        absolutePath: '/workspace/src/a.txt',
        existedBefore: true,
        writeAdded: 1,
        writeDeleted: 1,
      };
      const first = await store.beginFileChange({
        ...base,
        executionId: 'execution-1',
        beforeContent: 'one\n',
        beforeRevision: sha('one\n'),
        afterContent: 'two\n',
      });
      await store.settleFileChange({ changeId: first.changeId, state: 'committed' });
      const second = await store.beginFileChange({
        ...base,
        executionId: 'execution-2',
        beforeContent: 'two\n',
        beforeRevision: sha('two\n'),
        afterContent: 'one\n',
      });

      // 末条快照尚未落定：卡片必须列出该文件，不能按「改回原样」过滤掉。
      const card = await store.queryFileChangeCard({ sessionId: 'session', runId: 'run-1' });
      assert.equal(card.total, 1);
      assert.equal(card.files[0]?.path, 'src/a.txt');
      assert.equal(card.files[0]?.availability, 'unknown');
      assert.equal(card.status, 'unknown');

      await store.settleFileChange({ changeId: second.changeId, state: 'committed' });
      // 全部落定且内容回到本轮开始前，卡片才为空。
      const settled = await store.queryFileChangeCard({ sessionId: 'session', runId: 'run-1' });
      assert.equal(settled.total, 0);
    } finally {
      database.close();
    }
  }));

test('文件改动卡片：撤销成功与未知写入并存时整卡保持 unknown', async () =>
  temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '未知优先' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      inspect(databasePath, (db) => {
        for (const id of ['1', '2'])
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, 'run-1', 'step-1', ?, 'assistant-1', ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(`execution-${id}`, `call-${id}`, `part-${id}`);
      });
      const base = {
        sessionId: 'session',
        runId: 'run-1',
        messageId: 'assistant-1',
        stepId: 'step-1',
        workspaceRoot: '/workspace',
        existedBefore: false,
        writeAdded: 1,
        writeDeleted: 0,
      };
      const written = await store.beginFileChange({
        ...base,
        executionId: 'execution-1',
        path: 'src/a.txt',
        absolutePath: '/workspace/src/a.txt',
        beforeContent: null,
        beforeRevision: null,
        afterContent: 'a\n',
      });
      await store.settleFileChange({ changeId: written.changeId, state: 'committed' });
      await store.beginFileChange({
        ...base,
        executionId: 'execution-2',
        path: 'src/b.txt',
        absolutePath: '/workspace/src/b.txt',
        beforeContent: null,
        beforeRevision: null,
        afterContent: 'b\n',
      });
      inspect(databasePath, (db) =>
        db
          .prepare(
            "INSERT INTO file_change_rewinds(rewind_id,session_id,run_id,status,plan_json,created_at,finished_at) VALUES('rewind-1','session','run-1','applied','{}',1002,1003)",
          )
          .run(),
      );

      const card = await store.queryFileChangeCard({ sessionId: 'session', runId: 'run-1' });
      // 同轮已有 applied 撤销，但仍存在未落定写入：未知优先，不能显示为已撤销。
      assert.equal(card.status, 'unknown');
      assert.equal(card.total, 2);
    } finally {
      database.close();
    }
  }));

test('文件改动卡片：改动后内容超限的文件与预览同判不可撤销', async () =>
  temporary(async (_directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: 'journal 上限' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      inspect(databasePath, (db) =>
        db
          .prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES('execution-1','run-1','step-1','call-1','assistant-1','part-1',0,'Edit','cancelled',1000,1000)`,
          )
          .run(),
      );
      const written = await store.beginFileChange({
        sessionId: 'session',
        runId: 'run-1',
        messageId: 'assistant-1',
        stepId: 'step-1',
        executionId: 'execution-1',
        workspaceRoot: '/workspace',
        path: 'src/big.txt',
        absolutePath: '/workspace/src/big.txt',
        existedBefore: false,
        beforeContent: null,
        beforeRevision: null,
        afterContent: 'big\n',
        writeAdded: 1,
        writeDeleted: 0,
      });
      await store.settleFileChange({ changeId: written.changeId, state: 'committed' });
      // 超限快照没有 after blob，撤销前的磁盘内容无法写进 journal。
      inspect(databasePath, (db) =>
        db
          .prepare('UPDATE file_change_snapshots SET after_blob = NULL WHERE change_id = ?')
          .run(written.changeId),
      );

      const card = await store.queryFileChangeCard({ sessionId: 'session', runId: 'run-1' });
      assert.equal(card.status, 'not_undoable');
      assert.equal(card.files[0]?.availability, 'not_undoable');
      assert.equal(card.files[0]?.reason, 'rollback-unavailable');
    } finally {
      database.close();
    }
  }));

test('文件改动撤销：计划事务、journal 落库、状态机与启动收敛', async () =>
  temporary(async (_directory, databasePath) => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '撤销记录' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      store.finishRun({ runId: 'run-1', revision: 1, content: '完成 1', status: 'completed' });
      store.beginRun(runInput(2));
      await store.beginModelStep({ runId: 'run-2', stepId: 'step-2', ordinal: 0 });
      store.finishRun({ runId: 'run-2', revision: 1, content: '完成 2', status: 'completed' });
      inspect(databasePath, (db) => {
        const snapshot = (input: {
          id: string;
          runId: string;
          messageId: string;
          path: string;
        }) => {
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, ?, ?, ?, ?, ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(
            `execution-${input.id}`,
            input.runId,
            input.runId === 'run-1' ? 'step-1' : 'step-2',
            `call-${input.id}`,
            input.messageId,
            `part-${input.id}`,
          );
          db.prepare(
            `INSERT INTO file_content_blobs(sha256,content,size_bytes,ref_count,created_at) VALUES(?,?,?,1,?) ON CONFLICT(sha256) DO UPDATE SET ref_count = ref_count + 1`,
          ).run(sha('after\n'), Buffer.from('after\n'), 6, 1000);
          db.prepare(
            `INSERT INTO file_change_snapshots(change_id,session_id,run_id,message_id,execution_id,workspace_root,path,absolute_path,existed_before,before_sha,after_sha,before_blob,after_blob,write_added,write_deleted,state,created_at,committed_at)
             VALUES(?, 'session', ?, ?, ?, '/workspace', ?, ?, 0, NULL, ?, NULL, ?, 0, 0, 'committed', 1000, 1001)`,
          ).run(
            input.id,
            input.runId,
            input.messageId,
            `execution-${input.id}`,
            input.path,
            `/workspace/${input.path}`,
            sha('after\n'),
            sha('after\n'),
          );
        };
        snapshot({ id: 'c-1', runId: 'run-1', messageId: 'assistant-1', path: 'src/a.txt' });
        snapshot({ id: 'c-2', runId: 'run-2', messageId: 'assistant-2', path: 'src/b.txt' });
      });

      const plan = [{ changeId: 'c-1', action: 'delete' as const, expectedSha: sha('after\n') }];
      assert.equal(
        await store.beginFileChangeRewind({
          rewindId: 'rewind-1',
          sessionId: 'session',
          runId: 'run-1',
          plan,
        }),
        true,
      );
      // 同一 rewindId 幂等返回 false，不重复插计划。
      assert.equal(
        await store.beginFileChangeRewind({
          rewindId: 'rewind-1',
          sessionId: 'session',
          runId: 'run-1',
          plan,
        }),
        false,
      );
      // 同一 run 已有活动撤销时拒绝第二份计划。
      assert.throws(
        () =>
          store.beginFileChangeRewind({
            rewindId: 'rewind-2',
            sessionId: 'session',
            runId: 'run-1',
            plan,
          }),
        (error: unknown) => failureOf(error).code === 'file-change-rewind-conflict',
      );
      const planned = await store.getFileChangeRewind({ rewindId: 'rewind-1' });
      assert.ok(planned);
      assert.deepEqual(
        { ...planned, createdAt: 0 },
        {
          rewindId: 'rewind-1',
          sessionId: 'session',
          runId: 'run-1',
          status: 'pending',
          reason: null,
          createdAt: 0,
          finishedAt: null,
          items: [
            {
              changeId: 'c-1',
              path: 'src/a.txt',
              absolutePath: '/workspace/src/a.txt',
              action: 'delete',
              expectedSha: sha('after\n'),
              beforeSha: null,
              afterSha: sha('after\n'),
              journalSha: null,
              journalBlob: null,
              result: 'pending',
            },
          ],
        },
      );

      await store.recordFileChangeRewindJournal({
        rewindId: 'rewind-1',
        changeId: 'c-1',
        content: 'current\n',
      });
      const withJournal = await store.getFileChangeRewind({ rewindId: 'rewind-1' });
      assert.equal(withJournal?.items[0]?.journalSha, sha('current\n'));
      // 重复记录 journal 不重复占用 blob 引用。
      await store.recordFileChangeRewindJournal({
        rewindId: 'rewind-1',
        changeId: 'c-1',
        content: 'current\n',
      });
      inspect(databasePath, (db) =>
        assert.equal(
          Number(
            db
              .prepare('SELECT ref_count AS n FROM file_content_blobs WHERE sha256 = ?')
              .get(sha('current\n'))['n'],
          ),
          1,
        ),
      );
      assert.equal(await store.readFileChangeBlob({ sha: sha('current\n') }), 'current\n');

      await store.settleFileChangeRewindItem({
        rewindId: 'rewind-1',
        changeId: 'c-1',
        result: 'deleted',
      });
      // 补偿回滚：已成功项只能收敛为 skipped/unknown，其它终态改写被拒绝。
      await store.settleFileChangeRewindItem({
        rewindId: 'rewind-1',
        changeId: 'c-1',
        result: 'skipped',
      });
      await store.settleFileChangeRewindItem({
        rewindId: 'rewind-1',
        changeId: 'c-1',
        result: 'restored',
      });
      assert.equal(
        (await store.getFileChangeRewind({ rewindId: 'rewind-1' }))?.items[0]?.result,
        'skipped',
      );
      // 已收敛的条目不允许再补 journal。
      assert.throws(
        () =>
          store.recordFileChangeRewindJournal({
            rewindId: 'rewind-1',
            changeId: 'c-1',
            content: 'late\n',
          }),
        (error: unknown) => failureOf(error).code === 'file-change-rewind-item-settled',
      );
      await store.settleFileChangeRewind({ rewindId: 'rewind-1', status: 'applied', reason: null });
      // 终态不可回退：再次收敛保持第一次的结果。
      await store.settleFileChangeRewind({
        rewindId: 'rewind-1',
        status: 'failed',
        reason: 'late',
      });
      const applied = await store.getFileChangeRewind({ rewindId: 'rewind-1' });
      assert.equal(applied?.status, 'applied');
      assert.equal(applied?.reason, null);
      assert.equal(applied?.items[0]?.result, 'skipped');
      assert.ok((applied?.finishedAt ?? 0) > 0);

      // 另一轮处于 pending 的撤销在启动维护时收敛为 unknown，不自动重放。
      assert.equal(
        await store.beginFileChangeRewind({
          rewindId: 'rewind-pending',
          sessionId: 'session',
          runId: 'run-2',
          plan: [{ changeId: 'c-2', action: 'delete', expectedSha: sha('after\n') }],
        }),
        true,
      );
      await store.maintainFileChanges();
      const pending = await store.getFileChangeRewind({ rewindId: 'rewind-pending' });
      assert.equal(pending?.status, 'unknown');
      assert.equal(pending?.items[0]?.result, 'unknown');
    } finally {
      database.close();
    }
  }));

test('文件改动：同一批快照的卡片与撤销预览逐文件一致', async () =>
  temporary(async (directory, databasePath) => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const workspace = join(directory, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    const root = await realpath(workspace);
    const absolute = (name: string) => join(root, 'src', name);
    await writeFile(absolute('a.txt'), 'a-after\n');
    await writeFile(absolute('big.txt'), 'big\n');
    await writeFile(absolute('pending.txt'), 'p\n');

    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      const { store } = database;
      store.createSession({ sessionId: 'session', title: '契约一致' });
      store.beginRun(runInput());
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      store.finishRun({ runId: 'run-1', revision: 1, content: '完成', status: 'completed' });
      inspect(databasePath, (db) => {
        for (const id of ['1', '2', '3'])
          db.prepare(
            `INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
             VALUES(?, 'run-1', 'step-1', ?, 'assistant-1', ?, 0, 'Edit', 'cancelled', 1000, 1000)`,
          ).run(`execution-${id}`, `call-${id}`, `part-${id}`);
      });
      const base = {
        sessionId: 'session',
        runId: 'run-1',
        messageId: 'assistant-1',
        stepId: 'step-1',
        workspaceRoot: root,
        writeAdded: 1,
        writeDeleted: 1,
      };
      const edited = await store.beginFileChange({
        ...base,
        executionId: 'execution-1',
        path: 'src/a.txt',
        absolutePath: absolute('a.txt'),
        existedBefore: true,
        beforeContent: 'a-before\n',
        beforeRevision: sha('a-before\n'),
        afterContent: 'a-after\n',
      });
      await store.settleFileChange({ changeId: edited.changeId, state: 'committed' });
      const created = await store.beginFileChange({
        ...base,
        executionId: 'execution-2',
        path: 'src/big.txt',
        absolutePath: absolute('big.txt'),
        existedBefore: false,
        beforeContent: null,
        beforeRevision: null,
        afterContent: 'big\n',
      });
      await store.settleFileChange({ changeId: created.changeId, state: 'committed' });
      await store.beginFileChange({
        ...base,
        executionId: 'execution-3',
        path: 'src/pending.txt',
        absolutePath: absolute('pending.txt'),
        existedBefore: false,
        beforeContent: null,
        beforeRevision: null,
        afterContent: 'p\n',
      });
      // 模拟 after blob 因内容超限或预算驱逐而不存在。
      inspect(databasePath, (db) =>
        db
          .prepare('UPDATE file_change_snapshots SET after_blob = NULL WHERE change_id = ?')
          .run(created.changeId),
      );

      const service = createFileChangeRewindService({
        paths: createWorkspacePaths(),
        store: asFileChangeStore(store),
        files: createFileMutationStore(),
        recorder: {
          async reconcileRun() {
            return { settled: 0 };
          },
          isReconciled: () => true,
        },
      });
      const preview = await service.preview({ sessionId: 'session', runId: 'run-1' });
      const card = await store.queryFileChangeCard({ sessionId: 'session', runId: 'run-1' });

      // 卡片只做静态判据；运行时原因（链断裂、路径变化、文件缺失、外部修改）卡片无从判断。
      const staticReasons = new Map<string, [string, string]>([
        ['state_unknown', ['unknown', 'state-unknown']],
        ['rollback_unavailable', ['not_undoable', 'rollback-unavailable']],
      ]);
      const assertConsistent = (nextCard: FileChangeCard, nextPreview: FileChangePreview) => {
        assert.equal(nextPreview.files.length, nextCard.files.length);
        for (const previewFile of nextPreview.files) {
          const cardFile = nextCard.files.find((file) => file.path === previewFile.path);
          assert.ok(cardFile, `卡片缺少 ${previewFile.path}`);
          if (previewFile.safe) {
            assert.equal(cardFile.availability, 'available');
            assert.equal(cardFile.reason, null);
            continue;
          }
          const expected = staticReasons.get(previewFile.reason ?? '');
          // 运行时原因只要求预览拒绝，不比对卡片原因码。
          if (!expected) continue;
          assert.equal(cardFile.availability, expected[0]);
          assert.equal(cardFile.reason, expected[1]);
        }
      };

      assert.equal(card.total, 3);
      assert.equal(card.status, 'unknown');
      assert.equal(preview.status, 'unknown');
      assert.equal(preview.canApply, false);
      assertConsistent(card, preview);

      // 去掉 intent 快照：整体状态应一致为 not_undoable。
      inspect(databasePath, (db) =>
        db.prepare("DELETE FROM file_change_snapshots WHERE execution_id = 'execution-3'").run(),
      );
      const cardWithoutPending = await store.queryFileChangeCard({
        sessionId: 'session',
        runId: 'run-1',
      });
      const previewWithoutPending = await service.preview({ sessionId: 'session', runId: 'run-1' });
      assert.equal(cardWithoutPending.status, 'not_undoable');
      assert.equal(previewWithoutPending.status, 'not_undoable');
      assert.equal(cardWithoutPending.total, 2);
      assert.equal(previewWithoutPending.canApply, false);
      assertConsistent(cardWithoutPending, previewWithoutPending);
    } finally {
      database.close();
    }
  }));

test('会话摘要在提示截断前折叠，复用会话和重启均保留消息原文', async () => {
  await temporary(async (_directory, databasePath) => {
    let database = await openDatabase({ databasePath, migrationsDirectory: resources });
    const raw = serializePluginPrompt({ label: '试卷', content: '完整出卷要求'.repeat(80) })!;
    try {
      database.store.createSession({ sessionId: 'session', title: '试卷' });
      for (const index of [1, 2]) {
        const content = `${raw}\n第${index}次要求`;
        database.store.beginRun({ ...runInput(index), content });
        assert.equal(database.store.getSession('session')?.preview, `试卷\n第${index}次要求`);
        assert.equal(database.store.getMessage(`user-${index}`)?.content, content);
        assert.equal(
          database.store
            .listMessages({ sessionId: 'session' })
            .items.find((m) => m.messageId === `user-${index}`)?.preview,
          content.slice(0, 160),
        );
        if (index === 1)
          database.store.finishRun({
            runId: 'run-1',
            revision: 1,
            content: '完成',
            status: 'completed',
          });
      }
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      assert.equal(database.store.getSession('session')?.preview, '试卷\n第2次要求');
      assert.equal(database.store.getMessage('user-2')?.content, `${raw}\n第2次要求`);
    } finally {
      database.close();
    }
  });
});
