import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { PluginMarketItem } from '../src/shared/contracts/plugin-market.ts';

test('设置页插件市场支持失败重试、筛选详情、安装更新及管理入口', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-plugin-market-ui-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  const base: PluginMarketItem = {
    id: 'fixture.game',
    name: '测试小游戏',
    description: '按下牙齿开始游戏',
    author: '社区作者',
    category: 'games',
    version: '1.0.0',
    hostVersion: '>=0.1.0 <1',
    permissions: ['fs:plugin-data'],
    archive: 'game.zip',
    sha256: 'a'.repeat(64),
    compatible: true,
    installedVersion: null,
    installedStatus: null,
    updateAvailable: false,
  };
  try {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    // 先让宿主完成注册，再替换市场接口，避免启动时出现重复的 IPC 处理器。
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(async () => {
      try {
        return (await window.limea.getStartupState()).phase === 'shell-ready';
      } catch {
        return false;
      }
    });
    const catalogReads = await app.evaluateHandle(({ ipcMain }, base) => {
      let calls = 0;
      const initial = Promise.withResolvers<void>();
      const refresh = Promise.withResolvers<void>();
      const entries = [
        base,
        {
          ...base,
          id: 'fixture.wallpaper',
          name: '测试壁纸',
          category: 'appearance',
          installedVersion: '0.9.0',
          installedStatus: 'active',
          updateAvailable: true,
        },
        {
          ...base,
          id: 'fixture.future',
          name: '未来工具',
          category: 'tools',
          compatible: false,
          hostVersion: '>=2',
        },
      ];
      ipcMain.removeHandler('limea:plugins:market:list');
      ipcMain.handle('limea:plugins:market:list', async () => {
        if (++calls === 1) {
          await initial.promise;
          throw new Error('temporary network failure');
        }
        if (calls === 2) return [];
        if (calls === 4) await refresh.promise;
        return entries;
      });
      let failed = false;
      ipcMain.removeHandler('limea:plugins:market:install');
      ipcMain.handle('limea:plugins:market:install', (_event, input) => {
        const item = entries.find(
          (entry) => entry.id === input.id && entry.sha256 === input.sha256,
        );
        if (!item) throw new Error('invalid selection');
        if (!failed) {
          failed = true;
          throw new Error('download failed');
        }
        item.installedStatus = item.installedVersion ? 'pending-restart' : 'disabled';
        item.installedVersion = item.version;
        item.updateAvailable = false;
        return {
          revision: 1,
          selectedProviderId: null,
          providers: [],
          plugins: entries
            .filter((entry) => entry.installedVersion)
            .map((entry) => ({
              id: entry.id,
              name: entry.name,
              version: entry.installedVersion,
              enabled: entry.installedStatus !== 'disabled',
              status: entry.installedStatus,
            })),
        };
      });
      const view = () => ({
        revision: 1,
        plugins: entries
          .filter((entry) => entry.installedVersion)
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            version: entry.installedVersion,
            enabled: entry.installedStatus !== 'disabled',
            status: entry.installedStatus,
          })),
      });
      // 市场内启用复用插件管理的启停接口；替换为夹具，避免真实加载插件代码。
      ipcMain.removeHandler('limea:plugin:enabled');
      ipcMain.handle('limea:plugin:enabled', (_event, input) => {
        const item = entries.find((entry) => entry.id === input.pluginId);
        if (!item?.installedVersion) throw new Error('not installed');
        item.installedStatus = input.enabled ? 'active' : 'disabled';
        return view();
      });
      return { releaseInitial: initial.resolve, releaseRefresh: refresh.resolve };
    }, base);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1280, height: 960 }),
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '插件市场', exact: true })
      .click();
    const market = page.locator('.plugin-market-page:visible');
    const placeholder = market.locator('.plugin-market-skeletons .skeleton').first();
    try {
      await placeholder.waitFor();
      assert.equal(await market.getByRole('status').textContent(), '正在加载插件市场…');
      const style = await placeholder.evaluate((element) => {
        const { backgroundColor, animationName } = getComputedStyle(element);
        return { backgroundColor, animationName };
      });
      assert.notEqual(style.backgroundColor, 'rgba(0, 0, 0, 0)');
      assert.equal(style.animationName, 'none');
      await page.screenshot({ path: resolve('artifacts', 'plugin-market-loading.png') });
    } finally {
      await catalogReads.evaluate((gate) => gate.releaseInitial());
    }
    await market.getByRole('alert').waitFor();
    await placeholder.waitFor({ state: 'hidden' });
    await market.getByRole('button', { name: '刷新', exact: true }).click();
    await market.getByText('插件市场还没有上架内容').waitFor();
    await market.getByRole('button', { name: '刷新', exact: true }).click();
    await market.getByRole('button', { name: '查看 测试小游戏 详情' }).waitFor();
    assert.equal(await market.locator('.plugin-market-card').count(), 3);
    const refresh = market.getByRole('button', { name: '刷新', exact: true });
    const install = market.getByRole('button', { name: '安装', exact: true });
    try {
      await refresh.click();
      assert.equal(await market.locator('.plugin-market-grid').getAttribute('aria-busy'), 'true');
      assert.equal(await market.locator('.plugin-market-card').count(), 3);
      assert.equal(await placeholder.count(), 0);
      assert.equal(await install.isDisabled(), true);
    } finally {
      await catalogReads.evaluate((gate) => gate.releaseRefresh());
      await catalogReads.dispose();
    }
    await market.locator('.plugin-market-grid[aria-busy="false"]').waitFor();
    assert.equal(await install.isEnabled(), true);
    assert.equal(await market.getByRole('button', { name: '版本不兼容' }).isDisabled(), true);
    await market.getByRole('searchbox').fill('不存在');
    await market.getByText('没有找到匹配的插件').waitFor();
    await market.getByRole('searchbox').fill('');
    await market.getByRole('button', { name: '外观', exact: true }).click();
    assert.equal(await market.locator('.plugin-market-card').count(), 1);
    await market.getByRole('button', { name: '小游戏', exact: true }).click();
    await market.getByRole('button', { name: '查看 测试小游戏 详情' }).click();
    await market.getByText('fs:plugin-data', { exact: true }).waitFor();
    await mkdir(resolve('artifacts'), { recursive: true });
    await market.screenshot({ path: resolve('artifacts/plugin-market-detail.png') });
    await market.getByRole('button', { name: '安装', exact: true }).click();
    await market.getByRole('alert').waitFor();
    await market.getByRole('button', { name: '安装', exact: true }).click();
    await market.getByText('安装完成。插件默认停用，点击“启用”即可使用。').waitFor();
    assert.match(
      await market.locator('.plugin-market-trust').first().textContent(),
      /启用即信任插件代码/,
      '启用前应在操作旁提示信任插件代码',
    );
    await market.getByRole('button', { name: '启用', exact: true }).click();
    await market.getByText('已启用，可以开始使用。').waitFor();
    assert.equal(await market.locator('.plugin-market-trust').count(), 0);
    await market.locator('.plugin-market-installed').waitFor();
    await market.getByRole('button', { name: '返回插件列表' }).click();
    assert.equal(await market.locator('.plugin-market-count').textContent(), '1');
    await market.getByRole('button', { name: '全部分类', exact: true }).click();
    await market.getByRole('button', { name: '已安装', exact: true }).click();
    assert.equal(await market.locator('.plugin-market-card').count(), 2);
    await market.getByRole('button', { name: '更新', exact: true }).click();
    await market.getByText('更新已下载，重启 LimeA 后生效。').waitFor();
    assert.equal(await market.getByRole('button', { name: '重启后生效' }).isDisabled(), true);
    assert.equal(
      await market
        .locator('header')
        .getByRole('link', { name: '插件仓库', exact: true })
        .getAttribute('href'),
      'https://github.com/Playa-LimeA/LimeA-Plugins',
    );
    await mkdir(resolve('artifacts'), { recursive: true });
    await market.screenshot({ path: resolve('artifacts/plugin-market-repository.png') });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 950, height: 760 }),
    );
    assert.equal(
      await market.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      true,
    );
    await market.screenshot({ path: resolve('artifacts/plugin-market-repository-narrow.png') });
    await market.getByRole('button', { name: '管理插件', exact: true }).first().click();
    await page
      .locator('.settings-page:visible')
      .getByRole('heading', { name: '插件', exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
