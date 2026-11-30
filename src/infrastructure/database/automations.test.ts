import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sessionIdForRequest } from '../../application/conversations/request-session-id.ts';
import { AUTOMATION_NO_MODEL_ERROR } from '../../shared/contracts/automations.ts';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.ts';
import type { AutomationInsert } from '../../application/ports/automation-store.ts';
import type { AutomationStore } from '../../application/ports/automation-store.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src/infrastructure/database/migrations');
const GRACE_MS = 60_000;

type SyncStore = {
  [Key in keyof AutomationStore]: (
    ...args: Parameters<AutomationStore[Key]>
  ) => Awaited<ReturnType<AutomationStore[Key]>>;
};

async function temporary(action: (databasePath: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-automations-'));
  try {
    await action(join(directory, 'limea.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function insertInput(overrides: Partial<AutomationInsert> & { now: number }): AutomationInsert {
  const { now } = overrides;
  return {
    automationId: 'a1',
    title: '每日提醒',
    prompt: '整理今日待办',
    cronExpr: '0 9 * * *',
    scheduleRule: { unit: 'daily', interval: 1, hour: 9, minute: 0, anchorAt: now },
    workspaceId: null,
    permissionMode: 'auto',
    origin: 'page',
    recurring: true,
    nextRunAt: now - 1_000,
    ...overrides,
  };
}

test('定时任务：建查改删与 scheduleRule 往返', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      const created = store.insertAutomation(insertInput({ now }));
      assert.equal(created.automationId, 'a1');
      assert.equal(created.scheduleRule?.unit, 'daily');
      assert.equal(created.lifecycleStatus, 'active');
      assert.equal(created.dispatchStatus, 'idle');

      const listed = store.listAutomations();
      assert.equal(listed.length, 1);
      const fetched = store.getAutomation('a1');
      assert.deepEqual(fetched?.scheduleRule, created.scheduleRule);

      const updated = store.updateAutomation({
        automationId: 'a1',
        title: '改标题',
        scheduleRule: null,
        cronExpr: '*/20 * * * *',
        nextRunAt: now + 60_000,
        scheduleChanged: true,
        now,
      });
      assert.equal(updated.title, '改标题');
      assert.equal(updated.scheduleRule, undefined);
      assert.equal(updated.cronExpr, '*/20 * * * *');
      assert.equal(updated.nextRunAt, now + 60_000);

      store.deleteAutomation('a1');
      assert.equal(store.getAutomation('a1'), null);
      assert.deepEqual(store.listAutomations(), []);
    } finally {
      database.close();
    }
  });
});

test('定时任务：到期认领建台账并推进 nextRunAt，不重复认领', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      store.insertAutomation(insertInput({ now, nextRunAt: now - 30_000 }));

      const claims = store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
      assert.equal(claims.length, 1);
      assert.equal(claims[0]!.run.trigger, 'schedule');
      assert.equal(claims[0]!.run.scheduledAt, now - 30_000);
      assert.equal(claims[0]!.run.dispatchStatus, 'claimed');
      const after = store.getAutomation('a1')!;
      assert.equal(after.dispatchStatus, 'claimed');
      assert.ok(after.nextRunAt! > now, '认领后 nextRunAt 应推进到未来');

      // 派发位未释放时不能再次认领。
      assert.deepEqual(store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS }), []);
    } finally {
      database.close();
    }
  });
});

test('定时任务：错过窗口记 skipped 不补跑，有限次跑满直接完成', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      store.insertAutomation(
        insertInput({ automationId: 'missed', now, nextRunAt: now - 10 * GRACE_MS }),
      );
      const claims = store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
      assert.equal(claims.length, 0);
      const missed = store.getAutomation('missed')!;
      assert.equal(missed.dispatchStatus, 'idle');
      assert.ok(missed.nextRunAt! > now, '错过窗口后 nextRunAt 应推进');
      const runs = store.listAutomationRuns({ automationId: 'missed', limit: 10 });
      assert.equal(runs.items.length, 1);
      assert.equal(runs.items[0]!.dispatchStatus, 'skipped');

      // 有限次：手动跑满 maxRuns 后，到期不再派发，直接 completed。
      store.insertAutomation(
        insertInput({
          automationId: 'finite',
          now,
          recurring: false,
          maxRuns: 1,
          scheduleRule: undefined,
          nextRunAt: now - 30_000,
        }),
      );
      const manual = store.insertManualRun({
        automationId: 'finite',
        runId: 'finite:manual:1',
        now,
      })!;
      assert.equal(manual.trigger, 'manual');
      assert.equal(manual.scheduledAt, undefined);
      store.markAutomationDispatched({ runId: 'finite:manual:1', sessionId: 's1', now });
      const finite = store.getAutomation('finite')!;
      assert.equal(finite.runCount, 1);
      assert.equal(finite.lifecycleStatus, 'completed');
      assert.deepEqual(
        store
          .claimDueAutomations({ now, misfireGraceMs: GRACE_MS })
          .filter((claim) => claim.automation.automationId === 'finite'),
        [],
      );
    } finally {
      database.close();
    }
  });
});

