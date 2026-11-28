import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './open-database.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamScheduleInputId } from '../../shared/contracts/team-notice.ts';

const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

async function temporary(action: (databasePath: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-morning-brief-db-'));
  try {
    await action(join(directory, 'test.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function seedDirectSession(db: DatabaseSync, characterId: string, now: number) {
  const sessionId = teamDirectSessionId(characterId);
  db.prepare(
    `INSERT OR IGNORE INTO sessions(session_id,title,created_at,updated_at,is_unread)
     VALUES(?,?,?,?,0)`,
  ).run(sessionId, `DM ${characterId}`, now, now);
  db.prepare(
    `INSERT OR IGNORE INTO conversation_characters(session_id,character_id,revision)
     VALUES(?,?,1)`,
  ).run(sessionId, characterId);
  return sessionId;
}

function seedCharacter(db: DatabaseSync, characterId: string, name: string) {
  db.prepare(
    `INSERT OR IGNORE INTO character_library(character_id,latest_revision) VALUES(?,1)`,
  ).run(characterId);
  db.prepare(
    `INSERT OR IGNORE INTO character_revisions(character_id,revision,summary,runtime,archive)
     VALUES(?,1,?,'{}',?)`,
  ).run(characterId, JSON.stringify({ name }), new Uint8Array());
}

test('0113 迁移：晨报预设读写与跨列不变量校验', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    const raw = new DatabaseSync(databasePath);
    try {
      const { store } = database;
      const now = Date.now();
      seedDirectSession(raw, BLANK_CHARACTER_ID, now);

      // 缺少 ownerCharacterId 的晨报必须被拒绝
      assert.throws(
        () =>
          store.insertAutomation({
            automationId: 'mb-no-owner',
            title: '每日晨报',
            prompt: '汇报今日摘要',
            cronExpr: '30 8 * * 1-5',
            workspaceId: null,
            permissionMode: 'auto',
            origin: 'page',
            recurring: true,
            nextRunAt: now + 60_000,
            now,
            presetKind: 'morning-brief',
            presetConfig: { includeWeather: true },
          }),
        /必须绑定团队私聊成员/,
      );

      // 非晨报任务写入 presetConfig 必须被拒绝
      assert.throws(
        () =>
          store.insertAutomation({
            automationId: 'normal-with-config',
            title: '普通任务',
            prompt: '测试',
            cronExpr: '30 8 * * 1-5',
            workspaceId: null,
            permissionMode: 'auto',
            origin: 'page',
            recurring: true,
            nextRunAt: now + 60_000,
            now,
            presetConfig: { includeWeather: false },
          }),
        /仅晨报预设/,
      );

      // 合法晨报写入与更新
      const created = store.insertAutomation({
        automationId: 'mb-assistant',
        ownerCharacterId: BLANK_CHARACTER_ID,
        title: '每日晨报',
        prompt: '汇报今日摘要',
        cronExpr: '30 8 * * 1-5',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        nextRunAt: now + 60_000,
        now,
        presetKind: 'morning-brief',
        presetConfig: { includeWeather: true },
      });
      assert.equal(created.presetKind, 'morning-brief');
      assert.deepEqual(created.presetConfig, { includeWeather: true });
      assert.equal(created.ownerCharacterId, BLANK_CHARACTER_ID);
      assert.equal(created.groupRoomId, undefined);

      const updated = store.updateAutomation({
        automationId: 'mb-assistant',
        presetConfig: { includeWeather: false },
        now: now + 1000,
      });
      assert.deepEqual(updated.presetConfig, { includeWeather: false });

      // 数据库单列 CHECK 拒绝未知 preset_kind
      assert.throws(() =>
        raw.exec(`UPDATE automations SET preset_kind='unknown' WHERE automation_id='mb-assistant'`),
      );
    } finally {
      raw.close();
      database.close();
    }
  });
});

test('晨报未读防堆积：is_unread=1 且末次运行为本晨报时记 skipped，清零未读后次日正常认领', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    const raw = new DatabaseSync(databasePath);
    try {
      const { store } = database;
      const day1 = new Date(2026, 4, 11, 8, 30, 0, 0).getTime(); // Monday 08:30
      const sessionId = seedDirectSession(raw, BLANK_CHARACTER_ID, day1 - 10_000);

      store.insertAutomation({
        automationId: 'mb-1',
        ownerCharacterId: BLANK_CHARACTER_ID,
        title: '每日晨报',
        prompt: '早安',
        cronExpr: '30 8 * * *',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        nextRunAt: day1,
        now: day1 - 10_000,
        presetKind: 'morning-brief',
        presetConfig: { includeWeather: false },
      });

      // 第 1 天正常认领并模拟运行完成（置 is_unread = 1）
      const claims1 = store.claimDueAutomations({ now: day1, misfireGraceMs: 60_000 });
      assert.equal(claims1.length, 1);
      const run1 = claims1[0]!.run;
      const inputId1 = teamScheduleInputId(run1.runId);
      store.beginRun({
        sessionId,
        runId: 'chat-run-1',
        requestKey: `session-input:${inputId1}`,
        inputMessageId: inputId1,
        outputMessageId: 'out-1',
        content: 'trigger',
        modelRef: 'test/model',
      });
      raw
        .prepare(`UPDATE runs SET status='completed', finished_at=? WHERE run_id='chat-run-1'`)
        .run(day1 + 5000);
      raw.prepare(`UPDATE sessions SET is_unread=1 WHERE session_id=?`).run(sessionId);

      // 第 2 天仍未读：应跳过并写入 skipped 台账，同时推进 next_run_at
      const day2 = new Date(2026, 4, 12, 8, 30, 0, 0).getTime();
      const claims2 = store.claimDueAutomations({ now: day2, misfireGraceMs: 60_000 });
      assert.equal(claims2.length, 0);
      const runsAfterDay2 = store.listAutomationRuns({ automationId: 'mb-1', limit: 10 }).items;
      const skippedRun = runsAfterDay2.find((item) => item.runId === `mb-1:${day2}`);
      assert.equal(skippedRun?.dispatchStatus, 'skipped');
      const planAfterDay2 = store.getAutomation('mb-1')!;
      assert.ok((planAfterDay2.nextRunAt ?? 0) > day2);

      // 用户打开私聊清除 is_unread = 0 后，第 3 天正常认领
      raw.prepare(`UPDATE sessions SET is_unread=0 WHERE session_id=?`).run(sessionId);
      const day3 = new Date(2026, 4, 13, 8, 30, 0, 0).getTime();
      const claims3 = store.claimDueAutomations({ now: day3, misfireGraceMs: 60_000 });
      assert.equal(claims3.length, 1);
      assert.equal(claims3[0]!.run.runId, `mb-1:${day3}`);
    } finally {
      raw.close();
      database.close();
    }
  });
});

