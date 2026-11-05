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
const plugin = 'plugin_0123456789abcdef_move';
const grades = JSON.stringify([{ id: 'q1', verdict: 'correct', explanation: '回答正确' }]);
const answers = JSON.stringify([{ id: 'q1', selected: [], text: '原答案' }]);

// 0050 在首次提交前已执行的原文；摘要来自真实旧库，不能随当前迁移修改。
const initialCommandSql = (
  await readFile(
    new URL('../../../tests/fixtures/0050_command_lifecycle.initial.sql', import.meta.url),
    'utf8',
  )
).replace(/\r\n/g, '\n');
const initialCommandMigration = {
  id: '0050_command_lifecycle',
  sql: initialCommandSql,
  checksum: createHash('sha256').update(initialCommandSql).digest('hex'),
};
assert.equal(
  initialCommandMigration.checksum,
  '701285c87533f0d85342ecc2f56bfb2363869f51fdadc700ea873958c296acaa',
);

async function commandHistory(db: DatabaseSync, initial: boolean, tip = 50) {
  await legacy(db, 49);
  const versions = history(tip).map((entry) =>
    initial && entry.id === initialCommandMigration.id ? initialCommandMigration : entry,
  );
  await migrateDatabase(
    db,
    versions,
    () => {},
    async () => {},
  );
  db.exec(`INSERT INTO command_run_inputs VALUES ('input','run','保留追加输入',NULL,NULL,1);
    INSERT INTO command_run_state VALUES ('run',1,0);`);
  createRepositories(db).interruptRuns('process-interrupted');
  return db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all();
}

