import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { AutomationRun } from '../src/shared/contracts/automations.ts';
import type { AutomationStore } from '../src/application/ports/automation-store.ts';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };
const executablePath: string = createRequire(import.meta.url)('electron');
type SyncStore = {
  [Key in keyof AutomationStore]: (
    ...args: Parameters<AutomationStore[Key]>
  ) => Awaited<ReturnType<AutomationStore[Key]>>;
};

test('定时任务真实窗口：总览、管理、编辑、重启历史与失败反馈', { timeout: 180_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-automation-ui-'));
  const artifacts = resolve('artifacts/automations');
  await mkdir(artifacts, { recursive: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  const launch = async () => {
    app = await electron.launch({
      executablePath,
      args: [resolve('.'), `--user-data-dir=${profile}`],
      timeout: 20_000,
      env: {
        ...env,
        LIMEA_USER_DATA_DIR: profile,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.waitForLoadState('load');
    await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
    for (let attempt = 0; ; attempt++) {
      try {
        await page.evaluate(() => window.limea.listAutomations());
        break;
      } catch (error) {
        if (attempt >= 100) throw error;
        await page.waitForTimeout(100);
      }
    }
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    if (await page.getByRole('button', { name: '重试', exact: true }).isVisible())
      await page.getByRole('button', { name: '重试', exact: true }).click();
    return page;
  };
  try {
    let page = await launch();
    let area = page.locator('.automations-page:visible');
    await area.getByRole('heading', { name: '让第一件事自动发生' }).waitFor();
    await area.screenshot({ path: join(artifacts, 'empty-dark.png') });
    await area.locator('.automations-template-card').filter({ hasText: '喝水提醒' }).click();
    assert.equal(
      await area.getByRole('textbox', { name: '标题', exact: true }).inputValue(),
      '喝水提醒',
    );
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('每日工作整理');
    await area.getByRole('button', { name: '保存', exact: true }).click();
    await area.getByRole('heading', { name: '每日工作整理', exact: true }).waitFor();
    const created = await page.evaluate(async () => (await window.limea.listAutomations())[0]!);
    assert.equal(created.title, '每日工作整理');
    assert.equal(created.scheduleRule?.unit, 'minute');
    assert.equal(created.scheduleRule.interval, 20);
    await area.getByRole('button', { name: '编辑任务', exact: true }).click();
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('未保存的标题');
    await area.getByRole('button', { name: '返回任务', exact: true }).click();
    await area.getByText('有未保存的修改', { exact: true }).waitFor();
    await area.getByRole('button', { name: '继续编辑', exact: true }).click();
    assert.equal(
      await area.getByRole('textbox', { name: '标题', exact: true }).inputValue(),
      '未保存的标题',
    );
    await area.getByRole('button', { name: '取消', exact: true }).click();
    await area.getByRole('button', { name: '放弃修改', exact: true }).click();
    await area.getByRole('heading', { name: '每日工作整理', exact: true }).waitFor();
    await area.getByRole('button', { name: '编辑任务', exact: true }).click();
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('工作日进展摘要');
    await area.screenshot({ path: join(artifacts, 'editor-dark.png') });
    await area.getByRole('button', { name: '保存', exact: true }).click();
    await area.getByRole('heading', { name: '工作日进展摘要', exact: true }).waitFor();
    const saved = await page.evaluate(async () => (await window.limea.listAutomations())[0]!);
    assert.deepEqual(saved.scheduleRule, created.scheduleRule);
    assert.equal(saved.nextRunAt, created.nextRunAt, '仅改标题不应重排执行计划');

    await area.getByRole('button', { name: '编辑任务', exact: true }).click();
    await area.getByRole('combobox', { name: '频率', exact: true }).click();
    await page.getByRole('option', { name: '每天', exact: true }).click();
    const dailyHour = (new Date().getHours() + 4) % 24;
    await area.getByRole('combobox', { name: '小时', exact: true }).click();
    await page.getByRole('option', { name: String(dailyHour), exact: true }).click();
    await area.getByRole('combobox', { name: '分钟', exact: true }).click();
    await page.getByRole('option', { name: '10', exact: true }).click();
    await area.getByRole('button', { name: '保存', exact: true }).click();
    await area.getByRole('heading', { name: '工作日进展摘要', exact: true }).waitFor();
    const daily = await page.evaluate(async () => (await window.limea.listAutomations())[0]!);
    assert.equal(daily.cronExpr, `10 ${dailyHour} * * *`);
    assert.equal(daily.scheduleRule, undefined);
    const nextDaily = new Date(daily.updatedAt);
    nextDaily.setHours(dailyHour, 10, 0, 0);
    if (nextDaily.getTime() <= daily.updatedAt) nextDaily.setDate(nextDaily.getDate() + 1);
    assert.equal(daily.nextRunAt, nextDaily.getTime(), '下一次触发必须使用保存的每日时刻');
    await area.getByRole('button', { name: '暂停计划', exact: true }).click();
    await area.getByRole('button', { name: '恢复计划', exact: true }).waitFor();
    assert.equal(
      (await page.evaluate(async () => (await window.limea.listAutomations())[0]!)).lifecycleStatus,
      'paused',
    );
    await area.getByRole('button', { name: '恢复计划', exact: true }).click();
    await area.getByRole('button', { name: '暂停计划', exact: true }).waitFor();
    await area.getByRole('button', { name: '返回定时任务列表', exact: true }).click();
    await area.locator('.automations-task').waitFor();
    await area.screenshot({ path: join(artifacts, 'overview-dark.png') });
    await app!.close();
    app = undefined;

    // 宿主关闭后预置真实持久记录，下一次启动经正常接口读取。
    const database = await openDatabase({
      databasePath: join(profile, 'storage/limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      const store = database.store as unknown as SyncStore;
      const expiredAt = Date.now() - 86_400_000;
      store.insertAutomation({
        automationId: 'expired-task',
        title: '已结束的任务',
        prompt: '保留原来的执行记录',
        cronExpr: '0 9 * * *',
        workspaceId: null,
        permissionMode: 'auto',
        origin: 'page',
        recurring: true,
        endAt: expiredAt,
        nextRunAt: expiredAt + 1000,
        now: expiredAt - 86_400_000,
      });
      store.claimDueAutomations({ now: Date.now(), misfireGraceMs: 60_000 });
      assert.equal(store.getAutomation('expired-task')?.lifecycleStatus, 'completed');
      for (let index = 0; index < 9; index++) {
        const sessionId = `automation-history-${index}`;
        database.store.createSession({
          sessionId,
          title: `摘要执行 ${index}`,
          conversationMode: 'work',
        });
        const runId = `${created.automationId}:manual:fixture-${index}`;
        const now = Date.now() - (10 - index) * 60_000;
        store.insertManualRun({ automationId: created.automationId, runId, now });
        store.markAutomationDispatched({ runId, sessionId, now });
        store.settleAutomationRun({
          sessionId,
          outcome: index === 7 ? 'failed' : 'succeeded',
          now,
        });
      }
    } finally {
      database.close();
    }
    page = await launch();
    area = page.locator('.automations-page:visible');
    await area.locator('.automations-task').filter({ hasText: '已结束的任务' }).click();
    await area.getByRole('button', { name: '编辑任务', exact: true }).click();
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('已结束但仍可改名');
    await area.getByRole('button', { name: '保存', exact: true }).click();
    await area.getByRole('heading', { name: '已结束但仍可改名', exact: true }).waitFor();
    await area.getByRole('button', { name: '删除', exact: true }).click();
    await area.getByRole('button', { name: '确认删除', exact: true }).click();
    await area.locator('.automations-task').click();
    await area.locator('.automations-run').nth(7).waitFor();
    await area.screenshot({ path: join(artifacts, 'detail-dark.png') });
    await area.getByRole('button', { name: '下一页', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.automations-run').length === 1);
    await area.getByRole('button', { name: '删除此条执行记录', exact: true }).click();
    await area.getByRole('button', { name: '确认删除', exact: true }).click();
    await area.locator('.automations-run').nth(7).waitFor();
    assert.equal(
      (
        await page.evaluate(
          async (id) => window.limea.listAutomationRuns({ automationId: id, limit: 100 }),
          created.automationId,
        )
      ).items.length,
      8,
    );
    await area.getByRole('button', { name: '打开会话', exact: true }).first().click();
    await page.locator('.automations-page:visible').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    await area.getByRole('heading', { name: '执行记录', exact: true }).waitFor();

    // 派发反馈用真实桥接边界注入结果，不触发模型请求。
    for (const [result, message] of [
      ['queued', '已受理，请在执行记录中查看结果。'],
      ['duplicate', '已有派发请求正在处理，请稍后查看执行记录。'],
      ['failed', '派发失败，请查看错误信息与执行记录。'],
    ] as const) {
      await app!.evaluate(
        ({ ipcMain }, { channel, result }) => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => result);
        },
        { channel: DESKTOP_IPC.runAutomationNow, result },
      );
      await area.getByRole('button', { name: '立即运行', exact: true }).click();
      await area.getByText(message, { exact: true }).waitFor();
    }
    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    await area.screenshot({ path: join(artifacts, 'detail-light.png') });
    await app!.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.unmaximize();
      win.setSize(900, 600);
    });
    for (const mode of ['detail', 'edit', 'overview']) {
      if (mode === 'edit')
        await area.getByRole('button', { name: '编辑任务', exact: true }).click();
      if (mode === 'overview') {
        await area.getByRole('button', { name: '取消', exact: true }).click();
        await area.getByRole('button', { name: '返回定时任务列表', exact: true }).click();
      }
      const bounds = await area.evaluate((el) => ({
        width: el.clientWidth,
        scroll: el.scrollWidth,
        height: el.clientHeight,
        content: el.scrollHeight,
      }));
      assert.ok(bounds.scroll <= bounds.width + 1, `${mode} horizontal overflow`);
      assert.ok(bounds.content > bounds.height, `${mode} should scroll vertically`);
      // 直接滚动鼠标，避免点击可视区外的控件时自动滚入视野掩盖裁切。
      await area.hover({ position: { x: 16, y: 120 } });
      await page.mouse.wheel(0, bounds.content);
      await page.waitForFunction(() => {
        const el = document.querySelector('.automations-page')!;
        return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
      });
      await page.mouse.wheel(0, -bounds.content);
      await page.waitForFunction(
        () => document.querySelector('.automations-page')!.scrollTop === 0,
      );
      await area.screenshot({ path: join(artifacts, `${mode}-narrow.png`) });
    }
    await area.locator('.automations-task').click();
    await app!.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        throw new Error('测试：保存暂不可用');
      });
    }, DESKTOP_IPC.updateAutomation);
    await area.getByRole('button', { name: '编辑任务', exact: true }).click();
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('失败后保留的草稿');
    await area.getByRole('button', { name: '保存', exact: true }).click();
    assert.equal(
      await area.getByRole('button', { name: '返回任务', exact: true }).isDisabled(),
      true,
    );
    await area.getByRole('alert').filter({ hasText: '测试：保存暂不可用' }).waitFor();
    assert.equal(
      await area.getByRole('textbox', { name: '标题', exact: true }).inputValue(),
      '失败后保留的草稿',
    );
    await area.getByRole('button', { name: '取消', exact: true }).click();
    await area.getByRole('button', { name: '放弃修改', exact: true }).click();
    await page.evaluate((id) => window.limea.deleteAutomation(id), created.automationId);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await area.getByRole('heading', { name: '任务已不存在或暂时不可用' }).waitFor();
    await area.getByRole('button', { name: '返回定时任务列表', exact: true }).click();
    await area.getByRole('heading', { name: '让第一件事自动发生' }).waitFor();
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('关窗后继续执行定时任务，重开原窗口后可主动退出', { timeout: 100_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-automation-background-'));
  const finishReply = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    request.resume();
    await finishReply.promise;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(protocolStream('chat-completions', { chunks: ['后台定时任务完成'] }));
  });
  let app: ElectronApplication | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const project = resolve('.');
    app = await electron.launch({ executablePath, args: [project], env });
    const page = await app.firstWindow();
    await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
    for (let attempt = 0; ; attempt++) {
      try {
        await page.evaluate(() => window.limea.listModelServices());
        break;
      } catch (error) {
        if (attempt >= 100) throw error;
        await delay(100);
      }
    }
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((service) => service.channels)
          .find((candidate) => candidate.providerId === 'minimax-cn')!;
        const model = channel.models.find((candidate) => candidate.apiModelId === 'MiniMax-M3')!;
        await window.limea.saveModelSettings({
          name: '后台定时任务模拟模型',
          providerId: channel.providerId,
          protocol: 'chat-completions',
          baseURL,
          apiKey: 'fixture-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );

    const task = await page.evaluate(() => {
      // 从真实分钟周期中间开始，提前关窗后等待正常调度器领取到期记录。
      const anchor = new Date(Date.now() - 45_000);
      return window.limea.createAutomation({
        title: '关闭主窗口后执行',
        prompt: '请回复后台定时任务完成',
        cronExpr: '* * * * *',
        scheduleRule: {
          unit: 'minute',
          interval: 1,
          hour: anchor.getHours(),
          minute: anchor.getMinutes(),
          anchorAt: anchor.getTime(),
        },
        recurring: false,
        maxRuns: 1,
      });
    });
    const windowId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id);
    await page.getByRole('button', { name: /^(关闭窗口|Close window)$/ }).click();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isVisible()) return new Promise<void>((resolve) => window.once('hide', resolve));
    });
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.isVisible()),
      ),
      [false],
    );
    assert.ok(task.nextRunAt && Date.now() < task.nextRunAt);

    let run: AutomationRun | undefined;
    const deadline = Date.now() + 60_000;
    do {
      run = await page.evaluate(async (automationId) => {
        const { items } = await window.limea.listAutomationRuns({ automationId });
        return items[0];
      }, task.automationId);
      // 先观察到后台运行，再让模拟模型完成响应。
      if (run?.outcome === 'running') finishReply.resolve();
      else if (
        run?.outcome ||
        run?.dispatchStatus === 'failed_to_dispatch' ||
        run?.dispatchStatus === 'skipped'
      )
        break;
      await delay(250);
    } while (Date.now() < deadline);
    assert.equal(run?.outcome, 'succeeded', run?.error);
    assert.ok(run.sessionId);
    assert.equal(run.trigger, 'schedule');
    assert.equal(run.scheduledAt, task.nextRunAt);
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
      false,
    );
    assert.equal(app.process().exitCode, null);

    const duplicate = spawn(executablePath, [project], { env, stdio: 'ignore' });
    try {
      const [code] = await once(duplicate, 'exit', { signal: AbortSignal.timeout(15_000) });
      assert.equal(code, 0);
    } finally {
      if (duplicate.exitCode === null) duplicate.kill();
    }
    assert.equal(
      await app.evaluate(async ({ BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        if (!window.isVisible()) await new Promise<void>((resolve) => window.once('show', resolve));
        return window.id;
      }),
      windowId,
    );

    const exited = once(app.process(), 'exit');
    await page.locator('button.sidebar-profile').click();
    await page.getByRole('menuitem', { name: /^(退出 LimeA|Quit LimeA)$/ }).click();
    const [code] = await exited;
    assert.equal(code, 0);
  } finally {
    finishReply.resolve();
    await app?.close();
    server.closeAllConnections();
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
