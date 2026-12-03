import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDatabaseMigrations } from '../../../scripts/check-database-migrations.mjs';
import { checkLedger, loadMigrations, migrateDatabase } from './migrations.ts';
import { openDatabase } from './open-database.ts';
import { createRepositories } from './repositories.ts';

const migrationsDirectory = fileURLToPath(new URL('./migrations', import.meta.url));
const migrations = loadMigrations(migrationsDirectory);
const attachments = '0089_message_attachments';
const moments = '0090_moments';
type Branch = typeof attachments | typeof moments;

const history = (tip: Branch) => migrations.filter((m) => m.id < attachments || m.id === tip);
const rows = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();

async function seed(db: DatabaseSync, tip: Branch) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    history(tip),
    () => {},
    async () => {},
  );
  db.exec(`INSERT INTO sessions(session_id,title,created_at,updated_at) VALUES('s','旧会话',1,1)`);
  if (tip === attachments) {
    const store = createRepositories(db);
    store.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'rk',
      inputMessageId: 'in',
      outputMessageId: 'out',
      content: '带附件的消息',
    });
    store.finishRun({ runId: 'r', revision: 1, content: '完成', status: 'completed' });
  }
  db.exec(`INSERT INTO session_inputs(input_id,session_id,sequence,request_key,content,state,created_at,updated_at)
    VALUES('q','s',1,'qk','尚待发送','queued',2,2)`);
  if (tip === attachments) {
    db.exec(`INSERT INTO attachment_drafts(draft_id,owner_key,created_at) VALUES('d','owner',1);
      INSERT INTO message_attachments(attachment_id,state,draft_id,input_id,session_id,message_id,ordinal,kind,name,media_type,bytes,text_content,created_at) VALUES
        ('a','staged','d',NULL,NULL,NULL,NULL,'text','a.txt','text/plain',3,'one',1),
        ('b','queued',NULL,'q','s',NULL,0,'text','b.txt','text/plain',3,'two',2),
        ('c','bound',NULL,NULL,'s','in',0,'text','c.txt','text/plain',5,'three',3);
      UPDATE session_inputs SET attachment_ids='["b"]' WHERE input_id='q'`);
  } else {
    db.exec(`UPDATE moments_settings SET enabled=1,pace='lively',revision=4 WHERE id=1;
      INSERT INTO moments_posts VALUES('p','$user','用户','旧动态',1,'[]',NULL);
      INSERT INTO moments_comments VALUES('c','p','friend','友人','旧评论',NULL,2,NULL);
      INSERT INTO moments_likes VALUES('p','friend','友人',2)`);
  }
}

function branchData(db: DatabaseSync, tip: Branch) {
  const tables =
    tip === attachments
      ? ['attachment_drafts', 'message_attachments', 'session_inputs', 'messages']
      : ['moments_settings', 'moments_posts', 'moments_comments', 'moments_likes'];
  return Object.fromEntries(
    tables.map((table) => [
      table,
      table === 'moments_settings'
        ? db
            .prepare(
              'SELECT id,enabled,pace,revision,status,next_at FROM moments_settings ORDER BY id',
            )
            .all()
        : table === 'moments_comments'
          ? db
              .prepare(
                'SELECT id,post_id,author_id,author_name,text,reply_to,created_at,request_hash FROM moments_comments ORDER BY id',
              )
              .all()
          : rows(db, table),
    ]),
  );
}

function inspect<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

for (const tip of [attachments, moments] as const) {
  test(`真实 ${tip} 旧库升级只补缺项，已有记录、备份和重启账本一致`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-attachments-moments-'));
    t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const databasePath = join(directory, 'limea.sqlite');
    const old = new DatabaseSync(databasePath);
    try {
      await seed(old, tip);
    } finally {
      old.close();
    }
    const before = inspect(databasePath, (db) => ({
      data: branchData(db, tip),
      ledger: rows(db, '_limea_migrations'),
    }));
    const open = () => openDatabase({ databasePath, migrationsDirectory });
    const upgraded = await open();
    upgraded.close();
    const backups = await readdir(join(directory, 'backups'));
    assert.equal(backups.length, 1);
    inspect(join(directory, 'backups', backups[0]!), (db) => {
      assert.deepEqual(branchData(db, tip), before.data);
      assert.deepEqual(rows(db, '_limea_migrations'), before.ledger);
      assert.deepEqual(
        checkLedger(db, migrations).map((m) => m.id),
        history(tip).map((m) => m.id),
      );
    });
    assert.equal(checkDatabaseMigrations({ databasePaths: [databasePath] }).databases, 2);
    const after = inspect(databasePath, (db) => {
      assert.deepEqual(branchData(db, tip), before.data);
      const ledger = rows(db, '_limea_migrations');
      assert.deepEqual(
        ledger.map((row) => row.id),
        migrations.map((m) => m.id),
      );
      const oldIds = new Set(before.ledger.map((row) => row.id));
      assert.deepEqual(
        ledger.filter((row) => oldIds.has(row.id)),
        before.ledger,
      );
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
      assert.equal(db.prepare('SELECT respond_only FROM moments_settings').get()?.respond_only, 0);
      assert.deepEqual(rows(db, 'moments_reactions'), []);
      if (tip === attachments) {
        assert.equal(db.prepare('SELECT enabled FROM moments_settings').get()?.enabled, 0);
      } else {
        assert.equal(
          db.prepare('SELECT attachment_ids FROM session_inputs WHERE input_id=?').get('q')
            ?.attachment_ids,
          null,
        );
        assert.deepEqual(rows(db, 'message_attachments'), []);
      }
      return ledger;
    });
    const restarted = await open();
    restarted.close();
    assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    inspect(databasePath, (db) => {
      assert.deepEqual(branchData(db, tip), before.data);
      assert.deepEqual(rows(db, '_limea_migrations'), after);
    });
  });
}