test('定时任务：一次性任务派发后收尾，会话结束按 sessionId 结算', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      store.insertAutomation(
        insertInput({
          automationId: 'once',
          now,
          recurring: false,
          maxRuns: 1,
          scheduleRule: undefined,
          cronExpr: '30 9 1 1 *',
          nextRunAt: now - 30_000,
        }),
      );
      const claims = store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
      assert.equal(claims.length, 1);
      const once = store.getAutomation('once')!;
      assert.equal(once.nextRunAt, undefined);
      assert.equal(once.dispatchStatus, 'claimed');

      store.markAutomationDispatched({ runId: claims[0]!.run.runId, sessionId: 'session-1', now });
      const dispatched = store.getAutomation('once')!;
      assert.equal(dispatched.lifecycleStatus, 'completed');
      assert.equal(dispatched.runCount, 1);

      assert.equal(
        store.settleAutomationRun({ sessionId: 'session-1', outcome: 'succeeded', now }),
        true,
      );
      const runs = store.listAutomationRuns({ automationId: 'once', limit: 10 });
      assert.equal(runs.items[0]!.outcome, 'succeeded');
      assert.equal(runs.items[0]!.sessionId, 'session-1');
      assert.equal(store.getAutomation('once')!.dispatchStatus, 'idle');
      // 没有待结算行时返回 false。
      assert.equal(
        store.settleAutomationRun({ sessionId: 'session-1', outcome: 'failed', now }),
        false,
      );
    } finally {
      database.close();
    }
  });
});

test('定时任务：手动运行占位、派发失败退避重试与最终失败重启', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      store.insertAutomation(
        insertInput({ automationId: 'retry', now, nextRunAt: now + 3_600_000 }),
      );

      const run = store.insertManualRun({ automationId: 'retry', runId: 'retry:manual:u1', now })!;
      assert.equal(run.dispatchStatus, 'claimed');
      // 占位期间重复手动运行被拒绝。
      assert.equal(
        store.insertManualRun({ automationId: 'retry', runId: 'retry:manual:u2', now }),
        null,
      );

      const retryAt = now + 60_000;
      store.markAutomationDispatchFailed({
        runId: 'retry:manual:u1',
        error: '无可用模型连接',
        retryAt,
        now,
      });
      let after = store.getAutomation('retry')!;
      assert.equal(after.dispatchStatus, 'failed_to_dispatch');
      assert.equal(after.dispatchAttempts, 1);
      assert.equal(after.retryAt, retryAt);

      // 退避未到时不重试；到期后重新认领同一条台账行。
      assert.deepEqual(store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS }), []);
      const reclaims = store.claimDueAutomations({ now: retryAt, misfireGraceMs: GRACE_MS });
      assert.equal(reclaims.length, 1);
      assert.equal(reclaims[0]!.run.runId, 'retry:manual:u1');

      // 退避耗尽转终态失败，重启后重新排队。
      store.markAutomationDispatchFailed({
        runId: 'retry:manual:u1',
        error: '重试耗尽',
        retryAt: null,
        now,
      });
      after = store.getAutomation('retry')!;
      assert.equal(after.lifecycleStatus, 'failed');
      assert.equal(after.lastError, '重试耗尽');
      const restarted = store.restartAutomation({
        automationId: 'retry',
        nextRunAt: now + 60_000,
        now,
      });
      assert.equal(restarted.lifecycleStatus, 'active');
      assert.equal(restarted.dispatchStatus, 'idle');
      assert.equal(restarted.lastError, undefined);
    } finally {
      database.close();
    }
  });
});

