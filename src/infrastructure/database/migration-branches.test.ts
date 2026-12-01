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
import { emptyModelResponse, type ModelAttempt } from '../../shared/contracts/model-attempts.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { pluginRecordSchema } from '../../shared/contracts/plugin-management.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';

const resources = fileURLToPath(new URL('./migrations', import.meta.url));
const migrations = loadMigrations(resources);
const plugin = 'plugin_0123456789abcdef_move';
const grades = JSON.stringify([{ id: 'q1', verdict: 'correct', explanation: '回答正确' }]);
const answers = JSON.stringify([{ id: 'q1', selected: [], text: '原答案' }]);

const pluginTip = '0057_plugin_settings';
const recoveryTip = '0057_reasoning_recovery';
const pluginRecord = pluginRecordSchema.parse({
  manifest: {
    id: 'fixture.branch',
    name: '分支插件',
    version: '1.0.0',
    apiVersion: 5,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
  },
  directory: 'unchanged/search-plugins/fixture',
  digest: 'a'.repeat(64),
  enabled: true,
  pendingUpdate: true,
});
const legacySearch = {
  revision: 17,
  selectedProviderId: 'fixture.search',
  sources: {
    'fixture.search': {
      config: {
        endpoint: 'https://example.com/',
        credentialConfigured: true,
        options: { nested: [1, '中', null] },
      },
      credential: 'encrypted-reference',
      revision: 9,
    },
  },
  plugins: [pluginRecord],
};
const branch57 = (tip: string) =>
  migrations.filter((entry) => entry.id < '0057' || entry.id === tip);

async function seed57(db: DatabaseSync, tip: string) {
  await legacy(db, 56);
  const store = createRepositories(db);
  store.interruptRuns('process-interrupted');
  db.prepare('INSERT INTO web_search_settings VALUES (1, ?)').run(JSON.stringify(legacySearch));
  await migrateDatabase(
    db,
    branch57(tip),
    () => {},
    async () => {},
  );
  if (tip === recoveryTip) {
    store.beginRun({
      sessionId: 'session',
      runId: 'recovery-run',
      requestKey: 'recovery-request',
      inputMessageId: 'recovery-in',
      outputMessageId: 'recovery-out',
      content: '保留恢复事实',
    });
    const initial: ModelAttempt = {
      attemptId: 'attempt',
      runId: 'recovery-run',
      sessionId: 'session',
      stepId: 'recovery-step',
      stepOrdinal: 0,
      attempt: 1,
      maxAttempts: 3,
      providerId: 'test',
      providerName: 'test',
      modelId: 'model',
      modelName: 'model',
      protocol: 'anthropic',
      status: 'requesting',
      startedAt: 1,
      finishedAt: null,
      outputCommitted: false,
      reasoningRecoveryAllowed: true,
      failure: null,
      response: emptyModelResponse(),
      usage: null,
    };
    store.saveModelAttempt(initial);
    store.saveModelAttempt({
      ...initial,
      status: 'failed',
      finishedAt: 2,
      outputCommitted: true,
      outputKind: 'reasoning',
      failure: {
        phase: 'stream',
        category: 'network',
        retryable: true,
        providerCode: null,
        message: 'connection closed',
      },
    });
    const waiting = {
      runId: initial.runId,
      stepId: initial.stepId,
      attemptId: initial.attemptId,
      attempt: 1,
      maxAttempts: 3,
      state: 'waiting' as const,
      category: 'network' as const,
      statusCode: null,
      stopReason: null,
      nextAttemptAt: Date.now() + 100,
    };
    store.saveModelRetryState({ ...waiting, state: 'requesting', nextAttemptAt: null });
    const part: ChatMessagePart = {
      partId: 'reasoning',
      kind: 'reasoning',
      ordinal: 0,
      text: '保留失败思考',
      state: 'complete',
      startedAt: 1,
      endedAt: 2,
      attemptId: initial.attemptId,
    };
    store.saveOutput({ runId: initial.runId, revision: 1, parts: [part] });
    store.recoverModelAttempt({
      runId: initial.runId,
      attemptId: initial.attemptId,
      revision: 2,
      parts: [part],
      retryState: waiting,
    });
    store.interruptRuns('process-interrupted');
  }
}

