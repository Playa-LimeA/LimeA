import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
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
        resetDispatch: true,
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
      const automation = store.insertAutomation(insertInput({ now: Date.now() }));
      assert.equal(automation.lifecycleStatus, 'active');
    } finally {
      legacy.close();
    }

    const upgraded = await openDatabase({ databasePath, migrationsDirectory: migrations });
    try {
      const { store } = upgraded;
      assert.equal(store.getRun('run-1')?.runId, 'run-1');
      assert.equal(store.getToolExecution('execution-1')?.name, 'Todo');
      assert.equal(store.listAutomations().length, 1);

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
