import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import { openDatabase } from '../out/storage/infrastructure/database/open-database.js';
import { restoreDatabase } from '../out/storage/infrastructure/database/restore-database.js';
import { createDatabaseClient } from '../out/storage/infrastructure/database/client.js';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const resources = join(project, 'src/infrastructure/database/migrations');
const workerPath = join(project, 'out/storage/infrastructure/database/worker.js');
const runInput = (index = 1) => ({
  sessionId: 'session',
  runId: `run-${index}`,
  requestKey: `request-${index}`,
  inputMessageId: `user-${index}`,
  outputMessageId: `assistant-${index}`,
  content: `用户输入 ${index}`,
  modelRef: 'test/model',
});

async function temporary(action) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-database-'));
  try {
    await action(directory, join(directory, 'limea.sqlite'));
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-database-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function inspect(path, action) {
  const db = new DatabaseSync(path);
  try {
    return action(db);
  } finally {
    db.close();
  }
}

async function migrationFixture(directory, extras = []) {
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
      const finish = { runId: run.runId, revision: 2, content: '完整回答', status: 'completed' };
      const completed = store.finishRun(finish);
      assert.deepEqual(store.finishRun(finish), completed);
      assert.throws(() => store.finishRun({ ...finish, status: 'cancelled' }), /终态/);
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory: resources });
      assert.equal(database.store.getMessage('assistant-1').content, '完整回答');
      assert.equal(database.store.getRun('run-1').status, 'completed');
      const page = database.store.listMessages({ sessionId: 'session' });
      assert.deepEqual(
        page.items.map((item) => item.sequence),
        [1, 2],
      );
      assert.ok(page.items.every((item) => !('content' in item)));
      inspect(databasePath, (db) =>
        assert.equal(db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n, 1),
      );
    } finally {
      database.close();
    }
  });
});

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
      assert.equal(store.getMessage('user-66').sequence, 131);
      store.finishRun({ runId: 'run-66', revision: 1, content: '', status: 'cancelled' });
      const seen = new Set();
      let before;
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
      assert.equal(store.getRun('run-2').status, 'cancelled');
      assert.equal(store.getRun('run-3').status, 'failed');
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
      const second = await client.store.listSessions({ limit: 70, before: first.nextCursor });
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
      assert.equal(database.store.getRun('run-1').status, 'running');
      assert.equal(database.store.getMessage('assistant-1').content, '上一版输出');
      assert.equal(database.store.getMessage('assistant-1').revision, 1);
      assert.equal(database.store.getMessage('assistant-1').status, 'partial');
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
    const ready = new Promise((resolve) =>
      worker.on('message', (event) => {
        if (event.type === 'ready') resolve();
      }),
    );
    await ready;
    let sequence = 0;
    const request = (method, input) =>
      new Promise((resolve, reject) => {
        const id = ++sequence;
        const listener = (event) => {
          if (event.type !== 'reply' || event.id !== id) return;
          worker.off('message', listener);
          event.error ? reject(new Error(event.error.message)) : resolve(event.value);
        };
        worker.on('message', listener);
        worker.postMessage({ id, method, args: [input] });
      });
    try {
      await request('createSession', { sessionId: 'session', title: '异常恢复' });
      await request('beginRun', runInput());
      await request('saveOutput', { runId: 'run-1', revision: 1, content: '崩溃前已保存' });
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
      assert.equal((await client.store.getRun('run-1')).status, 'interrupted');
      assert.equal((await client.store.getRun('run-1')).errorCode, 'process-interrupted');
      assert.equal((await client.store.getMessage('assistant-1')).content, '崩溃前已保存');
      assert.equal((await client.store.getMessage('assistant-1')).status, 'interrupted');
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
      assert.equal(reopened.store.getRun('run-1').status, 'interrupted');
      assert.equal(reopened.store.getMessage('assistant-1').content, '仍需保留的输出');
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
      ['0002_note', "ALTER TABLE sessions ADD COLUMN note TEXT NOT NULL DEFAULT '';"],
      ['0003_backfill', "UPDATE sessions SET note = title || ' migrated';"],
    ]);
    database = await openDatabase({ databasePath, migrationsDirectory });
    database.close();
    inspect(databasePath, (db) => {
      assert.equal(db.prepare('SELECT note FROM sessions').get().note, '旧数据 migrated');
      assert.equal(db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n, 3);
    });
    const snapshots = await readdir(join(directory, 'backups'));
    assert.equal(snapshots.length, 1);
    inspect(join(directory, 'backups', snapshots[0]), (db) => {
      assert.equal(db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n, 1);
      assert.equal(db.prepare('SELECT title FROM sessions').get().title, '旧数据');
    });
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory: resources }),
      (error) => error.detail.migrationId === '0002_note',
    );
    const manifestFile = join(migrationsDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    const modified =
      (await readFile(join(migrationsDirectory, manifest[0].file), 'utf8')) + '\n-- 修改旧内容';
    await writeFile(join(migrationsDirectory, manifest[0].file), modified);
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => error.detail.code === 'migration-resource-changed',
    );
    manifest[0].sha256 = createHash('sha256').update(modified).digest('hex');
    await writeFile(manifestFile, JSON.stringify(manifest));
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => error.detail.code === 'migration-history-incompatible',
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
      const migrationsDirectory = await migrationFixture(directory, [['0002_failure', sql]]);
      if (ledgerFailure)
        inspect(databasePath, (db) =>
          db.exec(
            "CREATE TRIGGER reject_ledger BEFORE INSERT ON _limea_migrations BEGIN SELECT RAISE(ABORT, 'ledger rejected'); END;",
          ),
        );
      await assert.rejects(
        openDatabase({ databasePath, migrationsDirectory }),
        (error) =>
          error.detail.migrationId === '0002_failure' && error.detail.stage === 'migrating',
      );
      inspect(databasePath, (db) => {
        assert.equal(
          db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'rollback_probe'").get()
            .n,
          0,
        );
        assert.equal(db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n, 1);
      });
    });
  }
});

