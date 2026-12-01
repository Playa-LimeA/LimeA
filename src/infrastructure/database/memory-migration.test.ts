import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import test from 'node:test';
import { checkLedger, loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
const memoryId = '0081_memory',
  branchId = '0081_conversation_branches',
  sideId = '0082_side_chats';
const histories = {
  fresh: [],
  memory: migrations.filter((m) => m.id < '0081' || m.id === memoryId),
  branches: migrations.filter((m) => m.id <= branchId),
  // This historical branch ended at 0082, before later migrations could exist.
  side: migrations.filter((m) => m.id <= sideId && m.id !== memoryId),
};
const rows = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
function snapshotRows(db: DatabaseSync, table: string) {
  const values = rows(db, table);
  // Columns added by later migrations, with the values historical rows must receive.
  const added: Record<string, unknown> | null =
    table === 'sessions'
      ? // No project binding; old sessions are not offered an automatic title.
        { project_revision: null, auto_title_state: 'unavailable' }
      : table === 'runs'
        ? { project_roots: null }
        : null;
  if (!added) return values;
  return values.map((row) => ({ ...added, ...row }));
}
const snapshot = (db: DatabaseSync) =>
  Object.fromEntries(
    [
      'sessions',
      'runs',
      'messages',
      'memory_buckets',
      'memory_entries',
      'memory_sources',
      'conversation_branches',
      'side_chats',
    ]
      .filter((table) =>
        db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table),
      )
      .map((table) => [table, snapshotRows(db, table)]),
  );
const seed = async (db: DatabaseSync, history: typeof migrations) => {
  await migrateDatabase(
    db,
    history,
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  store.createSession({ sessionId: 'original', title: '保留原会话' });
  store.beginRun({
    sessionId: 'original',
    runId: 'original-run',
    requestKey: 'original-key',
    inputMessageId: 'original-in',
    outputMessageId: 'original-out',
    content: '原文不得回填',
  });
  store.finishRun({ runId: 'original-run', revision: 1, content: '旧回答', status: 'completed' });
  if (history.some((m) => m.id === memoryId)) {
    const bucket = store.ensureMemoryBucket({ kind: 'profile', scopeKey: 'global' });
    store.mutateMemory({
      op: 'add',
      requestKey: 'keep-memory',
      bucketId: bucket.bucketId,
      expectedVersion: bucket.version,
      text: '保留已有记忆',
    });
  }
  if (history.some((m) => m.id === branchId))
    store.createConversationBranch({
      sessionId: 'original',
      messageId: 'original-out',
      branchSessionId: 'old-branch',
      title: '保留分支',
    });
  if (history.some((m) => m.id === sideId))
    store.ensureSideChat({
      parentSessionId: 'original',
      sideSessionId: 'old-side',
      title: '保留侧聊',
    });
};

for (const [name, history] of Object.entries(histories)) {
  test(`双 0081：${name} 升级保留原数据与账本，再次启动不重放`, async () => {
    const db = new DatabaseSync(':memory:');
    try {
      if (history.length) await seed(db, history);
      const before = snapshot(db);
      const ledger = history.length ? rows(db, '_limea_migrations') : [];
      let backups = 0;
      await migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {
          backups++;
        },
      );
      assert.equal(backups, history.length ? 1 : 0);
      for (const [table, values] of Object.entries(before))
        assert.deepEqual(snapshotRows(db, table), values);
      const after = rows(db, '_limea_migrations');
      assert.deepEqual(
        after.filter((row) => ledger.some((old) => old['id'] === row['id'])),
        ledger,
      );
      assert.equal(checkLedger(db, migrations).length, migrations.length);
      assert.equal(rows(db, 'memory_sources').length, 0);
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
      await migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {
          throw new Error('unexpected backup');
        },
      );
      assert.deepEqual(rows(db, '_limea_migrations'), after);
    } finally {
      db.close();
    }
  });
}

for (const name of ['memory', 'side'] as const) {
  test(`双 0081：${name} 补齐失败回滚；缺号与摘要篡改仍拒绝`, async () => {
    const db = new DatabaseSync(':memory:');
    try {
      await seed(db, histories[name]);
      const before = snapshot(db),
        ledger = rows(db, '_limea_migrations');
      const missing = name === 'memory' ? sideId : memoryId;
      const broken = migrations.map((m) =>
        m.id === missing ? { ...m, sql: 'INVALID MIGRATION SQL' } : m,
      );
      await assert.rejects(
        migrateDatabase(
          db,
          broken,
          () => {},
          async () => {},
        ),
      );
      assert.deepEqual(snapshot(db), before);
      assert.deepEqual(rows(db, '_limea_migrations'), ledger);
      assert.throws(() =>
        checkLedger(
          db,
          migrations.map((m) => (m.id === memoryId ? { ...m, checksum: '0'.repeat(64) } : m)),
        ),
      );
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM _limea_migrations WHERE id=?').run('0080_image_annotations');
        assert.throws(() => checkLedger(db, migrations));
      } finally {
        db.exec('ROLLBACK');
      }
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE _limea_migrations SET checksum=? WHERE id=?').run(
          '0'.repeat(64),
          histories[name].at(-1)!.id,
        );
        assert.throws(() => checkLedger(db, migrations));
      } finally {
        db.exec('ROLLBACK');
      }
      await migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {},
      );
      assert.equal(checkLedger(db, migrations).length, migrations.length);
    } finally {
      db.close();
    }
  });
}
