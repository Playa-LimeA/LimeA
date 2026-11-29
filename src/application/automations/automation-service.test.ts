import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { AutomationStore } from '../ports/automation-store.ts';
import type { StartChatRunInput, StartChatRunResult } from '../../shared/contracts/chat.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import { AutomationServiceError, createAutomationService } from './automation-service.ts';
import { createAutomationTool } from '../../harness/tools/builtin/automation-tool.ts';
import { computeScheduleRuleNextRunAt } from '../../shared/automations/automation-schedule.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(project, 'src/infrastructure/database/migrations');

type SyncStore = {
  [Key in keyof AutomationStore]: (
    ...args: Parameters<AutomationStore[Key]>
  ) => Awaited<ReturnType<AutomationStore[Key]>>;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Harness {
  service: ReturnType<typeof createAutomationService>;
  /** 已放行的派发输入。 */
  started: StartChatRunInput[];
  setConnection(value: boolean): void;
  advance(ms: number): void;
  setClock(value: number): void;
  /** 放行最早一个挂起的 startRun。 */
  release(): Promise<void>;
  loseDispatchReceipt(): void;
  close(): void;
}

async function withService(action: (harness: Harness) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'limea-automation-service-'));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: migrations,
  });
  const state = { clock: Date.now(), connection: true };
  const started: StartChatRunInput[] = [];
  const gates: Array<(result: StartChatRunResult) => void> = [];
  let loseReceipt = false;
  const service = createAutomationService({
    store: {
      ...database.store,
      markAutomationDispatched(input: Parameters<AutomationStore['markAutomationDispatched']>[0]) {
        database.store.markAutomationDispatched(input);
        if (loseReceipt) {
          loseReceipt = false;
          throw new Error('已提交回执，响应丢失');
        }
      },
    } as unknown as SyncStore as unknown as AutomationStore,
    now: () => state.clock,
    resolveModelConnection: async () =>
      state.connection
        ? {
            connection: { offeringId: 'test-model', apiKey: 'k' },
            userProfile: {} as UserProfile,
          }
        : null,
    startRun: (input) =>
      new Promise<StartChatRunResult>((resolve) => {
        started.push(input);
        gates.push(resolve);
      }),
    onError: (error) => {
      throw error;
    },
  });
  const harness: Harness = {
    service,
    started,
    setConnection: (value) => {
      state.connection = value;
    },
    advance: (ms) => {
      state.clock += ms;
    },
    setClock: (value) => {
      state.clock = value;
    },
    async release() {
      const resolve = gates.shift();
      if (!resolve) throw new Error('没有挂起的派发');
      resolve({ session: { sessionId: `session-${started.length}` } } as StartChatRunResult);
      await wait(10);
    },
    loseDispatchReceipt: () => {
      loseReceipt = true;
    },
    close: () => database.close(),
  };
  try {
    await action(harness);
  } finally {
    await service.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('定时任务服务：carrier 归一化、立即运行与结算', async () => {
  await withService(async ({ service, release, loseDispatchReceipt, started }) => {
    const created = await service.create({
      title: '喝水提醒',
      prompt: '提醒我喝水',
      cronExpr: '*/10 * * * *',
      intervalUnit: 'minute',
      interval: 10,
    });
    assert.equal(created.scheduleRule?.unit, 'minute');
    assert.equal(created.scheduleRule?.interval, 10);
    assert.equal(created.origin, 'page');

    loseDispatchReceipt();
    const pending = service.runNow(created.automationId);
    await wait(10);
    await release();
    assert.equal(await pending, 'queued');
    assert.equal(started.length, 1);
    assert.equal((await service.get(created.automationId)).runCount, 1);
    const runs = await service.listRuns({ automationId: created.automationId });
    assert.equal(runs.items.length, 1);
    assert.equal(runs.items[0]!.trigger, 'manual');
    assert.equal(runs.items[0]!.dispatchStatus, 'dispatched');
    assert.equal(runs.items[0]!.outcome, 'running');
    assert.equal(runs.items[0]!.sessionId, 'session-1');

    service.onRunFinished({ sessionId: 'session-1', status: 'completed' });
    await wait(10);
    const settled = await service.listRuns({ automationId: created.automationId });
    assert.equal(settled.items[0]!.outcome, 'succeeded');
    assert.equal((await service.get(created.automationId)).dispatchStatus, 'idle');
  });
});

test('定时任务服务：无连接退避，恢复后到点重试', async () => {
  await withService(async ({ service, setConnection, advance, release }) => {
    const created = await service.create({
      title: '日报',
      prompt: '写日报',
      cronExpr: '0 18 * * *',
    });
    setConnection(false);
    assert.equal(await service.runNow(created.automationId), 'failed');
    let automation = await service.get(created.automationId);
    assert.equal(automation.dispatchStatus, 'failed_to_dispatch');
    assert.ok(automation.retryAt! > automation.updatedAt, '退避时间应指向未来');

    const [run] = (await service.listRuns({ automationId: created.automationId })).items;
    assert.equal(run!.pendingRetry, true);
    await service.update(created.automationId, { pause: true });
    const resumed = await service.update(created.automationId, { resume: true });
    assert.equal(resumed.retryAt, automation.retryAt);
    assert.equal(resumed.dispatchAttempts, automation.dispatchAttempts);
    assert.equal(await service.runNow(created.automationId), 'duplicate');
    await assert.rejects(async () => service.deleteRun(run!.runId), /不能删除/);
    await service.initialize();
    assert.equal((await service.get(created.automationId)).retryAt, automation.retryAt);

    // 连接恢复且退避到期：wake 立即补一轮，重新认领同一条台账并派发。
    setConnection(true);
    advance(61_000);
    service.wake();
    await wait(30);
    await release();
    automation = await service.get(created.automationId);
    assert.equal(automation.dispatchStatus, 'dispatched');
    const runs = await service.listRuns({ automationId: created.automationId });
    assert.equal(runs.items.length, 1, '重试不产生新台账行');
    assert.equal(runs.items[0]!.outcome, 'running');
  });
});

test('定时任务服务：创建上限、非法 cron 与过期一次性目标', async () => {
  await withService(async ({ service, setClock }) => {
    await assert.rejects(
      service.create({ title: '坏cron', prompt: '占位', cronExpr: 'not a cron' }),
      /cron/,
    );
    // 时钟拨到刚错过 1 月 1 日 9:30 的一次性目标：应拒绝而不是滚到下一年。
    setClock(Date.parse('2026-01-01T09:31:00'));
    await assert.rejects(
      service.create({
        title: '一次性过期',
        prompt: '占位',
        cronExpr: '30 9 1 1 *',
        recurring: false,
      }),
      /已过去/,
    );
    setClock(Date.now());
    for (let index = 0; index < 19; index += 1) {
      await service.create({ title: `任务 ${index}`, prompt: '占位', cronExpr: '0 9 * * *' });
    }
    const attempts = await Promise.allSettled(
      ['最后一个', '超过上限'].map((title) =>
        service.create({ title, prompt: '占位', cronExpr: '0 9 * * *' }),
      ),
    );
    assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
    const failure = attempts.find((item) => item.status === 'rejected');
    assert.ok(failure?.reason instanceof AutomationServiceError);
    assert.equal(failure.reason.code, 'automation-limit');
    assert.match(failure.reason.message, /上限/);
    assert.equal((await service.list()).length, 20);
  });
});

test('定时任务服务：页面只能为晨报预设指定团队成员', async () => {
  await withService(async ({ service }) => {
    await assert.rejects(
      service.create({
        title: '冒充成员的提醒',
        prompt: '占位',
        cronExpr: '0 9 * * *',
        ownerCharacterId: 'member-a',
      }),
      (error: unknown) =>
        error instanceof AutomationServiceError &&
        error.code === 'automation-input' &&
        /仅晨报预设/.test(error.message),
    );
    assert.equal((await service.list()).length, 0);
  });
});

test('定时任务服务：暂停恢复与派发中的调度编辑被拒绝', async () => {
  await withService(async ({ service, release }) => {
    const created = await service.create({
      title: '每周汇总',
      prompt: '汇总本周',
      cronExpr: '0 9 * * 1',
    });
    const paused = await service.update(created.automationId, { pause: true });
    assert.equal(paused.lifecycleStatus, 'paused');
    const resumed = await service.update(created.automationId, { resume: true });
    assert.equal(resumed.lifecycleStatus, 'active');
    assert.ok(resumed.nextRunAt! > Date.now() - 1, '恢复后应按当前时钟重排');

    // runNow 挂起派发（startRun 未放行），期间改调度应被拒绝。
    const pending = service.runNow(created.automationId);
    await wait(10);
    await assert.rejects(service.update(created.automationId, { cronExpr: '0 10 * * 1' }), /派发/);
    await service.update(created.automationId, { pause: true });
    assert.equal(
      (await service.update(created.automationId, { resume: true })).dispatchStatus,
      'claimed',
    );
    const run = (await service.listRuns({ automationId: created.automationId })).items[0]!;
    await assert.rejects(async () => service.deleteRun(run.runId), /不能删除/);
    assert.equal(await service.runNow(created.automationId), 'duplicate');
    await release();
    assert.equal(await pending, 'queued');
    await service.update(created.automationId, { pause: true });
    assert.equal(
      (await service.update(created.automationId, { resume: true })).dispatchStatus,
      'dispatched',
    );
    assert.equal(await service.runNow(created.automationId), 'duplicate');
    await assert.rejects(async () => service.deleteRun(run.runId), /不能删除/);
    service.onRunFinished({ sessionId: 'session-1', status: 'completed' });
    await wait(10);
    await service.deleteRun(run.runId);
    assert.equal((await service.get(created.automationId)).dispatchStatus, 'idle');
  });
});

test('定时任务服务：月度 weekday 规则直传保持语义，改标题不重排调度', async () => {
  await withService(async ({ service }) => {
    const anchor = Date.now();
    const rule = {
      unit: 'monthly' as const,
      interval: 1,
      hour: 9,
      minute: 0,
      weekdays: [1],
      monthlyMode: 'weekday' as const,
      anchorAt: anchor,
    };
    const created = await service.create({
      title: '月度例会准备',
      prompt: '整理月度事项',
      cronExpr: '0 9 * * 1#1',
      scheduleRule: rule,
    });
    // 规则原样落库：weekday 模式不退化成「按日期」，这是 UI 直传规则的关键回归点。
    assert.equal(created.scheduleRule?.monthlyMode, 'weekday');
    assert.equal(created.scheduleRule?.monthDays, undefined);
    assert.deepEqual(created.scheduleRule?.weekdays, [1]);
    const expectedNext = computeScheduleRuleNextRunAt(rule, anchor)!;
    assert.equal(created.nextRunAt, expectedNext);

    // 只改标题：nextRunAt 与规则（含锚点）都必须保持原样，不因编辑而重算或漂移。
    const updated = await service.update(created.automationId, { title: '改名' });
    assert.equal(updated.title, '改名');
    assert.equal(updated.nextRunAt, created.nextRunAt);
    assert.deepEqual(updated.scheduleRule, created.scheduleRule);
  });
});

test('定时任务服务：一次性任务跑完后修改调度或结束条件被拒绝', async () => {
  await withService(async ({ service, release, advance }) => {
    const created = await service.create({
      title: '一次性提醒',
      prompt: '占位',
      relativeDelayMinutes: 1,
    });
    advance(70_000);
    service.wake();
    await wait(30);
    await release();
    // 派发成功后按会话结束事件结算，释放派发位（真实链路由 run-finished 驱动）。
    service.onRunFinished({ sessionId: 'session-1', status: 'completed' });
    await wait(10);
    const after = await service.get(created.automationId);
    assert.equal(after.lifecycleStatus, 'completed');
    assert.equal(after.dispatchStatus, 'idle');

    await assert.rejects(
      service.update(created.automationId, { cronExpr: '0 10 * * *' }),
      /已结束/,
    );
    await assert.rejects(service.update(created.automationId, { maxRuns: 3 }), /已结束/);
    // 与未来运行无关的字段（标题）仍允许修改。
    assert.equal((await service.update(created.automationId, { title: '改名' })).title, '改名');
  });
});

test('长延迟一次性提醒可落库；已有运行的周期计划改为一次后，错过窗口直接结束', async () => {
  await withService(async ({ service, setClock, release }) => {
    for (const minutes of [1440, 365 * 24 * 60]) {
      const plan = await service.create({
        title: '一次提醒',
        prompt: '时间到了',
        relativeDelayMinutes: minutes,
      });
      assert.equal(plan.nextRunAt, plan.scheduleRule!.anchorAt + minutes * 60000);
      assert.equal((await service.get(plan.automationId)).scheduleRule?.interval, minutes);
    }
    const current = await service.create({
      title: '周期计划',
      prompt: '时间到了',
      interval: 30,
      intervalUnit: 'minute',
    });
    const pending = service.runNow(current.automationId);
    await wait(10);
    await release();
    await pending;
    service.onRunFinished({ sessionId: 'session-1', status: 'completed' });
    await wait(10);
    const tool = createAutomationTool({ automations: service, resolveSession: async () => null });
    const update = await tool.execute(
      { action: 'update', automationId: current.automationId, relativeDelayMinutes: 1 },
      { workspaceRoot: '', sessionId: 'work', signal: new AbortController().signal },
    );
    assert.equal(update.automation?.scheduleRule?.once, true);
    assert.equal((await service.get(current.automationId)).maxRuns, 1);
    setClock(update.automation!.nextRunAt! + 90000);
    service.wake();
    await wait(30);
    assert.equal((await service.get(current.automationId)).lifecycleStatus, 'completed');
    assert.equal((await service.get(current.automationId)).runCount, 1);
    assert.equal(
      (await service.listRuns({ automationId: current.automationId })).items[0]?.dispatchStatus,
      'skipped',
    );
  });
});

test('一次性计划改为无限循环在排队时被拒绝，空闲时重排', async () => {
  await withService(async ({ service, setClock, release, started }) => {
    const plan = await service.create({
      title: '提醒',
      prompt: '时间到了',
      relativeDelayMinutes: 1,
    });
    setClock(plan.nextRunAt!);
    service.wake();
    await wait(30);
    assert.equal(started.length, 1);
    await assert.rejects(
      service.update(plan.automationId, { recurring: true, maxRuns: null }),
      /正在派发/,
    );
    await release();
    const idle = await service.create({
      title: '第二条',
      prompt: '时间到了',
      relativeDelayMinutes: 1,
    });
    const changed = await service.update(idle.automationId, { recurring: true, maxRuns: null });
    assert.equal(changed.recurring, true);
    assert.equal(changed.scheduleRule?.once, undefined);
    assert.ok(changed.nextRunAt);
  });
});