for (const [initial, tip] of [
  [true, 50],
  [false, 50],
  [false, 51],
] as const) {
  test(`命令迁移：${initial ? '早期' : '已提交'} ${tip} 保留历史、备份并补齐结构，重启不重放`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let ledger;
      let messages;
      try {
        ledger = await commandHistory(old, initial, tip);
        messages = old.prepare('SELECT * FROM messages ORDER BY message_id').all();
        if (!initial) {
          old.exec(
            `INSERT INTO command_followups VALUES ('queued','session','run','[]','保留排队',1)`,
          );
        }
      } finally {
        old.close();
      }
      const upgraded = await openDatabase({ databasePath, migrationsDirectory: resources });
      upgraded.close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      const snapshot = new DatabaseSync(join(directory, 'backups', backups[0]!), {
        readOnly: true,
      });
      try {
        assert.deepEqual(
          snapshot.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(),
          ledger,
        );
        assert.equal(checkLedger(snapshot, migrations).length, ledger.length);
        assert.equal(
          !!snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE name='command_single_lease'").get(),
          initial,
        );
      } finally {
        snapshot.close();
      }
      const saved = new DatabaseSync(databasePath);
      try {
        assert.deepEqual(
          saved.prepare('SELECT * FROM _limea_migrations ORDER BY id LIMIT ?').all(ledger.length),
          ledger,
        );
        assert.deepEqual(
          saved.prepare('SELECT * FROM messages ORDER BY message_id').all(),
          messages,
        );
        assert.equal(
          saved.prepare('SELECT content FROM command_run_inputs').get()?.content,
          '保留追加输入',
        );
        assert.equal(
          saved.prepare("SELECT 1 FROM sqlite_schema WHERE name='command_single_lease'").get(),
          undefined,
        );
        if (!initial)
          assert.equal(
            saved.prepare("SELECT content FROM command_followups WHERE request_id='queued'").get()
              ?.content,
            '保留排队',
          );
        saved.exec(
          `INSERT INTO command_followups VALUES ('new','session','run','[]','升级后可排队',2)`,
        );
        assert.equal(saved.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
        assert.equal(saved.prepare('PRAGMA foreign_key_check').get(), undefined);
        assert.equal(checkLedger(saved, migrations).length, migrations.length);
      } finally {
        saved.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-command-upgrade-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

test('命令迁移：旧版备份失败和补齐失败均回滚结构及账本，再次升级可成功', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const before = await commandHistory(db, true);
    const upgrade = (backup: () => Promise<void>) =>
      migrateDatabase(db, migrations, () => {}, backup);
    await assert.rejects(
      upgrade(async () => {
        throw new Error('备份失败');
      }),
      /备份失败/,
    );
    db.exec(`CREATE TRIGGER fail_command_upgrade BEFORE INSERT ON _limea_migrations
      WHEN NEW.id='0052_command_lifecycle_reconcile' BEGIN SELECT RAISE(ABORT,'补齐失败'); END`);
    await assert.rejects(
      upgrade(async () => {}),
      /补齐失败/,
    );
    assert.deepEqual(db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(), before);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='command_single_lease'").get());
    assert.equal(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='command_followups'").get(),
      undefined,
    );
    db.exec('DROP TRIGGER fail_command_upgrade');
    await upgrade(async () => {});
    assert.equal(checkLedger(db, migrations).length, migrations.length);
  } finally {
    db.close();
  }
});

test('命令迁移：仅识别已核实的早期摘要，缺少修复迁移、缺号或其他摘要仍拒绝', async () => {
  const mutations = [
    "UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id='0050_command_lifecycle'",
    "DELETE FROM _limea_migrations WHERE id='0049_user_terminals'",
    "UPDATE _limea_migrations SET checksum='701285c87533f0d85342ecc2f56bfb2363869f51fdadc700ea873958c296acaa' WHERE id='0049_user_terminals'",
  ];
  for (const mutation of ['', ...mutations]) {
    const db = new DatabaseSync(':memory:');
    try {
      await commandHistory(db, true);
      if (mutation) db.exec(mutation);
      await assert.rejects(
        migrateDatabase(
          db,
          mutation ? migrations : history(51),
          () => {},
          async () => assert.fail('无效历史不得备份'),
        ),
        /迁移历史不兼容/,
      );
    } finally {
      db.close();
    }
  }
});

test('子代理名称升级按稳定标识匹配，保留自定义名称、配置与顺序，且只执行一次', async () => {
  for (const customName of [false, true]) {
    const db = new DatabaseSync(':memory:');
    try {
      await migrateDatabase(
        db,
        history(46),
        () => {},
        async () => {},
      );
      const before = {
        enabled: false,
        concurrency: 6,
        presets: [
          { id: 'execute', name: '执行' },
          { id: 'explore', name: '探索' },
          { id: 'review', name: customName ? '我的审阅助手' : '审查' },
        ].map((preset) => ({
          ...preset,
          instructions: '保留用户的任务指导',
          tools: ['Read', 'Grep'],
          modelId: JSON.stringify({ profileId: 'custom', offeringId: 'custom-model' }),
          reasoningLevel: 'high',
        })),
      };
      db.prepare('INSERT INTO subagent_settings VALUES (1, ?)').run(JSON.stringify(before));
      await migrateDatabase(
        db,
        history(47),
        () => {},
        async () => {},
      );
      const readSettings = () =>
        JSON.parse(
          String(
            db.prepare('SELECT settings_json FROM subagent_settings WHERE id=1').get()!
              .settings_json,
          ),
        );
      const expectedNames = ['通用助手', '调研分析', customName ? '我的审阅助手' : '质量审查'];
      assert.deepEqual(readSettings(), {
        ...before,
        presets: before.presets.map((preset, index) => ({ ...preset, name: expectedNames[index] })),
      });

      // A user may deliberately choose an old name after upgrading; reopening must keep it.
      const updated = readSettings();
      updated.presets[1].name = '探索';
      db.prepare('UPDATE subagent_settings SET settings_json=? WHERE id=1').run(
        JSON.stringify(updated),
      );
      await migrateDatabase(
        db,
        history(47),
        () => {},
        async () => assert.fail('无需重复升级'),
      );
      assert.deepEqual(readSettings(), updated);
    } finally {
      db.close();
    }
  }
});

test('子代理描述升级仅补齐旧预设的缺失字段，保留用户描述与完整任务指导', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      history(47),
      () => {},
      async () => {},
    );
    const presets = [
      { id: 'execute', name: '通用助手' },
      { id: 'review', name: '自定义审阅', description: '用户的简短描述' },
      { id: 'explore', name: '调研分析' },
    ].map((preset) => ({
      ...preset,
      instructions: '完整任务指导不应被改写',
      modelId: null,
      reasoningLevel: null,
      tools: ['Read'],
    }));
    db.prepare('INSERT INTO subagent_settings VALUES (1, ?)').run(
      JSON.stringify({ enabled: false, concurrency: 5, presets }),
    );
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const settings = createRepositories(db).getSubagentSettings();
    assert.equal(settings.enabled, false);
    assert.equal(settings.concurrency, 5);
    assert.deepEqual(
      settings.presets.map((preset) => preset.description),
      [
        '处理综合任务，按需使用已授权的工具。',
        '用户的简短描述',
        '查找资料、梳理现状，提供证据与结论。',
      ],
    );
    assert.deepEqual(
      settings.presets.map(({ description: _description, ...preset }) => preset),
      presets.map(({ description: _description, ...preset }) => preset),
    );
  } finally {
    db.close();
  }
});

