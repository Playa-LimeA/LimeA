import assert from 'node:assert/strict';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { backup, DatabaseSync } from 'node:sqlite';
import { parentPort, threadId, workerData } from 'node:worker_threads';
import type { Reply, Request } from './contracts.mts';

const port = parentPort;
if (!port) throw new Error('驱动验证必须在工作线程运行');
const options = workerData as { databasePath: string; directory: string };
// 只有工作线程持有连接；数据库放在可写数据目录，脚本可以放入 ASAR。
const database = new DatabaseSync(options.databasePath, { timeout: 250 });
database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
// 这是验证用的表与版本，后续产品仓储从自己的初始迁移开始。
if (database.prepare('PRAGMA user_version').get()?.user_version === 0) {
  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE probe_records (id INTEGER PRIMARY KEY, body TEXT NOT NULL UNIQUE, payload BLOB) STRICT;
    CREATE TABLE probe_links (id INTEGER PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES probe_records(id)) STRICT;
    PRAGMA user_version = 1;
    COMMIT;
  `);
}

function inspect() {
  return {
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    sqlite: database.prepare('SELECT sqlite_version() AS version').get()?.version,
    threadId,
    journalMode: database.prepare('PRAGMA journal_mode').get()?.journal_mode,
    synchronous: database.prepare('PRAGMA synchronous').get()?.synchronous,
    foreignKeys: database.prepare('PRAGMA foreign_keys').get()?.foreign_keys,
    busyTimeout: database.prepare('PRAGMA busy_timeout').get()?.timeout,
    userVersion: database.prepare('PRAGMA user_version').get()?.user_version,
    count: database.prepare('SELECT COUNT(*) AS count FROM probe_records').get()?.count,
    uncommitted: database
      .prepare('SELECT COUNT(*) AS count FROM probe_records WHERE id = 999999')
      .get()?.count,
    integrity: database.prepare('PRAGMA integrity_check').get()?.integrity_check,
  };
}

async function validate() {
  const started = performance.now();
  const before = process.memoryUsage();
  const insert = database.prepare('INSERT INTO probe_records (id, body, payload) VALUES (?, ?, ?)');
  const text = "中文🌱'; DROP TABLE probe_records; --";
  insert.run(1, text, new Uint8Array([0, 1, 255]));
  const row = database.prepare('SELECT body, payload FROM probe_records WHERE id = ?').get(1);
  assert.equal(row?.body, text);
  assert.deepEqual(row?.payload, new Uint8Array([0, 1, 255]));
  assert.throws(() => database.prepare('INSERT INTO probe_links VALUES (?, ?)').run(1, 404));
  database.prepare('INSERT INTO probe_links VALUES (?, ?)').run(1, 1);

  // 第二次插入违反唯一约束，整个事务撤销，之前提交的事实仍保留。
  database.exec('BEGIN IMMEDIATE');
  try {
    insert.run(2, '应回滚', null);
    insert.run(3, text, null);
    assert.fail('约束失败应该抛错');
  } catch (error) {
    database.exec('ROLLBACK');
    assert.ok(error instanceof Error);
    assert.match(error.message, /UNIQUE/);
  }
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM probe_records').get()?.count, 1);

  // 迁移失败时，新增列和版本号要一起回滚。
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(
      'ALTER TABLE probe_records ADD COLUMN failed_migration TEXT; PRAGMA user_version = 2;',
    );
    assert.throws(
      () => database.exec('INSERT INTO missing_probe_table VALUES (1)'),
      /no such table/,
    );
  } finally {
    database.exec('ROLLBACK');
  }
  assert.equal(database.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.ok(
    !database
      .prepare('PRAGMA table_info(probe_records)')
      .all()
      .some((column) => column.name === 'failed_migration'),
  );

  const reader = new DatabaseSync(options.databasePath, { readOnly: true });
  try {
    database.exec('BEGIN IMMEDIATE');
    insert.run(2, 'WAL 提交前不可见', null);
    assert.equal(reader.prepare('SELECT COUNT(*) AS count FROM probe_records').get()?.count, 1);
    database.exec('COMMIT');
    assert.equal(reader.prepare('SELECT COUNT(*) AS count FROM probe_records').get()?.count, 2);
  } finally {
    reader.close();
  }

  // 提交失败的写锁等待有上限；这个等待只阻塞数据库线程。
  const contender = new DatabaseSync(options.databasePath, { timeout: 30 });
  let lockWaitMs;
  database.exec('BEGIN IMMEDIATE');
  try {
    const lockStarted = performance.now();
    assert.throws(
      () => contender.prepare('INSERT INTO probe_records VALUES (?, ?, ?)').run(3, '锁冲突', null),
      /locked/,
    );
    lockWaitMs = performance.now() - lockStarted;
    assert.ok(lockWaitMs < 2_000);
  } finally {
    database.exec('ROLLBACK');
    contender.close();
  }

  database.exec('BEGIN IMMEDIATE');
  for (let id = 3; id <= 102; id += 1) insert.run(id, `分页-${id}`, null);
  insert.run(103, '大输出-'.repeat(200_000), null);
  database.exec('COMMIT');
  const page = database.prepare(
    'SELECT id, length(body) AS size FROM probe_records WHERE id > ? ORDER BY id LIMIT ?',
  );
  const seen: number[] = [];
  let cursor = 0;
  while (true) {
    const rows = page.all(cursor, 16);
    assert.ok(rows.length <= 16);
    if (!rows.length) break;
    for (const record of rows) seen.push(record.id as number);
    cursor = seen.at(-1)!;
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 103 }, (_, index) => index + 1),
  );
  const boundedPage = page.all(102, 16);
  assert.equal(boundedPage[0]?.size, 800_000);
  assert.ok(JSON.stringify(boundedPage).length < 100);
  const backupPath = join(options.directory, 'probe-backup.sqlite');
  await backup(database, backupPath);
  const restored = new DatabaseSync(backupPath, { readOnly: true });
  try {
    assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM probe_records').get()?.count, 103);
    assert.equal(restored.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  } finally {
    restored.close();
  }
  return {
    checks: [
      '参数绑定与中文/BLOB',
      '外键',
      '事务回滚',
      '迁移回滚',
      'WAL 可见性',
      '有限写锁等待',
      '有界分页',
      '备份读回',
    ],
    elapsedMs: performance.now() - started,
    lockWaitMs,
    heapDeltaBytes: process.memoryUsage().heapUsed - before.heapUsed,
    // RSS 是当前辅助进程的总量，不是线程专属内存，也不代表完整产品负载。
    rssBytes: process.memoryUsage().rss,
    state: inspect(),
  };
}

async function handle(request: Request): Promise<unknown> {
  switch (request.operation) {
    case 'inspect':
      return inspect();
    case 'validate':
      return validate();
    case 'append':
      return database
        .prepare('INSERT INTO probe_records VALUES (?, ?, ?)')
        .run(request.value!, `排队-${request.value}`, null);
    case 'slow': {
      const shared = new Int32Array(new SharedArrayBuffer(4));
      database.function('probe_pause', () => {
        port!.postMessage({ type: 'busy' });
        Atomics.wait(shared, 0, 0, 200);
        return 1;
      });
      return database.prepare('SELECT probe_pause() AS result').get();
    }
    case 'uncommitted':
      database.exec('BEGIN IMMEDIATE');
      database
        .prepare('INSERT INTO probe_records VALUES (?, ?, ?)')
        .run(999999, '未提交写入', null);
      return { readyToTerminate: true };
    case 'close':
      database.close();
      return { closed: true };
  }
}

// 备份等异步操作也排入同一顺序；关闭不会越过已经接受的写入。
let queue = Promise.resolve();
port.on('message', (request: Request) => {
  queue = queue.then(async () => {
    try {
      const value = await handle(request);
      port.postMessage({ id: request.id, value } satisfies Reply);
      if (request.operation === 'close') port.close();
    } catch {
      port.postMessage({ id: request.id, error: 'sqlite-probe-operation-failed' } satisfies Reply);
    }
  });
});
port.postMessage({ type: 'ready', state: inspect() });