test('定时任务：重启核对不自动重放，一次性任务槽位消耗后收尾', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      // claimed：认领后进程中断，派发结果未知。
      store.insertAutomation(
        insertInput({ automationId: 'claimed', now, nextRunAt: now - 30_000 }),
      );
      store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
      // dispatched + running：派发成功但运行被中断。
      store.insertAutomation(
        insertInput({ automationId: 'running', now, nextRunAt: now + 3_600_000 }),
      );
      const manual = store.insertManualRun({
        automationId: 'running',
        runId: 'running:manual:u1',
        now,
      })!;
      store.markAutomationDispatched({ runId: manual.runId, sessionId: 'session-9', now });
      // 一次性任务认领后中断。
      store.insertAutomation(
        insertInput({
          automationId: 'oneshot',
          now,
          recurring: false,
          maxRuns: 1,
          scheduleRule: undefined,
          nextRunAt: now - 30_000,
        }),
      );
      store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });

      store.recoverAutomations({ now: now + 1_000 });

      const claimedRuns = store.listAutomationRuns({ automationId: 'claimed', limit: 10 });
      assert.equal(claimedRuns.items[0]!.dispatchStatus, 'failed_to_dispatch');
      assert.match(claimedRuns.items[0]!.error ?? '', /派发结果未知/);
      const runningRuns = store.listAutomationRuns({ automationId: 'running', limit: 10 });
      assert.equal(runningRuns.items[0]!.outcome, 'stopped');
      for (const id of ['claimed', 'running', 'oneshot']) {
        assert.equal(store.getAutomation(id)!.dispatchStatus, 'idle', `${id} 派发位应复位`);
      }
      // 一次性任务槽位已消耗：不自动重放，收尾 completed。
      assert.equal(store.getAutomation('oneshot')!.lifecycleStatus, 'completed');
      // 复位后没有可认领项（claimed 的 nextRunAt 已推进或一次性已收尾）。
      const claims = store.claimDueAutomations({ now: now + 2_000, misfireGraceMs: GRACE_MS });
      assert.equal(claims.filter((claim) => claim.automation.automationId === 'oneshot').length, 0);
    } finally {
      database.close();
    }
  });
});

test('一次性触发槽：60 秒边界可派发，超窗一次跳过并完成', async () => {
  await temporary(async (databasePath) => {
    const db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = db;
      const now = Date.now();
      for (const [id, age] of [
        ['boundary', GRACE_MS],
        ['late', GRACE_MS + 1],
      ] as const) {
        store.insertAutomation(
          insertInput({
            automationId: id,
            recurring: false,
            maxRuns: 1,
            nextRunAt: now - age,
            now,
          }),
        );
      }
      store.recoverAutomations({ now });
      assert.deepEqual(
        store
          .claimDueAutomations({ now, misfireGraceMs: GRACE_MS })
          .map(({ automation }) => automation.automationId),
        ['boundary'],
      );
      assert.equal(store.getAutomation('late')?.lifecycleStatus, 'completed');
      assert.equal(store.getAutomation('late')?.nextRunAt, undefined);
      assert.equal(store.getAutomation('late')?.runCount, 0);
      assert.deepEqual(store.claimDueAutomations({ now: now + 1, misfireGraceMs: GRACE_MS }), []);
      assert.deepEqual(
        store
          .listAutomationRuns({ automationId: 'late', limit: 10 })
          .items.map((run) => run.dispatchStatus),
        ['skipped'],
      );
    } finally {
      db.close();
    }
  });
});

test('重启保留新版和旧版已知未派发退避，其他会话使用同名请求键不足以认领', async () => {
  await temporary(async (databasePath) => {
    let db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const now = Date.now();
      const retryAt = now + GRACE_MS;
      for (const [id, error] of [
        ['old', AUTOMATION_NO_MODEL_ERROR],
        ['new', '未创建会话'],
        ['unknown', '回执失败'],
      ] as const) {
        db.store.insertAutomation(
          insertInput({ automationId: id, recurring: false, maxRuns: 1, nextRunAt: now, now }),
        );
        const [claim] = db.store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
        db.store.markAutomationDispatchFailed({ runId: claim!.run.runId, retryAt, error, now });
      }
      // 真实旧库的失败行并未累计 attempts。
      const sql = new DatabaseSync(databasePath);
      try {
        sql.exec("UPDATE automation_runs SET attempts=0 WHERE automation_id IN ('old','unknown')");
      } finally {
        sql.close();
      }
      db.store.createSession({ sessionId: 'unrelated', title: '另一会话' });
      db.store.beginRun({
        sessionId: 'unrelated',
        requestKey: `automation-unknown:${now}`,
        runId: 'different',
        inputMessageId: 'user',
        outputMessageId: 'reply',
        content: '其他任务',
        modelRef: 'test',
      });
      db.close();
      db = await openDatabase({ databasePath, migrationsDirectory: migrations });
      const { store } = db;
      store.recoverAutomations({ now: now + 1 });
      for (const id of ['old', 'new']) {
        assert.equal(store.getAutomation(id)?.retryAt, retryAt);
        assert.equal(store.getAutomation(id)?.dispatchAttempts, 1);
        assert.equal(store.getAutomation(id)?.nextRunAt, undefined);
        assert.equal(
          store.listAutomationRuns({ automationId: id, limit: 1 }).items[0]?.pendingRetry,
          true,
        );
      }
      assert.equal(store.getAutomation('unknown')?.lifecycleStatus, 'completed');
      assert.equal(store.getAutomation('unknown')?.runCount, 0);
      assert.match(
        store.listAutomationRuns({ automationId: 'unknown', limit: 1 }).items[0]?.error ?? '',
        /结果未知/,
      );
      assert.deepEqual(
        store.claimDueAutomations({ now: retryAt - 1, misfireGraceMs: GRACE_MS }),
        [],
      );
      const reclaims = store.claimDueAutomations({ now: retryAt, misfireGraceMs: GRACE_MS });
      assert.deepEqual(reclaims.map(({ run }) => run.runId).sort(), [`new:${now}`, `old:${now}`]);
      const oldId = `old:${now}`;
      store.markAutomationDispatchFailed({
        runId: oldId,
        error: '再次未启动',
        retryAt: retryAt + 300000,
        now: retryAt,
      });
      assert.equal(
        store.listAutomationRuns({ automationId: 'old', limit: 1 }).items[0]?.attempts,
        2,
      );
      assert.throws(() => store.deleteAutomationRun(oldId), /不能删除/);
      assert.equal(
        store.claimDueAutomations({ now: retryAt + 300000, misfireGraceMs: GRACE_MS })[0]?.run
          .runId,
        oldId,
      );
      assert.equal(store.listAutomationRuns({ automationId: 'new', limit: 10 }).items.length, 1);
    } finally {
      db.close();
    }
  });
});

