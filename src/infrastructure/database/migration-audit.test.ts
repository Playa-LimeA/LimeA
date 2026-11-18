import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkLedger, loadMigrations, migrateDatabase } from './migrations.ts';
import { openDatabase } from './open-database.ts';
import { createRepositories } from './repositories.ts';

const resources = fileURLToPath(new URL('./migrations', import.meta.url));
const migrations = loadMigrations(resources);
const digest = (sql: string) => createHash('sha256').update(sql).digest('hex');
async function fixture(id: string, checksum: string) {
  const sql = (
    await readFile(new URL(`../../../tests/fixtures/${id}.initial.sql`, import.meta.url), 'utf8')
  ).replace(/\r\n/g, '\n');
  assert.equal(digest(sql), checksum);
  return { id, sql, checksum };
}
const initial34 = await fixture(
  '0034_context_compaction',
  'dfea2a1cddf474a70b1dce7ba8ce538a5aa188a564d612b018d397ea4709e93b',
);
const initial54 = await fixture(
  '0054_context_archive',
  'ed57afdbf647d10087fc2791bb4f7f06d2e80ba451f893baf327e13971ac8819',
);
assert.equal(initial54.sql, migrations.find((m) => m.id === initial54.id)!.sql + '\n\n');

async function seed(db: DatabaseSync, tip: 34 | 54, initial: boolean) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    migrations
      .filter((entry) => Number(entry.id.slice(0, 4)) <= tip)
      .map((entry) =>
        initial && entry.id === (tip === 34 ? initial34.id : initial54.id)
          ? tip === 34
            ? initial34
            : initial54
          : entry,
      ),
    () => {},
    async () => assert.fail('新库无需备份'),
  );
  const store = createRepositories(db);
  store.createSession({ sessionId: 'session', title: '迁移前历史' });
  store.beginRun({
    runId: 'run',
    sessionId: 'session',
    requestKey: 'request',
    inputMessageId: 'input',
    outputMessageId: 'output',
    content: '保留用户原文😀',
  });
  store.finishRun({ runId: 'run', revision: 1, content: '保留助手原文', status: 'completed' });
  db.exec("INSERT INTO context_compactions VALUES ('session',2,'保留旧摘要','run',100)");
  if (tip === 54 || !initial)
    db.exec(`INSERT INTO context_compaction_attempts
      (attempt_id,session_id,run_id,model_id,status,started_at,finished_at,input_tokens,output_tokens,total_tokens)
      VALUES ('old-attempt','session','run','old-model','succeeded',90,100,11,13,24)`);
  return snapshot(db);
}

function snapshot(db: DatabaseSync) {
  const hasAttempts = !!db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_attempts'")
    .get();
  return {
    ledger: db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(),
    messages: db.prepare('SELECT * FROM messages ORDER BY message_id').all(),
    parts: db.prepare('SELECT * FROM message_parts ORDER BY message_id,part_id').all(),
    compactions: db.prepare('SELECT * FROM context_compactions ORDER BY session_id').all(),
    attempts: hasAttempts
      ? db.prepare('SELECT * FROM context_compaction_attempts ORDER BY attempt_id').all()
      : [],
  };
}

function verify(db: DatabaseSync, before: ReturnType<typeof snapshot>) {
  const after = snapshot(db);
  assert.deepEqual(after.ledger.slice(0, before.ledger.length), before.ledger);
  // 0057 只新增可空归属，不根据历史内容猜测尝试。
  assert.deepEqual(
    {
      ...after,
      ledger: [],
      parts: after.parts.map((p) => ({ ...p })),
      compactions: after.compactions.map((c) => ({ ...c })),
    },
    {
      ...before,
      ledger: [],
      parts: before.parts.map((p) => ({ ...p, attempt_id: null })),
      // 0087 retains every old summary and marks its projection provenance unknown.
      compactions: before.compactions.map((c) => ({ ...c, model_history_version: 0 })),
    },
  );
  assert.equal(checkLedger(db, migrations).length, migrations.length);
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_attempts'").get(),
  );
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
}