test('升级前备份失败会阻止迁移，旧结构和账本保持原状', async () => {
  await temporary(async (directory, databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    database.close();
    const migrationsDirectory = await migrationFixture(directory, [
      ['0002_backup_required', 'CREATE TABLE should_not_exist(value TEXT);'],
    ]);
    await writeFile(join(directory, 'backups'), '阻止创建备份目录');
    await assert.rejects(
      openDatabase({ databasePath, migrationsDirectory }),
      (error) => error.detail.stage === 'backing-up',
    );
    inspect(databasePath, (db) => {
      assert.equal(db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n, 1);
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
      ['0002_once', 'CREATE TABLE applied_once(value TEXT);'],
    ]);
    const blocker = new DatabaseSync(databasePath);
    blocker.exec('BEGIN IMMEDIATE');
    const waiting = Promise.withResolvers();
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
        1,
      );
      blocker.exec('ROLLBACK');
      await Promise.all([first.ready, second.ready]);
      assert.equal(
        inspect(
          databasePath,
          (db) => db.prepare('SELECT count(*) AS n FROM _limea_migrations').get().n,
        ),
        2,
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
        ['0002_title', "UPDATE sessions SET title = title || '升级';"],
      ]);
      const child = spawn(
        process.execPath,
        [
          join(project, 'tests/fixtures/database-migration-exit.mjs'),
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
        assert.equal(reopened.store.getSession('session').title, '旧标题升级');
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
      const phases = [];
      const client = createDatabaseClient({
        workerPath,
        databasePath,
        migrationsDirectory: resources,
        onProgress: (value) => phases.push(value.phase),
      });
      try {
        await assert.rejects(client.ready, (error) => error.detail.stage === 'waiting-for-lock');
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
      assert.equal(reopened.store.getMessage('assistant-1').content, '完整结果');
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