test('真实会话已启动、回执丢失或误记失败：启动核对恢复真实结果，重复核对只计数一次', async () => {
  await temporary(async (databasePath) => {
    let db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const now = Date.parse('2026-11-24T10:00:00');
      for (const id of [
        'interrupted',
        'completed',
        'failedReceipt',
        'exhausted',
        'unknownSpent',
        'laterChat',
        'lostAck',
        'lostAckRecurring',
        'laterFailure',
      ]) {
        db.store.insertAutomation(
          insertInput({
            automationId: id,
            nextRunAt: now + 3600000,
            now,
            ...(id === 'lostAck' ? { recurring: false, maxRuns: 1 } : {}),
          }),
        );
        const runId = id + ':manual:1';
        db.store.insertManualRun({ automationId: id, runId, now });
        if (id === 'completed')
          db.store.markAutomationDispatchFailed({
            runId,
            error: '旧版写回失败',
            retryAt: now + GRACE_MS,
            now,
          });
        if (id === 'exhausted' || id === 'unknownSpent' || id === 'laterFailure') {
          db.store.markAutomationDispatchFailed({ runId, error: '旧回执失败', retryAt: null, now });
          if (id === 'unknownSpent' || id === 'laterFailure')
            db.store.restartAutomation({ automationId: id, nextRunAt: now + 3600000, now });
        }
        const requestKey = 'automation-' + runId;
        const sessionId = sessionIdForRequest(requestKey);
        db.store.createSession({ sessionId, title: id });
        db.store.beginRun({
          sessionId,
          requestKey,
          runId: id,
          inputMessageId: id + '-u',
          outputMessageId: id + '-a',
          content: '执行',
          modelRef: 'test',
        });
        if (id !== 'interrupted')
          db.store.finishRun({ runId: id, revision: 1, status: 'completed', content: '完成' });
        if (id === 'lostAck' || id === 'lostAckRecurring') {
          db.store.markAutomationDispatched({ runId, sessionId, now });
          // 旧版收到回执错误后又写失败，但已提交的成功事务曾经计数。
          const sql = new DatabaseSync(databasePath);
          try {
            sql
              .prepare(
                "UPDATE automation_runs SET dispatch_status='failed_to_dispatch',error='回执丢失' WHERE run_id=?",
              )
              .run(runId);
            sql
              .prepare(
                `UPDATE automations SET lifecycle_status='failed',dispatch_status='failed_to_dispatch',
              next_run_at=NULL,retry_at=NULL,dispatch_attempts=4,last_error='回执丢失' WHERE automation_id=?`,
              )
              .run(id);
          } finally {
            sql.close();
          }
        }
        if (id === 'laterChat') {
          // 复现已回填 running 后，首轮结束事件丢失，后续聊天失败事件才到达。
          const sql = new DatabaseSync(databasePath);
          try {
            sql
              .prepare(
                "UPDATE automation_runs SET dispatch_status='dispatched', session_id=?,outcome='running' WHERE run_id=?",
              )
              .run(sessionId, runId);
            sql
              .prepare(
                "UPDATE automations SET dispatch_status='dispatched', run_count=1 WHERE automation_id=?",
              )
              .run(id);
          } finally {
            sql.close();
          }
          db.store.beginRun({
            sessionId,
            requestKey: 'user-next',
            runId: 'next',
            inputMessageId: 'next-u',
            outputMessageId: 'next-a',
            content: '后续对话',
            modelRef: 'test',
          });
          db.store.finishRun({
            runId: 'next',
            revision: 1,
            status: 'failed',
            content: '',
            errorCode: 'later-error',
          });
          assert.equal(
            db.store.settleAutomationRun({
              sessionId,
              outcome: 'failed',
              error: 'later-error',
              now,
            }),
            true,
          );
          assert.equal(
            db.store.listAutomationRuns({ automationId: id, limit: 1 }).items[0]?.outcome,
            'succeeded',
          );
          assert.equal(
            db.store.listAutomationRuns({ automationId: id, limit: 1 }).items[0]?.error,
            undefined,
          );
        }
        if (id === 'laterFailure') {
          db.store.insertManualRun({ automationId: id, runId: 'later-failed', now: now + 1 });
          db.store.markAutomationDispatchFailed({
            runId: 'later-failed',
            error: '后一次真实失败',
            retryAt: null,
            now: now + 1,
          });
        }
        if (id === 'failedReceipt') {
          assert.equal(
            db.store.markAutomationDispatchFailed({
              runId,
              error: '启动响应失败',
              retryAt: now + GRACE_MS,
              now,
            }),
            'dispatched',
          );
          assert.equal(db.store.getAutomation(id)?.runCount, 1);
        }
      }
      db.close();
      db = await openDatabase({ databasePath, migrationsDirectory: migrations });
      for (let i = 0; i < 2; i++) {
        db.store.recoverAutomations({ now: now + i });
        for (const id of [
          'interrupted',
          'completed',
          'failedReceipt',
          'exhausted',
          'unknownSpent',
          'laterChat',
          'lostAck',
          'lostAckRecurring',
          'laterFailure',
        ]) {
          const row = db.store
            .listAutomationRuns({ automationId: id, limit: 10 })
            .items.find((r) => r.runId === id + ':manual:1')!;
          assert.equal(row.sessionId, sessionIdForRequest('automation-' + row.runId));
          assert.equal(row.outcome, id === 'interrupted' ? 'stopped' : 'succeeded');
          assert.equal(db.store.getAutomation(id)?.runCount, 1);
          const plan = db.store.getAutomation(id)!;
          assert.equal(plan.dispatchStatus, id === 'laterFailure' ? 'failed_to_dispatch' : 'idle');
          if (id === 'laterFailure') {
            assert.equal(plan.lifecycleStatus, 'failed');
            assert.equal(plan.lastError, '后一次真实失败');
            assert.equal(plan.nextRunAt, undefined);
            assert.equal(plan.dispatchAttempts, 1);
          } else if (id === 'lostAck') {
            assert.equal(plan.lifecycleStatus, 'completed');
            assert.equal(plan.nextRunAt, undefined);
            assert.equal(plan.lastError, undefined);
          } else if (id === 'exhausted' || id === 'lostAckRecurring') {
            assert.equal(plan.lifecycleStatus, 'active');
            assert.ok(plan.nextRunAt! > now);
            assert.equal(plan.lastError, undefined);
            assert.equal(plan.dispatchAttempts, 0);
          }
          assert.equal(db.store.getAutomation(id)?.retryAt, undefined);
        }
      }
      assert.deepEqual(
        db.store.claimDueAutomations({ now: now + GRACE_MS, misfireGraceMs: GRACE_MS }),
        [],
      );
    } finally {
      db.close();
    }
  });
});