test('补齐 0089 时账本写入失败，附件表和新列一起回滚，原朋友圈保留', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await seed(db, moments);
  const before = rows(db, '_limea_migrations');
  const data = branchData(db, moments);
  db.exec(`CREATE TEMP TRIGGER fail_attachments_ledger BEFORE INSERT ON _limea_migrations
    WHEN NEW.id='0089_message_attachments' BEGIN SELECT RAISE(ABORT,'补齐失败'); END`);
  await assert.rejects(
    migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    ),
    /补齐失败/,
  );
  assert.deepEqual(rows(db, '_limea_migrations'), before);
  assert.deepEqual(branchData(db, moments), data);
  assert.equal(
    db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('message_attachments'),
    undefined,
  );
  assert.equal(
    db
      .prepare("SELECT name FROM pragma_table_info('session_inputs') WHERE name='attachment_ids'")
      .get(),
    undefined,
  );
});

test('0122 preserves existing posts, comments and reaction IDs and ignores duplicate legacy rows while rebuilding the queue', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const preInteraction = migrations.filter((m) => m.id < '0122');
  await migrateDatabase(
    db,
    preInteraction,
    () => {},
    async () => {},
  );
  db.exec(`
    INSERT INTO character_library(character_id,latest_revision) VALUES('friend',1);
    INSERT INTO moments_members VALUES('friend',1);
    INSERT INTO moments_posts VALUES('p:old','$user','Me','old post',10,'[]',NULL);
    INSERT INTO moments_comments VALUES('c%old','p:old','$user','Me','old comment',NULL,20,NULL);
    INSERT INTO moments_reactions VALUES(17,'friend','like','p:old',NULL),(24,'friend','comment','p:old','c%old'),(30,'friend','like','p:old',NULL);
  `);
  const before = branchData(db, moments);
  await migrateDatabase(
    db,
    migrations,
    () => {},
    async () => {},
  );
  assert.deepEqual(branchData(db, moments), before);
  assert.equal(
    db.prepare('SELECT character_interaction_enabled FROM moments_settings').get()
      ?.character_interaction_enabled,
    null,
  );
  const migrated = db
    .prepare(
      'SELECT id,character_id,action,post_id,reply_to,state,due_at,expires_at,dedup_key FROM moments_reactions ORDER BY id',
    )
    .all();
  assert.deepEqual(
    migrated.map((row) => ({ ...row })),
    [
      {
        id: 17,
        character_id: 'friend',
        action: 'like',
        post_id: 'p:old',
        reply_to: null,
        state: 'pending',
        due_at: 10,
        expires_at: 1800010,
        dedup_key: 'user-post:p%3Aold:friend:like',
      },
      {
        id: 24,
        character_id: 'friend',
        action: 'comment',
        post_id: 'p:old',
        reply_to: 'c%old',
        state: 'pending',
        due_at: 20,
        expires_at: 1800020,
        dedup_key: 'user-comment-reply:p%3Aold:c%25old:friend',
      },
    ],
  );
  assert.deepEqual(
    db
      .prepare("PRAGMA foreign_key_list('moments_reactions')")
      .all()
      .map((row) => row.table)
      .sort(),
    ['moments_comments', 'moments_jobs', 'moments_members', 'moments_posts'],
  );
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  const indexes = db.prepare("PRAGMA index_list('moments_reactions')").all();
  assert.ok(indexes.some((row) => row.name === 'moments_reactions_due'));
  assert.ok(indexes.some((row) => row.name === 'moments_reactions_job' && row.unique === 1));
  assert.throws(
    () =>
      db.exec(
        'INSERT INTO moments_reactions SELECT 25,character_id,action,post_id,reply_to,trigger_kind,dedup_key,due_at,expires_at,state,job_id,error_code,attempt FROM moments_reactions WHERE id=24',
      ),
    /UNIQUE/,
  );
});

test('0090 分支仅认可已核实的完整历史，篡改、额外缺号及后续版本不可沿用例外', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  await seed(db, moments);
  const wrongChecksum = '0'.repeat(64);
  for (const id of [attachments, moments]) {
    const alteredRelease = migrations.map((m) =>
      m.id === id ? { ...m, checksum: wrongChecksum } : m,
    );
    assert.throws(() => checkLedger(db, alteredRelease), /迁移历史不兼容/);
  }
  for (const mutation of [
    "DELETE FROM _limea_migrations WHERE id='0088_session_inputs'",
    `UPDATE _limea_migrations SET checksum='${wrongChecksum}' WHERE id='0090_moments'`,
    `INSERT INTO _limea_migrations VALUES('9999_future','${wrongChecksum}',1,0)`,
  ]) {
    db.exec('SAVEPOINT bad_history');
    db.exec(mutation);
    const later = [...migrations, { id: '9999_future', checksum: wrongChecksum, sql: '' }];
    assert.throws(() => checkLedger(db, later), /迁移历史不兼容/);
    db.exec('ROLLBACK TO bad_history; RELEASE bad_history');
  }
});