for (const [tip, initial] of [
  [34, true],
  [34, false],
  [54, true],
  [54, false],
] as const) {
  test(`历史审计：${initial ? '早期' : '正式'} ${tip} 升级保留账本、摘要和用量，备份可读且重启不重放`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-migration-audit-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let before;
      try {
        before = await seed(old, tip, initial);
      } finally {
        old.close();
      }
      const upgraded = await openDatabase({ databasePath, migrationsDirectory: resources });
      upgraded.close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      const backup = new DatabaseSync(join(directory, 'backups', backups[0]!), { readOnly: true });
      try {
        assert.deepEqual(snapshot(backup), before);
        assert.equal(checkLedger(backup, migrations).length, before.ledger.length);
      } finally {
        backup.close();
      }
      const current = new DatabaseSync(databasePath);
      try {
        verify(current, before);
        current.exec(`INSERT INTO context_compaction_attempts
          (attempt_id,session_id,run_id,model_id,status,started_at,finished_at,input_tokens)
          VALUES ('new-attempt','session','run','new-model','succeeded',101,102,7)`);
      } finally {
        current.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
      const saved = new DatabaseSync(databasePath, { readOnly: true });
      try {
        assert.equal(
          saved
            .prepare(
              "SELECT input_tokens FROM context_compaction_attempts WHERE attempt_id='new-attempt'",
            )
            .get()?.input_tokens,
          7,
        );
      } finally {
        saved.close();
      }
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-migration-audit-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('历史审计：早期0034备份或0056提交失败完整回滚，重试保留旧摘要', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const before = await seed(db, 34, true);
    const schema = db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all();
    await assert.rejects(
      migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {
          throw new Error('备份失败');
        },
      ),
      /备份失败/,
    );
    assert.deepEqual(snapshot(db), before);
    assert.deepEqual(
      db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all(),
      schema,
    );
    db.exec(
      "CREATE TRIGGER fail_compaction_upgrade BEFORE INSERT ON _limea_migrations WHEN NEW.id='0056_context_compaction_reconcile' BEGIN SELECT RAISE(ABORT,'补齐失败'); END",
    );
    await assert.rejects(
      migrateDatabase(
        db,
        migrations,
        () => {},
        async () => {},
      ),
      /补齐失败/,
    );
    assert.deepEqual(snapshot(db), before);
    db.exec('DROP TRIGGER fail_compaction_upgrade');
    assert.deepEqual(
      db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all(),
      schema,
    );
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    verify(db, before);
  } finally {
    db.close();
  }
});

test('历史审计：0034仅接受精确摘要和冻结补齐资源，未知历史继续拒绝', async () => {
  const variants = [
    {
      mutation: '',
      migrations: migrations.filter((entry) => entry.id !== '0056_context_compaction_reconcile'),
    },
    {
      mutation: '',
      migrations: migrations.map((entry) =>
        entry.id === '0056_context_compaction_reconcile'
          ? { ...entry, checksum: '0'.repeat(64) }
          : entry,
      ),
    },
    {
      mutation:
        "UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id='0034_context_compaction'",
      migrations,
    },
    { mutation: "DELETE FROM _limea_migrations WHERE id LIKE '0033_%'", migrations },
    {
      mutation: `UPDATE _limea_migrations SET checksum='${initial34.checksum}' WHERE id LIKE '0033_%'`,
      migrations,
    },
  ];
  for (const variant of variants) {
    const db = new DatabaseSync(':memory:');
    try {
      await seed(db, 34, true);
      if (variant.mutation) db.exec(variant.mutation);
      const before = snapshot(db);
      await assert.rejects(
        migrateDatabase(
          db,
          variant.migrations,
          () => {},
          async () => assert.fail('不兼容历史不得进入备份'),
        ),
        /迁移历史不兼容/,
      );
      assert.deepEqual(snapshot(db), before);
    } finally {
      db.close();
    }
  }
});

test('历史审计：0054只放行已核实的两个末尾换行，不接受其他空白改写', async () => {
  const canonical = migrations.find((entry) => entry.id === initial54.id)!;
  for (const sql of [
    canonical.sql + '\n',
    canonical.sql + '\n\n\n',
    canonical.sql.replace('CREATE TABLE', 'CREATE  TABLE'),
  ]) {
    const db = new DatabaseSync(':memory:');
    try {
      await seed(db, 54, false);
      db.prepare('UPDATE _limea_migrations SET checksum=? WHERE id=?').run(
        digest(sql),
        canonical.id,
      );
      const before = snapshot(db);
      await assert.rejects(
        migrateDatabase(
          db,
          migrations,
          () => {},
          async () => assert.fail('不兼容历史不得进入备份'),
        ),
        /迁移历史不兼容/,
      );
      assert.deepEqual(snapshot(db), before);
    } finally {
      db.close();
    }
  }
});