test('删除和裁剪只保护当前占用，历史失败记录可删除', async () => {
  await temporary(async (databasePath) => {
    const db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = db;
      const now = Date.now();
      store.insertAutomation(insertInput({ now }));
      const old = store.insertManualRun({ automationId: 'a1', runId: 'old', now })!;
      store.markAutomationDispatchFailed({
        runId: old.runId,
        error: '模型准备失败',
        retryAt: null,
        now,
      });
      store.restartAutomation({ automationId: 'a1', nextRunAt: now + 3600000, now });
      const current = store.insertManualRun({ automationId: 'a1', runId: 'current', now })!;
      store.markAutomationDispatchFailed({
        runId: current.runId,
        error: '模型准备失败',
        retryAt: now + GRACE_MS,
        now,
      });
      assert.equal(
        store
          .listAutomationRuns({ automationId: 'a1', limit: 10 })
          .items.find((r) => r.runId === old.runId)?.pendingRetry,
        undefined,
      );
      store.deleteAutomationRun(old.runId);
      store.pruneAutomationRuns({ keepPerAutomation: 0 });
      assert.throws(() => store.deleteAutomationRun(current.runId), /不能删除/);
      assert.equal(
        store.claimDueAutomations({ now: now + GRACE_MS, misfireGraceMs: GRACE_MS })[0]?.run.runId,
        current.runId,
      );
      store.markAutomationDispatched({ runId: current.runId, sessionId: 's', now });
      store.pruneAutomationRuns({ keepPerAutomation: 0 });
      assert.equal(store.settleAutomationRun({ sessionId: 's', outcome: 'succeeded', now }), true);
      store.deleteAutomationRun(current.runId);
      assert.equal(store.listAutomationRuns({ automationId: 'a1', limit: 10 }).items.length, 0);
    } finally {
      db.close();
    }
  });
});

