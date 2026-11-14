import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkLedger, loadMigrations, migrateDatabase } from './migrations.ts';
import { openDatabase } from './open-database.ts';
import { createRepositories } from './repositories.ts';

const resources = fileURLToPath(new URL('./migrations', import.meta.url));
const migrations = loadMigrations(resources);
const initialSql = (
  await readFile(
    new URL('../../../tests/fixtures/0053_knowledge.initial.sql', import.meta.url),
    'utf8',
  )
).replace(/\r\n/g, '\n');
const initial = {
  id: '0053_knowledge',
  sql: initialSql,
  checksum: createHash('sha256').update(initialSql).digest('hex'),
};
assert.equal(initial.checksum, '61ae40cbc0d89c7c68ca2e04b436e37d9fc7e0a16c8877186fc0c96133d17bc0');

async function seed(db: DatabaseSync, early: boolean, tip = 53) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    migrations
      .filter((m) => Number(m.id.slice(0, 4)) <= tip)
      .map((m) => (early && m.id === initial.id ? initial : m)),
    () => {},
    async () => assert.fail('新库不需要备份'),
  );
  const store = createRepositories(db);
  store.createSession({ sessionId: 'session', title: '保留历史' });
  store.beginRun({
    runId: 'run',
    sessionId: 'session',
    requestKey: 'request',
    inputMessageId: 'input',
    outputMessageId: 'output',
    content: '导入资料😀',
  });
  store.beginModelStep({ runId: 'run', stepId: 'step', ordinal: 0 });
  store.finishRun({ runId: 'run', revision: 1, content: '', status: 'completed' });
  db.exec(`INSERT INTO tool_executions (execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
    VALUES ('tool','run','step','call','output','part',0,'KnowledgeRead','cancelled',1,2);
    INSERT INTO message_parts (message_id,part_id,ordinal,kind,content,state,started_at,ended_at,tool_execution_id)
    VALUES ('output','part',0,'tool','','cancelled',1,2,'tool');
    INSERT INTO tool_approvals (approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at,decided_at)
    VALUES ('approval','tool','https://example.test','browser','read','{}','approved',0,1,2);`);
  const put = (sql: string, value: unknown) => db.prepare(sql).run(JSON.stringify(value));
  put("INSERT INTO knowledge_bases VALUES ('base','active',1,?)", {
    baseId: 'base',
    status: 'active',
    name: '保留资料',
  });
  put("INSERT INTO knowledge_sources VALUES ('source','base','version','active',?)", {
    sourceId: 'source',
    baseId: 'base',
    name: '原文.txt',
  });
  put(
    "INSERT INTO knowledge_source_versions VALUES ('version','source','base','sealed','import','fingerprint',?)",
    { versionId: 'version', hash: '原始内容摘要' },
  );
  db.prepare("INSERT INTO knowledge_source_bytes VALUES ('version',0,?)").run(
    Buffer.from('原始字节😀\r\n保留'),
  );
  for (const [id, current] of [
    ['extraction', 1],
    ['other', 0],
  ] as const)
    put(
      `INSERT INTO knowledge_extractions VALUES ('${id}','version','base','complete',${current},?)`,
      { extractionId: id, baseId: 'base', status: 'complete' },
    );
  const blocks = [
    {
      blockId: 'a',
      extractionId: 'extraction',
      ordinal: 0,
      status: 'text',
      text: 'A😀中',
      page: 1,
    },
    { blockId: 'b', extractionId: 'extraction', ordinal: 1, status: 'text', text: '', page: 2 },
    { blockId: 'c', extractionId: 'extraction', ordinal: 2, status: 'no-text', text: '', page: 3 },
    { blockId: 'd', extractionId: 'extraction', ordinal: 3, status: 'text', text: '尾🦊', page: 4 },
    { blockId: 'z', extractionId: 'other', ordinal: 0, status: 'text', text: '另😀', page: 1 },
  ];
  const offsets: Record<string, number> = {};
  for (const block of blocks) {
    const payload = JSON.stringify({
      ...block,
      baseId: 'base',
      versionId: 'version',
      startOffset: 0,
    });
    const start = offsets[block.extractionId] ?? 0;
    const end = start + (block.status === 'text' ? block.text.length + 1 : 0);
    offsets[block.extractionId] = end;
    if (early)
      db.prepare('INSERT INTO knowledge_text_blocks VALUES (?,?,?,?,?,?)').run(
        block.blockId,
        block.extractionId,
        'version',
        'base',
        block.ordinal,
        payload,
      );
    else
      db.prepare('INSERT INTO knowledge_text_blocks VALUES (?,?,?,?,?,?,?,?)').run(
        block.blockId,
        block.extractionId,
        'version',
        'base',
        block.ordinal,
        start,
        end,
        payload,
      );
  }
  put("INSERT INTO knowledge_tasks VALUES ('task','base','session','completed',1,1,?)", {
    taskId: 'task',
    status: 'completed',
  });
  put(
    "INSERT INTO knowledge_change_sets VALUES ('change','base','task','write','fingerprint','draft',?)",
    { changeSetId: 'change', references: ['a', 'z'] },
  );
  put("INSERT INTO knowledge_pages VALUES ('page','base','revision','model',?)", {
    pageId: 'page',
    revisionId: 'revision',
  });
  put("INSERT INTO knowledge_page_revisions VALUES ('revision','page','base',?)", {
    revisionId: 'revision',
    content: '有来源的知识',
    citations: [{ blockId: 'a', start: 1, end: 3, quote: '😀' }],
  });
  put(
    "INSERT INTO knowledge_search_documents VALUES ('doc','base','page','知识页','有来源的知识',?)",
    { pageId: 'page', revisionId: 'revision' },
  );
  if (!early)
    put("INSERT INTO knowledge_deletions VALUES ('previous','completed',?)", {
      marker: '已有删除记录保留',
    });
  return snapshot(db);
}