test('晨报错过时间窗口不补发，且角色离开公司后自动暂停并撤回排队输入', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    const raw = new DatabaseSync(databasePath);
    try {
      const { store } = database;
      const now = new Date(2026, 4, 11, 8, 30, 0, 0).getTime();
      seedCharacter(raw, 'char-a', '小晴');
      raw
        .prepare(`INSERT INTO team_company_roster(singleton,assistant_id) VALUES(1,?)`)
        .run(BLANK_CHARACTER_ID);
      raw.prepare(`INSERT INTO team_company_members(character_id) VALUES('char-a')`).run();
      seedDirectSession(raw, 'char-a', now - 10_000);

      store.insertAutomation({
        automationId: 'mb-char-a',
        ownerCharacterId: 'char-a',
        title: '每日晨报',
        prompt: '早安',
        cronExpr: '30 8 * * *',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        nextRunAt: now,
        now: now - 10_000,
        presetKind: 'morning-brief',
        presetConfig: { includeWeather: false },
      });

      // 错过 60 秒窗口（延迟 5 分钟）：记 skipped，不补发
      const late = now + 5 * 60_000;
      const missedClaims = store.claimDueAutomations({ now: late, misfireGraceMs: 60_000 });
      assert.equal(missedClaims.length, 0);
      const missedRun = store
        .listAutomationRuns({ automationId: 'mb-char-a', limit: 10 })
        .items.find((item) => item.runId === `mb-char-a:${now}`);
      assert.equal(missedRun?.dispatchStatus, 'skipped');

      // 次日到点进入排队，随后角色离开公司：应自动暂停计划并撤回排队输入
      const day2 = new Date(2026, 4, 12, 8, 30, 0, 0).getTime();
      const claims = store.claimDueAutomations({ now: day2, misfireGraceMs: 60_000 });
      assert.equal(claims.length, 1);
      raw.prepare(`DELETE FROM team_company_members WHERE character_id='char-a'`).run();
      store.claimDueAutomations({ now: day2 + 1000, misfireGraceMs: 60_000 });

      const paused = store.getAutomation('mb-char-a')!;
      assert.equal(paused.lifecycleStatus, 'paused');
      const withdrawn = store
        .listAutomationRuns({ automationId: 'mb-char-a', limit: 10 })
        .items.find((item) => item.runId === `mb-char-a:${day2}`);
      assert.equal(withdrawn?.dispatchStatus, 'skipped');
    } finally {
      raw.close();
      database.close();
    }
  });
});