test('已结束和已暂停任务可继续手动退避，暂停中的定时槽等待恢复', async () => {
  await temporary(async (databasePath) => {
    const db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = db;
      const now = Date.now();
      const retryAt = now + GRACE_MS;
      for (const id of ['completed', 'paused', 'scheduled']) {
        store.insertAutomation(
          insertInput({
            automationId: id,
            now,
            nextRunAt:
              id === 'completed' ? now - GRACE_MS - 1 : id === 'scheduled' ? now : now + 3600000,
            recurring: id !== 'completed',
            ...(id === 'completed' ? { maxRuns: 1 } : {}),
          }),
        );
        const schedule = store.claimDueAutomations({ now, misfireGraceMs: GRACE_MS });
        if (id !== 'completed')
          store.updateAutomation({ automationId: id, lifecycleStatus: 'paused', now });
        const run =
          schedule[0]?.run ??
          store.insertManualRun({ automationId: id, runId: id + ':manual', now })!;
        store.markAutomationDispatchFailed({
          runId: run.runId,
          error: AUTOMATION_NO_MODEL_ERROR,
          now,
          retryAt,
        });
      }
      store.recoverAutomations({ now });
      const claims = store.claimDueAutomations({ now: retryAt, misfireGraceMs: GRACE_MS });
      assert.deepEqual(claims.map(({ run }) => run.runId).sort(), [
        'completed:manual',
        'paused:manual',
      ]);
      for (const { run } of claims) {
        store.markAutomationDispatched({
          runId: run.runId,
          sessionId: run.automationId,
          now: retryAt,
        });
        store.settleAutomationRun({
          sessionId: run.automationId,
          outcome: 'succeeded',
          now: retryAt,
        });
        assert.equal(store.getAutomation(run.automationId)?.lifecycleStatus, run.automationId);
        store.deleteAutomationRun(run.runId);
      }
      assert.equal(
        store.listAutomationRuns({ automationId: 'scheduled', limit: 1 }).items[0]?.pendingRetry,
        true,
      );
      store.updateAutomation({
        automationId: 'scheduled',
        lifecycleStatus: 'active',
        now: retryAt,
      });
      assert.equal(
        store.claimDueAutomations({ now: retryAt, misfireGraceMs: GRACE_MS })[0]?.run.runId,
        `scheduled:${now}`,
      );
    } finally {
      db.close();
    }
  });
});

test('旧版已删除待重试行，相同错误文本的历史失败不会被冒认重放', async () => {
  await temporary(async (databasePath) => {
    const db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = db;
      const now = Date.now();
      store.insertAutomation(insertInput({ now, nextRunAt: now + 3600000 }));
      store.insertManualRun({ automationId: 'a1', runId: 'historical', now });
      store.markAutomationDispatchFailed({
        runId: 'historical',
        error: AUTOMATION_NO_MODEL_ERROR,
        now,
        retryAt: null,
      });
      store.restartAutomation({ automationId: 'a1', nextRunAt: now + 3600000, now });
      store.insertManualRun({ automationId: 'a1', runId: 'deleted', now: now + 10000 });
      store.markAutomationDispatchFailed({
        runId: 'deleted',
        error: AUTOMATION_NO_MODEL_ERROR,
        now: now + 10000,
        retryAt: now + 10000 + GRACE_MS,
      });
      const sql = new DatabaseSync(databasePath);
      try {
        sql.exec(
          "UPDATE automation_runs SET attempts=0; DELETE FROM automation_runs WHERE run_id='deleted'",
        );
      } finally {
        sql.close();
      }
      store.recoverAutomations({ now: now + 11000 });
      assert.equal(store.getAutomation('a1')?.retryAt, undefined);
      assert.match(store.getAutomation('a1')?.lastError ?? '', /未知/);
      assert.deepEqual(
        store.claimDueAutomations({ now: now + 10000 + GRACE_MS, misfireGraceMs: GRACE_MS }),
        [],
      );
      store.deleteAutomationRun('historical');
    } finally {
      db.close();
    }
  });
});