function snapshot(db: DatabaseSync) {
  return {
    ledger: db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(),
    messages: db.prepare('SELECT * FROM messages ORDER BY message_id').all(),
    parts: db.prepare('SELECT * FROM message_parts ORDER BY message_id,part_id').all(),
    tools: db.prepare('SELECT * FROM tool_executions ORDER BY execution_id').all(),
    approvals: db
      .prepare('SELECT * FROM tool_approvals ORDER BY approval_id')
      .all()
      .map((row) => ({ actor_name: null, origin: null, ...row })),
    blocks: db
      .prepare(
        'SELECT block_id,extraction_id,version_id,base_id,ordinal,payload FROM knowledge_text_blocks ORDER BY block_id',
      )
      .all(),
    bytes: db.prepare('SELECT * FROM knowledge_source_bytes ORDER BY ordinal').all(),
    changes: db.prepare('SELECT * FROM knowledge_change_sets ORDER BY change_set_id').all(),
    pages: db.prepare('SELECT * FROM knowledge_page_revisions ORDER BY revision_id').all(),
    index: db.prepare('SELECT * FROM knowledge_search_documents ORDER BY document_id').all(),
    search: db.prepare('SELECT * FROM knowledge_search_fts ORDER BY document_id').all(),
  };
}

function verify(db: DatabaseSync, before: ReturnType<typeof snapshot>) {
  const after = snapshot(db);
  assert.deepEqual(after.ledger.slice(0, before.ledger.length), before.ledger);
  // 0057 只新增可空归属，不根据历史内容猜测尝试。
  assert.deepEqual(
    { ...after, ledger: [], parts: after.parts.map((p) => ({ ...p })) },
    { ...before, ledger: [], parts: before.parts.map((p) => ({ ...p, attempt_id: null })) },
  );
  assert.deepEqual(
    db
      .prepare('SELECT block_id,char_start,char_end FROM knowledge_text_blocks ORDER BY block_id')
      .all()
      .map((r) => ({ ...r })),
    [
      { block_id: 'a', char_start: 0, char_end: 5 },
      { block_id: 'b', char_start: 5, char_end: 6 },
      { block_id: 'c', char_start: 6, char_end: 6 },
      { block_id: 'd', char_start: 6, char_end: 10 },
      { block_id: 'z', char_start: 0, char_end: 4 },
    ],
  );
  const store = createRepositories(db);
  let offset = 0;
  let text = '';
  for (let i = 0; i < 10; i++) {
    const page = store.readKnowledgeTextRange({ extractionId: 'extraction', offset, maxBytes: 5 });
    text += page.text;
    if (page.nextOffset === null) break;
    assert.ok(page.nextOffset > offset);
    offset = page.nextOffset;
  }
  assert.equal(text, 'A😀中\n\n尾🦊\n');
  db.exec("UPDATE knowledge_change_sets SET status='superseded' WHERE change_set_id='change'");
  db.exec("INSERT INTO knowledge_deletions VALUES ('new','pending','{}')");
  db.exec(`INSERT INTO tool_approvals (approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at)
    VALUES ('knowledge','tool','base','knowledge-base','read','{}','pending',0,3)`);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='knowledge_blocks_offsets'").get());
  assert.equal(checkLedger(db, migrations).length, migrations.length);
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
}

for (const [early, tip] of [
  [true, 53],
  [false, 53],
  [false, 54],
] as const) {
  test(`知识迁移：${early ? '早期' : '正式'} ${tip} 保留数据、回查偏移与备份，重启不重放`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let before;
      try {
        before = await seed(old, early, tip);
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
      } finally {
        backup.close();
      }
      const current = new DatabaseSync(databasePath);
      try {
        verify(current, before);
        if (!early)
          assert.equal(
            current
              .prepare("SELECT payload FROM knowledge_deletions WHERE base_id='previous'")
              .get()?.payload,
            '{"marker":"已有删除记录保留"}',
          );
      } finally {
        current.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('知识迁移：备份失败和补齐中途失败均回滚，原文及旧账本不变', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const before = await seed(db, true);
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
      `CREATE TRIGGER fail_knowledge_upgrade BEFORE INSERT ON _limea_migrations WHEN NEW.id='0055_knowledge_reconcile' BEGIN SELECT RAISE(ABORT,'补齐失败'); END`,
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
    db.exec('DROP TRIGGER fail_knowledge_upgrade');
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

test('知识迁移：只接受精确旧摘要和冻结修复，缺号及伪造版本均拒绝', async () => {
  const cases = [
    { mutation: '', versions: migrations.filter((m) => m.id !== '0055_knowledge_reconcile') },
    {
      mutation: '',
      versions: migrations.map((m) =>
        m.id === '0055_knowledge_reconcile' ? { ...m, checksum: '0'.repeat(64) } : m,
      ),
    },
    {
      mutation: "UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id='0053_knowledge'",
      versions: migrations,
    },
    {
      mutation: "DELETE FROM _limea_migrations WHERE id='0052_command_lifecycle_reconcile'",
      versions: migrations,
    },
    {
      mutation: `UPDATE _limea_migrations SET checksum='${initial.checksum}' WHERE id='0052_command_lifecycle_reconcile'`,
      versions: migrations,
    },
  ];
  for (const item of cases) {
    const db = new DatabaseSync(':memory:');
    try {
      await seed(db, true);
      if (item.mutation) db.exec(item.mutation);
      const before = snapshot(db);
      await assert.rejects(
        migrateDatabase(
          db,
          item.versions,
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
