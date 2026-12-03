import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import type { PluginSettingsView } from '../src/shared/contracts/plugin-management.ts';

declare const window: Window & { limea: DesktopApi };

test('插件管理页展示状态、搜索筛选、失败恢复、升级目标与市场入口', { timeout: 60000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-plugin-management-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await app.evaluate(({ ipcMain, BrowserWindow }, channels) => {
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1400, height: 1000 });
      const state: PluginSettingsView = {
        revision: 1,
        viewMode: 'auto',
        plugins: [
          {
            id: 'fixture.game',
            name: '鲨鱼咬牙',
            version: '0.3.3',
            enabled: true,
            status: 'active',
            category: 'games',
            capabilities: ['miniGame', 'tools'],
            permissions: ['fs:plugin-data'],
          },
          {
            id: 'fixture.wallpaper',
            name: '桌面壁纸',
            version: '1.1.0',
            enabled: false,
            status: 'disabled',
            category: 'appearance',
            capabilities: ['background'],
            permissions: [],
          },
          {
            id: 'fixture.speech',
            name: '语音助手',
            version: '2.0.0',
            enabled: true,
            status: 'failed',
            reason: 'plugin-database-migration-failed',
            capabilities: ['speech'],
            permissions: ['fs:plugin-data'],
          },
          {
            id: 'fixture.notes',
            name: '笔记与文档工作台的较长插件名称',
            version: '1.2.0',
            enabled: true,
            status: 'pending-restart',
            category: 'efficiency',
            capabilities: ['miniApp'],
            permissions: ['fs:plugin-data'],
          },
        ],
      };
      for (const channel of [
        channels.getSearchSettings,
        channels.getPluginSettings,
        channels.setPluginEnabled,
        channels.setPluginTeamDirectEnabled,
        channels.setPluginViewMode,
        channels.importPlugin,
        channels.removePlugin,
      ])
        ipcMain.removeHandler(channel);
      const calls = globalThis as { searchSettingsReads?: number };
      calls.searchSettingsReads = 0;
      ipcMain.handle(channels.getSearchSettings, () => {
        calls.searchSettingsReads!++;
        throw new Error('插件管理不应读取搜索设置');
      });
      ipcMain.handle(channels.getPluginSettings, () => state);
      let failToggle = true;
      ipcMain.handle(channels.setPluginEnabled, (_event, input) => {
        if (failToggle) {
          failToggle = false;
          throw new Error('fixture-toggle-failed');
        }
        const plugin = state.plugins.find((item) => item.id === input.pluginId)!;
        plugin.enabled = input.enabled;
        plugin.status = input.enabled ? 'active' : 'disabled';
        return state;
      });
      ipcMain.handle(channels.setPluginTeamDirectEnabled, (_event, input) => {
        if (
          input.expected.installationId !== '11111111-1111-4111-8111-111111111111' ||
          input.expected.digest !== 'a'.repeat(64) ||
          input.expected.connectionId !== '22222222-2222-4222-8222-222222222222' ||
          input.expected.generation !== 1
        )
          throw new Error('missing-team-connection-identity');
        const plugin = state.plugins.find((item) => item.id === input.pluginId)!;
        plugin.connectionAccess = {
          installationId: '11111111-1111-4111-8111-111111111111',
          digest: 'a'.repeat(64),
          permissionLabel: 'notion-read-write',
          teamDirectEnabled: input.enabled,
        };
        return state;
      });
      ipcMain.handle(
        channels.setPluginViewMode,
        (_event, input: { viewMode: 'auto' | 'list' | 'grid' }) => {
          state.viewMode = input.viewMode;
          return state;
        },
      );
      ipcMain.handle(channels.importPlugin, (_event, input) => {
        if (!input) return null;
        if (input !== 'fixture.game') throw new Error('wrong-plugin-target');
        const plugin = state.plugins[0]!;
        plugin.version = '0.4.0';
        plugin.status = 'pending-restart';
        return state;
      });
      ipcMain.handle(channels.removePlugin, (_event, input) => {
        state.plugins = state.plugins.filter((plugin) => plugin.id !== input);
        return state;
      });
    }, DESKTOP_IPC);
    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '插件', exact: true })
      .click();
    const manager = page.locator('.plugin-management-page:visible');
    const cards = manager.locator('.plugin-manager-card');
    await cards.last().waitFor();
    assert.equal(await cards.count(), 4);
    assert.equal(
      await manager.locator('.plugin-manager-status[data-status=pending-restart]').count(),
      1,
    );
    await manager.getByRole('button', { name: '待处理', exact: true }).click();
    assert.equal(await cards.count(), 2);
    await manager.getByRole('button', { name: '全部', exact: true }).click();
    await manager.getByRole('searchbox').fill('小游戏');
    assert.equal(await cards.count(), 1);
    await manager.getByRole('searchbox').fill('不存在');
    await manager.getByRole('heading', { name: '没有符合条件的插件' }).waitFor();
    await manager.getByRole('button', { name: '清除筛选' }).click();
    const game = cards.filter({ hasText: '鲨鱼咬牙' });
    await game.getByRole('switch').click();
    await manager.getByRole('alert').waitFor();
    assert.equal(await game.getByRole('switch').getAttribute('aria-checked'), 'true');
    await game.getByRole('switch').click();
    await game.locator('.plugin-manager-status[data-status=disabled]').waitFor();
    await game.getByRole('button', { name: /更多操作/ }).click();
    await page.getByRole('button', { name: '从目录升级', exact: true }).click();
    await game.getByText('v0.4.0', { exact: true }).waitFor();
    await mkdir(resolve('artifacts'), { recursive: true });
    await manager.screenshot({ path: resolve('artifacts/plugin-management-states.png') });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 950, height: 760 }),
    );
    assert.ok(await manager.evaluate((element) => element.scrollWidth <= element.clientWidth));
    await manager.screenshot({ path: resolve('artifacts/plugin-management-narrow.png') });
    await manager.getByRole('button', { name: '列表视图' }).click();
    await manager.locator('.plugin-manager-row').last().waitFor();
    assert.equal(await manager.locator('.plugin-manager-row').count(), 4);
    assert.equal(await manager.locator('.plugin-manager-group').count(), 3);
    assert.equal(
      await manager.locator('.plugin-manager-status[data-status=pending-restart]').count(),
      2,
    );
    await manager.screenshot({ path: resolve('artifacts/plugin-management-list.png') });
    await manager.getByRole('button', { name: '卡片视图' }).click();
    await cards.last().waitFor();
    const toggled = await page.evaluate(() =>
      (window as unknown as { limea: DesktopApi }).limea.setPluginTeamDirectEnabled({
        pluginId: 'fixture.game',
        enabled: true,
        expected: {
          installationId: '11111111-1111-4111-8111-111111111111',
          digest: 'a'.repeat(64),
          connectionId: '22222222-2222-4222-8222-222222222222',
          generation: 1,
        },
      }),
    );
    assert.equal(
      toggled.plugins.find((p) => p.id === 'fixture.game')?.connectionAccess?.teamDirectEnabled,
      true,
    );
    while (await cards.count()) {
      const before = await cards.count();
      await cards
        .first()
        .getByRole('button', { name: /更多操作/ })
        .click();
      await page.getByRole('button', { name: /^移除 / }).click();
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll('.plugin-management-page .plugin-manager-card').length < count,
        before,
      );
    }
    await manager.getByRole('heading', { name: '还没有安装插件' }).waitFor();
    assert.equal(
      await app.evaluate(
        () => (globalThis as { searchSettingsReads?: number }).searchSettingsReads,
      ),
      0,
    );
    await manager.getByRole('button', { name: '逛逛插件市场' }).click();
    await page
      .locator('.plugin-market-page:visible')
      .getByRole('heading', { name: '插件市场', exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