test('旧版同计划遗留多个在途记录，结算原运行不会释放其他在途或待重试槽', async () => {
  await temporary(async (databasePath) => {
    const db = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = db;
      const now = Date.now();
      store.insertAutomation(insertInput({ now, nextRunAt: now + 3600000 }));
      store.insertManualRun({ automationId: 'a1', runId: 'started', now });
      const requestKey = 'automation-started';
      const sessionId = sessionIdForRequest(requestKey);
      store.createSession({ sessionId, title: '原有运行' });
      store.beginRun({
        sessionId,
        requestKey,
        runId: 'chat',
        inputMessageId: 'u',
        outputMessageId: 'a',
        content: '原执行',
        modelRef: 'test',
      });
      const sql = new DatabaseSync(databasePath);
      try {
        // 模拟旧版本恢复操作放开占用后又派发了第二轮。
        sql
          .prepare(
            "INSERT INTO automation_runs(run_id,automation_id,trigger_kind,dispatch_status,attempts,created_at,updated_at) VALUES ('retry','a1','manual','claimed',0,?,?)",
          )
          .run(now, now);
      } finally {
        sql.close();
      }
      store.markAutomationDispatchFailed({
        runId: 'retry',
        error: AUTOMATION_NO_MODEL_ERROR,
        retryAt: now + GRACE_MS,
        now,
      });
      store.recoverAutomations({ now: now + 1 });
      store.recoverAutomations({ now: now + 2 });
      assert.equal(store.getAutomation('a1')?.runCount, 1);
      assert.equal(store.getAutomation('a1')?.retryAt, now + GRACE_MS);
      assert.equal(
        store
          .listAutomationRuns({ automationId: 'a1', limit: 5 })
          .items.find((r) => r.runId === 'started')?.outcome,
        'running',
      );
      assert.deepEqual(
        store.claimDueAutomations({ now: now + GRACE_MS, misfireGraceMs: GRACE_MS }),
        [],
      );
      assert.equal(store.insertManualRun({ automationId: 'a1', runId: 'manual', now }), null);
      store.finishRun({ runId: 'chat', status: 'completed', content: '完成', revision: 1 });
      assert.equal(store.settleAutomationRun({ sessionId, outcome: 'succeeded', now }), true);
      assert.equal(store.getAutomation('a1')?.retryAt, now + GRACE_MS);
      assert.equal(
        store.claimDueAutomations({ now: now + GRACE_MS, misfireGraceMs: GRACE_MS })[0]?.run.runId,
        'retry',
      );
    } finally {
      db.close();
    }
  });
});

test('定时任务：台账分页与按任务裁剪', async () => {
  await temporary(async (databasePath) => {
    const database = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const store = database.store as unknown as SyncStore;
      const now = Date.now();
      store.insertAutomation(
        insertInput({ automationId: 'paged', now, nextRunAt: now + 3_600_000 }),
      );
      for (let index = 0; index < 12; index += 1) {
        const runId = `paged:manual:u${index}`;
        const stamp = now + index;
        assert.ok(store.insertManualRun({ automationId: 'paged', runId, now: stamp }));
        store.markAutomationDispatched({ runId, sessionId: `s-${index}`, now: stamp });
        assert.equal(
          store.settleAutomationRun({ sessionId: `s-${index}`, outcome: 'succeeded', now: stamp }),
          true,
        );
      }
      const firstPage = store.listAutomationRuns({ automationId: 'paged', limit: 8 });
      assert.equal(firstPage.items.length, 8);
      assert.ok(firstPage.nextCursor);
      const secondPage = store.listAutomationRuns({
        automationId: 'paged',
        limit: 8,
        before: firstPage.nextCursor,
      });
      assert.equal(secondPage.items.length, 4);
      assert.equal(secondPage.nextCursor, null);

      store.pruneAutomationRuns({ keepPerAutomation: 5 });
      const pruned = store.listAutomationRuns({ automationId: 'paged', limit: 100 });
      assert.equal(pruned.items.length, 5);
    } finally {
      database.close();
    }
  });
});

