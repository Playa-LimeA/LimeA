import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
import { StorageError } from './errors.ts';
import type { DatabaseProgress, StorageFailure } from '../../shared/contracts/database.ts';
import type { DatabaseEvent, StoreMethod } from './protocol.ts';
import type { BeginRun, FinishRun } from '../../harness/ports/run-store.ts';
import type { ChatMessagePart, ChatMessagePartState } from '../../shared/contracts/chat.ts';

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
