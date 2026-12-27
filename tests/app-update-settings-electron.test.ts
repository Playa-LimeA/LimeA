import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

test('未配置发布信任时，应用更新设置跟随下载源且不发起检查', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-app-update-settings-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });
    const updateRequests = await app.evaluateHandle(() => {
      const originalFetch = globalThis.fetch;
      const requests: string[] = [];
      globalThis.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/update.json')) {
          requests.push(url);
          return Promise.reject(new Error('未配置发布信任时不应请求更新清单'));
        }
        return originalFetch(input, init);
      };
      return requests;
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    const waitForShell = () =>
      page.evaluate(async () => {
        const ready = Promise.withResolvers<void>();
        const accept = (state: { phase: string }) => {
          if (state.phase === 'shell-ready') ready.resolve();
          if (state.phase === 'failed' || state.phase === 'quitting')
            ready.reject(new Error('桌面宿主未能启动'));
        };
        const unsubscribe = window.limea.onStartupStateChanged(accept);
        const timeout = setTimeout(() => ready.reject(new Error('桌面宿主就绪超时')), 15_000);
        try {
          accept(await window.limea.getStartupState());
          await ready.promise;
        } finally {
          clearTimeout(timeout);
          unsubscribe();
        }
      });
    await page.waitForURL((url) => url.protocol === 'file:');
    await waitForShell();
    await page.evaluate(() => localStorage.setItem('limea.language', 'zh-CN'));
    await page.reload();
    await waitForShell();

    const workspace = page.locator('.workspace-root:visible');
    const updates = workspace.getByRole('region', { name: '应用更新', exact: true });
    const openGeneral = async () => {
      await workspace.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await workspace.getByRole('button', { name: '常规', exact: true }).click();
      await updates.getByText('请通过官方渠道获取更新。').waitFor();
    };
    const source = workspace.getByRole('combobox', { name: '下载来源', exact: true });
    const checkSource = async (expected: 'github' | 'gitcode') => {
      const label = expected === 'github' ? 'GitHub' : 'GitCode（国内）';
      await source.getByText(label, { exact: true }).waitFor();
      const state = await page.evaluate(() => window.limea.getAppUpdateState());
      assert.equal(state.source, expected);
    };
    await openGeneral();
    await checkSource('github');
    const appInfo = await page.evaluate(() => window.limea.getAppInfo());
    await updates.getByText(`v${appInfo.version}`, { exact: true }).waitFor();
    assert.equal(await updates.getByRole('button', { name: '检查更新' }).count(), 0);
    assert.equal(await updates.getByRole('button', { name: '打开发行页' }).count(), 0);

    await source.click();
    await page.getByRole('option', { name: 'GitCode（国内）', exact: true }).click();
    await workspace.getByText('下载源已保存。', { exact: true }).waitFor();
    await checkSource('gitcode');
    const snapshot = await page.evaluate(() => window.limea.requestAppUpdate('check'));
    assert.equal(snapshot.source, 'gitcode');
    assert.equal(snapshot.phase, 'unavailable');
    assert.equal(snapshot.releasePageAvailable, false);

    await workspace.getByRole('button', { name: '返回工作区', exact: true }).click();
    await updates.waitFor({ state: 'hidden' });
    await openGeneral();
    await checkSource('gitcode');

    const hidden = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.close();
      return !window.isVisible();
    });
    assert.equal(hidden, true);
    await app.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const shown = new Promise<void>((resolve) => window.once('show', resolve));
      app.emit('activate');
      return shown;
    });
    await checkSource('gitcode');
    assert.deepEqual(await updateRequests.jsonValue(), []);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
