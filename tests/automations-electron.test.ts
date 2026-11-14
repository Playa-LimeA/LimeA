import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { AutomationStore } from '../src/application/ports/automation-store.ts';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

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
      env: { ...env, LIMEA_USER_DATA_DIR: profile, LIMEA_DISABLE_SANDBOX_SETUP: '1' },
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
    await area.locator('.automations-template-card').first().click();
    assert.equal(
      await area.getByRole('textbox', { name: '标题', exact: true }).inputValue(),
      '工作日站会摘要',
    );
    await area.getByRole('textbox', { name: '标题', exact: true }).fill('每日工作整理');
    await area.getByRole('button', { name: '保存', exact: true }).click();
    await area.getByRole('heading', { name: '每日工作整理', exact: true }).waitFor();
    const created = await page.evaluate(async () => (await window.limea.listAutomations())[0]!);
    assert.equal(created.title, '每日工作整理');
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
    assert.equal(saved.nextRunAt, created.nextRunAt, '仅改标题不应重排执行计划');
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
      win.setSize(900, 760);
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
      }));
      assert.ok(bounds.scroll <= bounds.width + 1, `${mode} horizontal overflow`);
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