test('浏览器审批迁移保留旧授权原类型，并单独持久化登录态访问范围', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await legacy(db, 45);
    db.exec("UPDATE tool_executions SET input_json='{}'");
    for (const status of ['pending', 'approved', 'denied', 'expired']) {
      db.prepare(
        `INSERT INTO tool_approvals
        (approval_id,execution_id,path,kind,access_mode,input_json,status,automatic,created_at,decided_at)
        VALUES (?,'tool',?,'domain','read','{}',?,0,1,?)`,
      ).run(status, `https://${status}.test`, status, status === 'pending' ? null : 2);
    }
    const before = db.prepare('SELECT * FROM tool_approvals ORDER BY approval_id').all();
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    assert.deepEqual(db.prepare('SELECT * FROM tool_approvals ORDER BY approval_id').all(), before);
    const store = createRepositories(db);
    store.createApproval({
      approvalId: 'signed-in',
      executionId: 'tool',
      path: 'https://approved.test',
      kind: 'browser',
      accessMode: 'read',
      inputJson: '{}',
      automatic: false,
    });
    store.decideApproval({ approvalId: 'signed-in', approved: true });
    assert.equal(store.getApproval('approved')!.kind, 'domain');
    assert.equal(store.getApproval('signed-in')!.kind, 'browser');
    assert.deepEqual(
      new Set(store.listRunScopes('run').map((s) => s.kind)),
      new Set(['domain', 'browser']),
    );
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  } finally {
    db.close();
  }
});

// 从实际冻结 SQL 建立两个分支的旧数据库，不伪造迁移摘要或修改版本号。
function history(tip: number) {
  return migrations.filter((entry) => {
    const version = Number(entry.id.slice(0, 4));
    return version <= tip && !(tip >= 40 && tip <= 42 && version >= 36 && version <= 39);
  });
}

async function legacy(db: DatabaseSync, tip: number) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    history(tip),
    () => {},
    async () => assert.fail('新库无需备份'),
  );
  const mode = tip >= 37 && tip <= 39 ? 'learn' : 'chat';
  const store = createRepositories(db);
  store.createSession({ sessionId: 'session', title: '合并前的对话', conversationMode: mode });
  store.beginRun({
    sessionId: 'session',
    runId: 'run',
    requestKey: 'request',
    inputMessageId: 'input',
    outputMessageId: 'output',
    content: '保留我的记录',
    modelRef: 'test/model',
    conversationMode: mode,
  });
  store.beginModelStep({ runId: 'run', stepId: 'step', ordinal: 0 });
  const name = tip >= 41 ? plugin : tip >= 36 && tip <= 39 ? 'PopQuiz' : 'Ask';
  db.prepare(
    `INSERT INTO tool_executions
    (execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at)
    VALUES ('tool','run','step','call','output','part',0,?,'cancelled',1,2)`,
  ).run(name);
  db.exec(`INSERT INTO message_parts
    (message_id,part_id,ordinal,kind,content,state,started_at,ended_at,tool_execution_id)
    VALUES ('output','part',0,'tool','','cancelled',1,2,'tool')`);
  db.prepare(
    `INSERT INTO tool_questions
    (question_id,execution_id,run_id,session_id,questions_json,status,answers_json,created_at,decided_at)
    VALUES ('question','tool','run','session','[]','answered',?,1,2)`,
  ).run(answers);
  if (tip === 38 || tip === 39) {
    db.prepare("UPDATE tool_questions SET quiz_grades_json=?,quiz_reviewer_name='旧角色'").run(
      grades,
    );
  }
  if (tip === 39) db.exec('UPDATE tool_questions SET quiz_continued_at=3');
  if (tip === 42) {
    db.exec(`INSERT INTO message_image_blobs VALUES ('hash','{}');
      INSERT INTO message_images VALUES ('output','preview.png','{}','hash');`);
  }
  return { mode, name };
}