function snapshot57(db: DatabaseSync) {
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
  const has = (table: string) =>
    !!db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(table);
  return {
    ledger: rows('_limea_migrations'),
    search: rows('web_search_settings'),
    plugins: has('plugin_settings') ? rows('plugin_settings') : null,
    facts: {
      sessions: rows('sessions').map(
        ({
          project_revision: projectRevision = null,
          auto_title_state: autoTitleState = 'unavailable',
          ...session
        }) => ({
          ...session,
          project_revision: projectRevision,
          auto_title_state: autoTitleState,
        }),
      ),
      runs: rows('runs').map(({ project_roots: projectRoots = null, ...run }) => ({
        ...run,
        project_roots: projectRoots,
      })),
      messages: rows('messages'),
      // 新列在旧插件分支仅能补 NULL；其余已有列原样保留。
      parts: rows('message_parts').map(({ attempt_id: attemptId = null, ...part }) => ({
        ...part,
        attempt_id: attemptId,
      })),
      tools: rows('tool_executions'),
      attempts: rows('model_attempts'),
      retry: rows('model_retry_states'),
      recoveries: has('model_attempt_recoveries') ? rows('model_attempt_recoveries') : [],
    },
  };
}

function verify57(db: DatabaseSync, before: ReturnType<typeof snapshot57>) {
  const current = snapshot57(db);
  assert.deepEqual(
    current.ledger.map((row) => row['id']),
    migrations.map((migration) => migration.id),
  );
  assert.deepEqual(
    current.ledger.filter((row) => before.ledger.some((old) => old['id'] === row['id'])),
    before.ledger,
  );
  assert.deepEqual(current.facts, before.facts);
  assert.equal(checkLedger(db, migrations).length, migrations.length);
  assert.equal(db.prepare('PRAGMA integrity_check').get()!['integrity_check'], 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  const { plugins, ...search } = legacySearch;
  const store = createRepositories(db);
  assert.deepEqual(store.getPluginState(), { revision: 17, plugins });
  assert.deepEqual(store.getSearchState(), search);
  if (before.facts.recoveries.length) {
    assert.equal(store.getMessage('recovery-out')!.parts[0]!.recoveryExcluded, true);
    assert.equal(store.getModelRetryState('recovery-run')!.state, 'interrupted');
  }
}

for (const tip of [pluginTip, recoveryTip]) {
  test(`双 0057：${tip} 升级保留原账本、工具、恢复事实和插件状态，备份可核验且重启不重放`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-dual57-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let before;
      try {
        await seed57(old, tip);
        before = snapshot57(old);
      } finally {
        old.close();
      }
      const upgraded = await openDatabase({ databasePath, migrationsDirectory: resources });
      upgraded.close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      const backup = new DatabaseSync(join(directory, 'backups', backups[0]!), { readOnly: true });
      try {
        assert.deepEqual(snapshot57(backup), before);
        assert.deepEqual(
          checkLedger(backup, migrations).map((row) => row.id),
          branch57(tip).map((entry) => entry.id),
        );
      } finally {
        backup.close();
      }
      const current = new DatabaseSync(databasePath);
      let after;
      try {
        verify57(current, before);
        after = snapshot57(current);
      } finally {
        current.close();
      }
      const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
      reopened.close();
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
      const again = new DatabaseSync(databasePath, { readOnly: true });
      try {
        assert.deepEqual(snapshot57(again), after);
      } finally {
        again.close();
      }
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-dual57-upgrade-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test(`双 0057：${tip} 备份和 SQL 失败均保留原状态，解除故障后只补缺少迁移`, async () => {
    const db = new DatabaseSync(':memory:');
    try {
      await seed57(db, tip);
      const before = snapshot57(db);
      const missing = tip === pluginTip ? recoveryTip : pluginTip;
      const upgrade = (backup: () => Promise<void>) =>
        migrateDatabase(db, migrations, () => {}, backup);
      await assert.rejects(
        upgrade(async () => {
          throw new Error('备份失败');
        }),
        /备份失败/,
      );
      assert.deepEqual(snapshot57(db), before);
      db.exec(`CREATE TRIGGER fail_dual57 BEFORE INSERT ON _limea_migrations
        WHEN NEW.id='${missing}' BEGIN SELECT RAISE(ABORT,'补齐失败'); END`);
      const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
      await assert.rejects(
        upgrade(async () => {}),
        /补齐失败/,
      );
      assert.deepEqual(snapshot57(db), before);
      assert.deepEqual(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(), schema);
      assert.equal(db.prepare('PRAGMA foreign_keys').get()!['foreign_keys'], 1);
      db.exec('DROP TRIGGER fail_dual57');
      await upgrade(async () => {});
      verify57(db, before);
    } finally {
      db.close();
    }
  });
}

for (const [label, mutation] of [
  ['公共历史缺号', "DELETE FROM _limea_migrations WHERE id='0056_context_compaction_reconcile'"],
  [
    '既有摘要篡改',
    "UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id LIKE '0057_%'",
  ],
  ['未来缺号历史', "INSERT INTO _limea_migrations VALUES ('0058_future',printf('%064d',0),1,0)"],
] as const) {
  for (const tip of [pluginTip, recoveryTip]) {
    test(`双 0057：${tip} 拒绝${label}，不开始备份或改写数据`, async () => {
      const db = new DatabaseSync(':memory:');
      try {
        await seed57(db, tip);
        db.exec(mutation);
        const before = snapshot57(db);
        await assert.rejects(
          migrateDatabase(
            db,
            migrations,
            () => {},
            async () => assert.fail('不得开始备份'),
          ),
          /迁移历史不兼容/,
        );
        assert.deepEqual(snapshot57(db), before);
      } finally {
        db.close();
      }
    });
  }
}

test('双 0057：思考恢复分支兼容必须携带两份精确冻结资源，未来合法版本也不能豁免缺号', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await seed57(db, recoveryTip);
    for (const id of [pluginTip, recoveryTip]) {
      assert.throws(
        () =>
          checkLedger(
            db,
            migrations.map((entry) =>
              entry.id === id ? { ...entry, checksum: '0'.repeat(64) } : entry,
            ),
          ),
        /迁移历史不兼容/,
      );
    }
    const future = {
      id: '0058_future',
      sql: 'SELECT 1;',
      checksum: createHash('sha256').update('SELECT 1;').digest('hex'),
    };
    db.prepare('INSERT INTO _limea_migrations VALUES (?, ?, 1, 0)').run(future.id, future.checksum);
    assert.throws(() => checkLedger(db, [...migrations, future]), /迁移历史不兼容/);
  } finally {
    db.close();
  }
});