test('0030 升到 0031：重建 tool_executions 后旧数据保留，Automation 工具名可写', async () => {
  await temporary(async (databasePath) => {
    // 造一个只到 0030 的迁移目录，留下一轮带 Todo 工具执行的旧运行。
    const fixture = join(dirname(databasePath), 'migrations-0030');
    await cp(migrations, fixture, { recursive: true });
    const manifest = JSON.parse(await readFile(join(fixture, 'manifest.json'), 'utf8')) as {
      id: string;
    }[];
    await writeFile(
      join(fixture, 'manifest.json'),
      JSON.stringify(
        manifest.filter((entry) => entry.id <= '0030_automations'),
        null,
        2,
      ),
    );
    const legacy = await openDatabase({ databasePath, migrationsDirectory: fixture });
    try {
      const { store } = legacy;
      store.createSession({ sessionId: 's1', title: '旧会话' });
      store.beginRun({
        sessionId: 's1',
        runId: 'run-1',
        requestKey: 'request-1',
        inputMessageId: 'user-1',
        outputMessageId: 'assistant-1',
        content: '旧输入',
        modelRef: 'test/model',
      });
      await store.beginModelStep({ runId: 'run-1', stepId: 'step-1', ordinal: 0 });
      const input = '{"items":[]}';
      await store.beginTool({
        name: 'Todo',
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
            text: input,
            state: 'complete',
            startedAt: 10,
            endedAt: 11,
            tool: {
              executionId: 'execution-1',
              stepId: 'step-1',
              callId: 'call-1',
              name: 'Todo',
              status: 'input-streaming',
              inputText: input,
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });
      // Populate the frozen 0030 schema using its historical columns.
      const legacyWriter = new DatabaseSync(databasePath);
      try {
        legacyWriter.exec(`INSERT INTO automations(automation_id,title,prompt,cron_expr,permission_mode,origin,recurring,run_count,lifecycle_status,dispatch_status,dispatch_attempts,created_at,updated_at)
          VALUES('legacy','旧提醒','旧指令','0 9 * * *','auto','page',1,0,'active','idle',0,1,1)`);
      } finally {
        legacyWriter.close();
      }
    } finally {
      legacy.close();
    }

    const upgraded = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = upgraded;
      assert.equal(store.getRun('run-1')?.runId, 'run-1');
      assert.equal(store.getToolExecution('execution-1')?.name, 'Todo');
      assert.equal(store.listAutomations().length, 1);
      assert.equal(store.getAutomation('legacy')?.ownerCharacterId, undefined);
      assert.equal(store.getAutomation('legacy')?.groupRoomId, undefined);
      const check = new DatabaseSync(databasePath);
      try {
        assert.deepEqual(check.prepare('PRAGMA foreign_key_check').all(), []);
        assert.deepEqual(
          check
            .prepare(
              'SELECT execution_id FROM tool_executions INDEXED BY tool_executions_execution_run WHERE run_id=?',
            )
            .all('run-1')
            .map((row) => row.execution_id),
          ['execution-1'],
        );
      } finally {
        check.close();
      }

      // 新工具名在枚举里可以写入。
      store.beginRun({
        sessionId: 's1',
        runId: 'run-2',
        requestKey: 'request-2',
        inputMessageId: 'user-2',
        outputMessageId: 'assistant-2',
        content: '升级后的输入',
        modelRef: 'test/model',
      });
      await store.beginModelStep({ runId: 'run-2', stepId: 'step-2', ordinal: 0 });
      const input = '{"action":"list"}';
      await store.beginTool({
        name: 'Automation',
        executionId: 'execution-2',
        runId: 'run-2',
        stepId: 'step-2',
        callId: 'call-2',
        messageId: 'assistant-2',
        partId: 'tool-2',
        ordinal: 0,
        revision: 1,
        parts: [
          {
            partId: 'tool-2',
            kind: 'tool',
            ordinal: 0,
            text: input,
            state: 'complete',
            startedAt: 30,
            endedAt: 31,
            tool: {
              executionId: 'execution-2',
              stepId: 'step-2',
              callId: 'call-2',
              name: 'Automation',
              status: 'input-streaming',
              inputText: input,
              startedAt: null,
              finishedAt: null,
            },
          },
        ],
      });
      assert.equal(store.getToolExecution('execution-2')?.name, 'Automation');
    } finally {
      upgraded.close();
    }
  });
});

test('0029 升到 0030：新增定时任务表，旧数据不受影响', async () => {
  await temporary(async (databasePath) => {
    // 造一个只到 0029 的迁移目录，先开库再全量升级。
    const fixture = join(dirname(databasePath), 'migrations-0029');
    await cp(migrations, fixture, { recursive: true });
    const manifest = JSON.parse(await readFile(join(fixture, 'manifest.json'), 'utf8')) as {
      id: string;
    }[];
    await writeFile(
      join(fixture, 'manifest.json'),
      JSON.stringify(
        manifest.filter((entry) => entry.id <= '0029_session_todos'),
        null,
        2,
      ),
    );
    const old = await openDatabase({ databasePath, migrationsDirectory: fixture });
    old.store.createSession({ sessionId: 's1', title: '旧会话' });
    old.close();

    const upgraded = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      assert.ok(upgraded.store.getSession('s1'));
      const now = Date.now();
      const created = upgraded.store.insertAutomation(insertInput({ now }));
      assert.equal(created.lifecycleStatus, 'active');
    } finally {
      upgraded.close();
    }
  });
});