test('getMorningBriefSnapshot：严格隔离其他角色私聊正文、题面、审批路径与交办指令', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    const raw = new DatabaseSync(databasePath);
    try {
      const { store } = database;
      const now = new Date(2026, 4, 11, 8, 30, 0, 0).getTime();
      for (const [id, name] of [
        ['char-a', '小晴'],
        ['char-b', '小风'],
      ] as const) {
        seedCharacter(raw, id, name);
      }
      raw
        .prepare(`INSERT INTO team_company_roster(singleton,assistant_id) VALUES(1,?)`)
        .run(BLANK_CHARACTER_ID);
      raw
        .prepare(`INSERT INTO team_company_members(character_id) VALUES('char-a'),('char-b')`)
        .run();
      const sessionA = seedDirectSession(raw, 'char-a', now - 10_000);
      const sessionB = seedDirectSession(raw, 'char-b', now - 10_000);

      // 写入角色 B 的私密消息（绝不能出现在 A 的晨报快照里）
      store.beginRun({
        sessionId: sessionB,
        runId: 'run-b',
        requestKey: 'req-b',
        inputMessageId: 'secret-b',
        outputMessageId: 'out-b',
        content: 'ROLE_B_PRIVATE_SECRET_CONTENT',
        modelRef: 'test/model',
      });

      // 创建角色 A 晨报和当日工作任务（含敏感 prompt）
      store.insertAutomation({
        automationId: 'mb-a',
        ownerCharacterId: 'char-a',
        title: '每日晨报',
        prompt: '早安',
        cronExpr: '30 8 * * *',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        nextRunAt: now,
        now: now - 10_000,
        presetKind: 'morning-brief',
        presetConfig: { includeWeather: true },
      });
      store.insertAutomation({
        automationId: 'work-today',
        title: '整理周报',
        prompt: 'WORK_SECRET_PROMPT_DO_NOT_LEAK',
        cronExpr: '0 10 * * *',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        nextRunAt: now + 90 * 60_000,
        now: now - 10_000,
      });

      const claims = store.claimDueAutomations({ now, misfireGraceMs: 60_000 });
      assert.equal(claims.length, 1);
      const inputId = teamScheduleInputId(claims[0]!.run.runId);

      // 正确角色 A 会话能拿到快照，角色 B 会话拿不到
      assert.equal(store.getMorningBriefSnapshot({ inputId, sessionId: sessionB, now }), null);
      const snapshot = store.getMorningBriefSnapshot({ inputId, sessionId: sessionA, now });
      assert.ok(snapshot);
      const serialized = JSON.stringify(snapshot);
      assert.doesNotMatch(serialized, /ROLE_B_PRIVATE_SECRET_CONTENT/);
      assert.doesNotMatch(serialized, /WORK_SECRET_PROMPT_DO_NOT_LEAK/);
      assert.equal(snapshot.todayAutomations.length, 1);
      assert.equal(snapshot.todayAutomations[0]?.title, '整理周报');
    } finally {
      raw.close();
      database.close();
    }
  });
});