const todoistTip = '0100_todoist_connections';
const teamMemberTip = '0101_team_member_list';
const teamSkillTip = '0102_team_character_skills';
const branch100 = (tip: string) =>
  migrations.filter(
    ({ id }) =>
      id < '0100' || (tip === todoistTip ? id === todoistTip : id !== todoistTip && id <= tip),
  );

async function seed100(db: DatabaseSync, tip: string) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    branch100(tip),
    () => {},
    async () => {},
  );
  const store = createRepositories(db);
  store.beginRun({
    sessionId: 'prior-session',
    runId: 'prior-run',
    requestKey: 'prior-request',
    inputMessageId: 'prior-input',
    outputMessageId: 'prior-output',
    createSession: true,
    content: '保留原有运行',
  });
  store.beginModelStep({ runId: 'prior-run', stepId: 'prior-step', ordinal: 0 });
  store.beginTool({
    executionId: 'prior-execution',
    runId: 'prior-run',
    stepId: 'prior-step',
    callId: 'prior-call',
    messageId: 'prior-output',
    partId: 'prior-tool-part',
    name: 'Read',
    ordinal: 0,
    revision: 1,
    parts: [],
  });
  store.finishModelStep('prior-step');
  store.queueTool({ executionId: 'prior-execution', input: { file_path: 'missing.txt' } });
  store.claimTool('prior-execution');
  store.finishTool({
    executionId: 'prior-execution',
    status: 'failed',
    errorCode: 'read-io-failed',
  });
  store.finishRun({ runId: 'prior-run', revision: 2, content: '已有回复', status: 'completed' });
  db.prepare(
    "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at,registration) VALUES (?,?,?,?,?,'failed',1,?)",
  ).run(
    'prior-execution',
    'prior-run',
    'prior-connection',
    1,
    'a'.repeat(64),
    tip === todoistTip ? 'todoist' : 'notion',
  );
  if (tip === todoistTip) {
    db.prepare('INSERT INTO todoist_connection_state VALUES (1, ?)').run('{"revision":7}');
    db.prepare('INSERT INTO todoist_connection_run_bindings VALUES (?, ?)').run('prior-run', '{}');
  }
  if (tip === teamSkillTip) {
    store.initializeCharacterLibrary([
      {
        summary: {
          characterId: BLANK_CHARACTER_ID,
          revision: 1,
          name: '助理',
          description: '',
          version: '1',
          builtin: true,
          avatar: null,
          cover: null,
        },
        runtime: { soul: '', worldbook: [] },
        archive: new Uint8Array(),
      },
    ]);
    db.prepare('INSERT INTO team_character_skills VALUES (?,?,?,?)').run(
      BLANK_CHARACTER_ID,
      'limea-guide',
      'official',
      'b'.repeat(64),
    );
  }
}