function verify(db: DatabaseSync, tip: number, expected: { mode: string; name: string }) {
  assert.equal(
    db.prepare('SELECT conversation_mode FROM sessions').get()?.['conversation_mode'],
    expected.mode,
  );
  assert.equal(
    db.prepare('SELECT conversation_mode FROM runs').get()?.['conversation_mode'],
    expected.mode,
  );
  assert.equal(db.prepare('SELECT name FROM tool_executions').get()?.['name'], expected.name);
  assert.equal(
    db.prepare("SELECT tool_execution_id FROM message_parts WHERE part_id='part'").get()?.[
      'tool_execution_id'
    ],
    'tool',
  );
  const question = db.prepare('SELECT * FROM tool_questions').get()!;
  assert.equal(question['answers_json'], answers);
  assert.equal(question['quiz_grades_json'], tip === 38 || tip === 39 ? grades : null);
  assert.equal(question['quiz_reviewer_name'], tip === 38 || tip === 39 ? '旧角色' : 'LimeA');
  assert.equal(question['quiz_continued_at'], tip === 39 ? 3 : null);
  if (tip === 42)
    assert.equal(db.prepare('SELECT sha256 FROM message_images').get()?.['sha256'], 'hash');
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  assert.equal(checkLedger(db, migrations).length, migrations.length);
  // 升级后两种工具和 Learn 模式约束必须同时有效。
  db.exec(
    "UPDATE sessions SET conversation_mode='learn'; UPDATE runs SET conversation_mode='learn'",
  );
  db.prepare('UPDATE tool_executions SET name=?').run(plugin);
  db.exec("UPDATE tool_executions SET name='PopQuiz'");
  db.prepare('UPDATE tool_executions SET name=?').run(expected.name);
  db.prepare('UPDATE sessions SET conversation_mode=?').run(expected.mode);
  db.prepare('UPDATE runs SET conversation_mode=?').run(expected.mode);
}

for (const tip of [35, 36, 37, 38, 39, 40, 41, 42]) {
  test(`分支迁移：从 ${tip} 升级，保留历史、生成真实备份且重启不重复迁移`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-branch-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let expected;
      try {
        expected = await legacy(old, tip);
      } finally {
        old.close();
      }
      const upgraded = await openDatabase({ databasePath, migrationsDirectory: resources });
      upgraded.close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      const backup = new DatabaseSync(join(directory, 'backups', backups[0]!), { readOnly: true });
      try {
        assert.deepEqual(
          checkLedger(backup, migrations).map((entry) => entry.id),
          history(tip).map((entry) => entry.id),
        );
        assert.equal(
          backup.prepare('SELECT name FROM tool_executions').get()?.['name'],
          expected.name,
        );
      } finally {
        backup.close();
      }
      const current = new DatabaseSync(databasePath);
      try {
        verify(current, tip, expected);
      } finally {
        current.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-branch-upgrade-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

test('分支迁移：备份失败和补齐中途失败均整体回滚，修复后可再次升级', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const expected = await legacy(db, 42);
    const before = db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all();
    const upgrade = (backup: () => Promise<void>) =>
      migrateDatabase(db, migrations, () => {}, backup);
    await assert.rejects(
      upgrade(async () => {
        throw new Error('备份失败');
      }),
      /备份失败/,
    );
    assert.deepEqual(db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(), before);
    db.exec(`CREATE TRIGGER fail_backfill BEFORE INSERT ON _limea_migrations
      WHEN NEW.id='0037_learn_mode' BEGIN SELECT RAISE(ABORT,'补齐失败'); END`);
    await assert.rejects(
      upgrade(async () => {}),
      /补齐失败/,
    );
    assert.deepEqual(db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(), before);
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.['foreign_keys'], 1);
    assert.throws(
      () => db.exec("UPDATE sessions SET conversation_mode='learn'"),
      /CHECK constraint/,
    );
    assert.equal(db.prepare('SELECT name FROM tool_executions').get()?.['name'], plugin);
    db.exec('DROP TRIGGER fail_backfill');
    await upgrade(async () => {});
    verify(db, 42, expected);
  } finally {
    db.close();
  }
});

for (const [label, mutation] of [
  [
    '摘要篡改',
    "UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id='0041_plugin_tools'",
  ],
  ['公共历史缺号', "DELETE FROM _limea_migrations WHERE id='0035_conversation_modes'"],
  ['插件历史缺号', "DELETE FROM _limea_migrations WHERE id='0041_plugin_tools'"],
  [
    '部分伪造 Learn 历史',
    "INSERT INTO _limea_migrations SELECT '0036_pop_quiz',checksum,applied_at,execution_ms FROM _limea_migrations WHERE id='0041_plugin_tools'",
  ],
  ['未来缺号历史', "INSERT INTO _limea_migrations VALUES ('0043_future',printf('%064d',0),1,0)"],
] as const) {
  test(`分支迁移：不放宽 ${label} 的拒绝规则`, async () => {
    const db = new DatabaseSync(':memory:');
    try {
      await legacy(db, 42);
      db.exec(mutation);
      await assert.rejects(
        migrateDatabase(
          db,
          migrations,
          () => {},
          async () => assert.fail('无效历史不得开始备份'),
        ),
        /迁移历史不兼容/,
      );
    } finally {
      db.close();
    }
  });
}