function snapshot100(db: DatabaseSync, tip: string) {
  return {
    ledger: db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(),
    facts: {
      execution: db.prepare('SELECT * FROM tool_executions').all(),
      audit: db.prepare('SELECT * FROM connection_writes').all(),
      todoist:
        tip === todoistTip
          ? {
              state: db.prepare('SELECT * FROM todoist_connection_state').all(),
              binding: db.prepare('SELECT * FROM todoist_connection_run_bindings').all(),
            }
          : null,
      skill: tip === teamSkillTip ? db.prepare('SELECT * FROM team_character_skills').all() : null,
    },
  };
}

for (const tip of [todoistTip, teamMemberTip, teamSkillTip]) {
  test('双 0100：' + tip + ' 备份并升级，保留原账本和工具、审计及绑定', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-dual100-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let before: ReturnType<typeof snapshot100>;
      try {
        await seed100(old, tip);
        before = snapshot100(old, tip);
      } finally {
        old.close();
      }
      const open = () => openDatabase({ databasePath, migrationsDirectory: resources });
      (await open()).close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      using backup = new DatabaseSync(join(directory, 'backups', backups[0]!), { readOnly: true });
      assert.deepEqual(snapshot100(backup, tip), before);
      assert.deepEqual(
        checkLedger(backup, migrations).map(({ id }) => id),
        branch100(tip).map(({ id }) => id),
      );

      function verify() {
        using db = new DatabaseSync(databasePath, { readOnly: true });
        const current = snapshot100(db, tip);
        assert.deepEqual(current.facts, before.facts);
        assert.deepEqual(
          current.ledger.filter(({ id }) => before.ledger.some((old) => old['id'] === id)),
          before.ledger,
        );
        assert.deepEqual(
          checkLedger(db, migrations).map(({ id }) => id),
          migrations.map(({ id }) => id),
        );
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        return current;
      }
      const after = verify();
      (await open()).close();
      assert.deepEqual(verify(), after);
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-dual100-upgrade-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

for (const tip of [todoistTip, teamSkillTip]) {
  test('双 0100：' + tip + ' 拒绝未核实资源、缺号及账本摘要变化', async () => {
    using db = new DatabaseSync(':memory:');
    await seed100(db, tip);
    const companion = tip === todoistTip ? teamSkillTip : todoistTip;
    const changed = migrations.map((entry) =>
      entry.id === companion ? { ...entry, checksum: '0'.repeat(64) } : entry,
    );
    assert.throws(() => checkLedger(db, changed), /迁移历史不兼容/);
    db.exec('SAVEPOINT altered_ledger');
    db.prepare('UPDATE _limea_migrations SET checksum=? WHERE id=?').run('0'.repeat(64), tip);
    assert.throws(() => checkLedger(db, migrations), /迁移历史不兼容/);
    db.exec('ROLLBACK TO altered_ledger; RELEASE altered_ledger');
    db.prepare('DELETE FROM _limea_migrations WHERE id=?').run(
      tip === todoistTip ? '0099_project_dispatch_bindings' : teamMemberTip,
    );
    assert.throws(() => checkLedger(db, migrations), /迁移历史不兼容/);
  });
}

const speechReferenceTip = '0119_speech_reference_audio';
const externalWorkActivityTip = '0120_external_work_activity';
const externalWorkBootTip = '0121_external_work_host_boot';
const branch119 = (tip: string) =>
  migrations.filter(
    ({ id }) =>
      id < '0119' ||
      (tip === speechReferenceTip
        ? id === speechReferenceTip
        : id !== speechReferenceTip && id <= tip),
  );

async function seed119(db: DatabaseSync, tip: string) {
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    branch119(tip),
    () => {},
    async () => {},
  );
  if (tip === speechReferenceTip) {
    db.prepare(
      'INSERT INTO speech_reference_audio(reference, profile_id, format, audio) VALUES (?,?,?,?)',
    ).run('ref-1', 'profile-1', 'wav', new Uint8Array([1, 2, 3, 4]));
  }
}

function snapshot119(db: DatabaseSync, tip: string) {
  return {
    ledger: db.prepare('SELECT * FROM _limea_migrations ORDER BY id').all(),
    speechAudio:
      tip === speechReferenceTip
        ? db
            .prepare(
              'SELECT reference, profile_id, format, length(audio) AS bytes FROM speech_reference_audio',
            )
            .all()
        : null,
  };
}

for (const tip of [speechReferenceTip, externalWorkActivityTip, externalWorkBootTip]) {
  test('双 0119：' + tip + ' 备份并升级，保留原账本和参考音频数据', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-dual119-upgrade-'));
    const databasePath = join(directory, 'limea.sqlite');
    try {
      const old = new DatabaseSync(databasePath);
      let before: ReturnType<typeof snapshot119>;
      try {
        await seed119(old, tip);
        before = snapshot119(old, tip);
      } finally {
        old.close();
      }
      const open = () => openDatabase({ databasePath, migrationsDirectory: resources });
      (await open()).close();
      const backups = await readdir(join(directory, 'backups'));
      assert.equal(backups.length, 1);
      using backup = new DatabaseSync(join(directory, 'backups', backups[0]!), { readOnly: true });
      assert.deepEqual(snapshot119(backup, tip), before);
      assert.deepEqual(
        checkLedger(backup, migrations).map(({ id }) => id),
        branch119(tip).map(({ id }) => id),
      );

      function verify() {
        using db = new DatabaseSync(databasePath, { readOnly: true });
        const current = snapshot119(db, tip);
        assert.deepEqual(current.speechAudio, before.speechAudio);
        assert.deepEqual(
          current.ledger.filter(({ id }) => before.ledger.some((old) => old['id'] === id)),
          before.ledger,
        );
        assert.deepEqual(
          checkLedger(db, migrations).map(({ id }) => id),
          migrations.map(({ id }) => id),
        );
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        return current;
      }
      const after = verify();
      (await open()).close();
      assert.deepEqual(verify(), after);
      assert.deepEqual(await readdir(join(directory, 'backups')), backups);
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-dual119-upgrade-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

for (const tip of [speechReferenceTip, externalWorkBootTip]) {
  test('双 0119：' + tip + ' 拒绝未核实资源、缺号及账本摘要变化', async () => {
    using db = new DatabaseSync(':memory:');
    await seed119(db, tip);
    const companion = tip === speechReferenceTip ? externalWorkBootTip : speechReferenceTip;
    const changed = migrations.map((entry) =>
      entry.id === companion ? { ...entry, checksum: '0'.repeat(64) } : entry,
    );
    assert.throws(() => checkLedger(db, changed), /迁移历史不兼容/);
    db.exec('SAVEPOINT altered_ledger');
    db.prepare('UPDATE _limea_migrations SET checksum=? WHERE id=?').run('0'.repeat(64), tip);
    assert.throws(() => checkLedger(db, migrations), /迁移历史不兼容/);
    db.exec('ROLLBACK TO altered_ledger; RELEASE altered_ledger');
    db.prepare('DELETE FROM _limea_migrations WHERE id=?').run(
      tip === speechReferenceTip ? '0118_session_auto_titles' : externalWorkActivityTip,
    );
    assert.throws(() => checkLedger(db, migrations), /迁移历史不兼容/);
  });
}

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
      history(48),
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

test('内置子代理预设升级为英文，只改写未被用户编辑的字段', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      history(66),
      () => {},
      async () => {},
    );
    const presets = [
      {
        id: 'explore',
        name: '调研分析',
        description: '查找资料、梳理现状，提供证据与结论。',
        instructions: '调查任务，提供具体证据与结论。',
      },
      {
        id: 'review',
        name: '我的审查',
        description: '检查问题与风险，核对结果与验证缺口。',
        instructions: '优先发现可复现的问题、回归和验证缺口，提供文件位置与证据。',
      },
      {
        id: 'execute',
        name: '通用助手',
        description: '按项目需要处理综合任务。',
        instructions: '完成明确的子任务，核对文件最新内容，验证后报告改动与限制。',
      },
      {
        id: 'custom_00000000-0000-0000-0000-000000000000',
        name: '我的助手',
        description: '查找资料、梳理现状，提供证据与结论。',
        instructions: '调查任务，提供具体证据与结论。',
      },
    ].map((preset) => ({ ...preset, modelId: null, reasoningLevel: null, tools: ['Read'] }));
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
    assert.deepEqual(
      settings.presets.map(({ name, description, instructions }) => ({
        name,
        description,
        instructions,
      })),
      [
        {
          name: 'Research and analysis',
          description: 'Find sources, map the current state, and back conclusions with evidence.',
          instructions: 'Investigate the task and provide concrete evidence and conclusions.',
        },
        {
          name: '我的审查',
          description:
            'Check for issues and risks, verify results, and identify verification gaps.',
          instructions:
            'Focus on finding reproducible issues, regressions, and verification gaps; provide file locations and evidence.',
        },
        {
          name: 'General assistant',
          description: '按项目需要处理综合任务。',
          instructions:
            'Complete the scoped subtask, read the latest file contents, and report changes and limitations after verification.',
        },
        {
          name: '我的助手',
          description: '查找资料、梳理现状，提供证据与结论。',
          instructions: '调查任务，提供具体证据与结论。',
        },
      ],
    );
    assert.deepEqual(
      settings.presets.map(({ tools, modelId, reasoningLevel }) => ({
        tools,
        modelId,
        reasoningLevel,
      })),
      presets.map(({ tools, modelId, reasoningLevel }) => ({
        tools,
        modelId,
        reasoningLevel,
      })),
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
    // Historical approvals did not capture a role; do not assign today's role to them on upgrade.
    assert.deepEqual(
      db
        .prepare('SELECT * FROM tool_approvals ORDER BY approval_id')
        .all()
        .map((row) => ({ ...row })),
      // 旧审批没有来源，升级后保持为空，不被追认为沙箱拦截触发。
      before.map((row) => ({ ...row, actor_name: null, origin: null })),
    );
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

test('图片标注表：复合外键、级联删除与 JSON 约束在真实迁移后生效', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-annotations-'));
  const db = new DatabaseSync(join(directory, 'annotations.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys=ON');
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    // runs 与 messages 互相引用，两条外键都是 DEFERRABLE，必须放在同一事务里插入。
    db.exec('BEGIN');
    db.prepare(
      'INSERT INTO sessions(session_id, title, created_at, updated_at) VALUES(?,?,?,?)',
    ).run('session-1', '标注', 1, 1);
    db.prepare(
      'INSERT INTO runs(run_id, session_id, request_key, input_message_id, output_message_id, status, started_at, finished_at) VALUES(?,?,?,?,?,?,?,?)',
    ).run('run-1', 'session-1', 'request-1', 'user-1', 'assistant-1', 'running', 1, null);
    db.prepare(
      'INSERT INTO messages(message_id, session_id, run_id, sequence, role, status, revision, content, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run('user-1', 'session-1', 'run-1', 1, 'user', 'complete', 0, '看图', 1, 1);
    db.prepare(
      'INSERT INTO messages(message_id, session_id, run_id, sequence, role, status, revision, content, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run('assistant-1', 'session-1', 'run-1', 2, 'assistant', 'complete', 0, '', 1, 1);
    db.prepare(
      'INSERT INTO message_images(message_id, source, metadata_json, sha256) VALUES(?,?,?,NULL)',
    ).run('assistant-1', 'draft.png', '{}');
    db.exec('COMMIT');
    const insert = (document: string) =>
      db
        .prepare(
          'INSERT INTO image_annotations(message_id, source, document_json, bytes, last_accessed, updated_at) VALUES(?,?,?,?,?,?)',
        )
        .run('assistant-1', 'draft.png', document, 0, 1, 1);
    insert('{"version":1,"items":[]}');
    assert.throws(
      () => insert('{"version":1,"items":[]}'),
      /UNIQUE|PRIMARY KEY|constraint/i,
      '同一快照只能有一份标注',
    );
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO image_annotations(message_id, source, document_json, bytes, last_accessed, updated_at) VALUES(?,?,?,?,?,?)',
          )
          .run('assistant-9', 'draft.png', '{"version":1,"items":[]}', 0, 1, 1),
      /FOREIGN KEY/i,
      '父记录不存在时拒绝',
    );
    assert.throws(() => insert('not-json'), /CHECK/i, '非法 JSON 被拒');
    assert.throws(
      () => insert(`{"padding":"${'a'.repeat(262_145)}"}`),
      /CHECK/i,
      '超过 256 KiB 被拒',
    );
    db.prepare('DELETE FROM message_images WHERE message_id = ? AND source = ?').run(
      'assistant-1',
      'draft.png',
    );
    assert.equal(
      (db.prepare('SELECT count(*) AS count FROM image_annotations').get() as { count: number })
        .count,
      0,
      '删除快照记录时标注随之级联清理',
    );
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
