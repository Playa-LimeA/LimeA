import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { ElectronApplication, Page } from 'playwright';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

const electronPath: string = createRequire(import.meta.url)('electron');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');

declare const window: Window & { limea: DesktopApi };

const REQUEST_SOURCE =
  /请求来源不是应用主界面|did not originate from the main application interface/;
const HANDLER_ERROR = /Error occurred in handler for '([^']+)'/g;

function launcherEnvironment(overrides: Record<string, string>): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) inherited[key] = value;
  }
  return { ...inherited, ...overrides };
}

async function openGameCenter(application: ElectronApplication, main: Page): Promise<Page> {
  const opened = application.waitForEvent('window');
  await main.locator('.workspace-root:visible .sidebar-game-center').click();
  const page = await opened;
  await page.waitForSelector('.game-tile');
  return page;
}

/** 在渲染进程里画一张纯色 PNG，作为上传用的本地图片。 */
async function solidPng(page: Page, color: string): Promise<Buffer> {
  const url = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 800;
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }, color);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

const windowCount = (application: ElectronApplication) =>
  application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test(
  '侧栏打开单实例游戏中心窗口，首页、返回、IPC 白名单与关闭行为',
  { timeout: 120_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-game-center-electron-'));
    const environment = launcherEnvironment({
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        executablePath: electronPath,
        args: [project],
        env: environment,
      });
      let stderr = '';
      application.process().stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const main = await application.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await main.waitForSelector('.workspace-root:visible .sidebar-game-center');

      // 打开游戏中心：你画我猜和三个占位游戏，主窗口仍在。
      const before = stderr.length;
      const game = await openGameCenter(application, main);
      assert.equal(await windowCount(application), 2);
      assert.equal(await game.locator('.game-tile').count(), 5);
      assert.match(await game.title(), /LimeA (游戏中心|Game Center)/);
      assert.equal(await game.locator('.workspace-layout').count(), 0);

      // 再点一次只聚焦，不新建窗口。
      await main.locator('.workspace-root:visible .sidebar-game-center').click();
      await main.waitForTimeout(300);
      assert.equal(await windowCount(application), 2);

      // 进入占位页，Esc 和返回按钮都回到首页。
      await game.locator('.game-tile[data-game-id="estate-tycoon"]').click();
      await game.waitForSelector('.game-coming-soon');
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });
      await game.locator('.game-tile[data-game-id="mystery-script"]').click();
      await game.locator('.game-center-back').click();
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });

      // 关闭后最近打开的游戏出现在程序坞；设置里换墙纸立即生效并在重开后保留。
      assert.equal(await game.locator('.gc-dock-item').count(), 3);
      await game.locator('.gc-dock-item[data-launch-id="settings"]').click();
      await game.locator('[data-wallpaper-option="tide"]').click();
      assert.equal(await game.locator('.game-center').getAttribute('data-wallpaper'), 'tide');

      // 上传照片：非图片文件给出错误且不保存；亮照片配深色字，暗照片配浅色字，上传后立即选用。
      const upload = game.locator('[data-wallpaper-input]');
      const photos = game.locator('[data-wallpaper-option^="photo:"]');
      const root = game.locator('.game-center');
      await upload.setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not an image'),
      });
      await game.locator('.gc-wallpaper-photo-status[role="alert"]').waitFor();
      assert.equal(await photos.count(), 0);
      assert.equal(await root.getAttribute('data-wallpaper'), 'tide');

      await upload.setInputFiles({
        name: 'bright.png',
        mimeType: 'image/png',
        buffer: await solidPng(game, '#f4f1e6'),
      });
      await photos.first().waitFor();
      assert.equal(await root.getAttribute('data-wallpaper'), 'custom');
      assert.equal(await root.getAttribute('data-ink'), 'dark');
      assert.equal(await game.locator('.game-center > .gc-wallpaper-photo').count(), 1);
      assert.equal(await game.locator('.gc-wallpaper-photo-status[role="alert"]').count(), 0);

      await upload.setInputFiles({
        name: 'night.png',
        mimeType: 'image/png',
        buffer: await solidPng(game, '#101828'),
      });
      await game.waitForFunction(
        () => document.querySelectorAll('[data-wallpaper-option^="photo:"]').length === 2,
      );
      assert.equal(await root.getAttribute('data-ink'), 'light');
      assert.equal(await photos.nth(1).getAttribute('aria-checked'), 'true');
      assert.match((await photos.nth(1).textContent()) ?? '', /night/);
      await game.keyboard.press('Escape');
      await game.waitForSelector('.gc-app-layer', { state: 'detached' });

      // 打开期间只有语言初始化那一次被拒绝调用，不出现背景层或插件接口的被拒请求。
      await game.waitForTimeout(500);
      const rejected = [...stderr.slice(before).matchAll(HANDLER_ERROR)].map((match) => match[1]);
      assert.deepEqual(
        rejected.filter((channel) => channel !== 'limea:first-launch:get'),
        [],
      );

      // 已放开的只读接口可用；其他模块的接口一律拒绝。
      await game.evaluate(async () => {
        await window.limea.getAppearanceSettings();
        await window.limea.getSystemLanguage();
        await window.limea.getWindowState();
      });
      const results = await game.evaluate(async () => {
        const attempt = async (call: () => Promise<unknown>) => {
          try {
            await call();
            return 'allowed';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          sessions: await attempt(() => window.limea.listSessions()),
          plugins: await attempt(() => window.limea.getPluginSettings()),
          terminal: await attempt(() =>
            window.limea.terminalRequest({} as Parameters<DesktopApi['terminalRequest']>[0]),
          ),
          characters: await attempt(() => window.limea.getCharacterSettings()),
          openGameCenter: await attempt(() => window.limea.openGameCenter()),
        };
      });
      for (const [name, message] of Object.entries(results))
        assert.match(message, REQUEST_SOURCE, `${name} 应被拒绝`);
      // 证明上面的“无被拒请求”检查确实能从主进程输出里看到拒绝记录。
      await game.waitForTimeout(200);
      assert.ok(
        [...stderr.slice(before).matchAll(HANDLER_ERROR)].some(
          (match) => match[1] === 'limea:chat:list-sessions',
        ),
        '主进程输出中应能看到被拒绝的处理器记录',
      );

      // 游戏中心窗口的最大化按发送方执行，不动主窗口。
      const maximized = await game.evaluate(() => window.limea.toggleMaximizeWindow());
      assert.equal(maximized.isMaximized, true);
      assert.equal(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some(
            (window) => !window.webContents.getURL().includes('surface=') && window.isMaximized(),
          ),
        ),
        false,
      );
      const restored = await game.evaluate(() => window.limea.toggleMaximizeWindow());
      assert.equal(restored.isMaximized, false);

      // 主窗口的最大化切换保持原行为。
      assert.equal(
        (await main.evaluate(() => window.limea.toggleMaximizeWindow())).isMaximized,
        true,
      );
      assert.equal(
        (await main.evaluate(() => window.limea.toggleMaximizeWindow())).isMaximized,
        false,
      );

      // 设置尺寸后关闭：主窗口与应用不受影响，重新打开时沿用尺寸。
      const bounds = await application.evaluate(({ BrowserWindow, screen }) => {
        const target = BrowserWindow.getAllWindows().find((window) =>
          window.webContents.getURL().includes('surface=game-center'),
        );
        const area = screen.getPrimaryDisplay().workArea;
        const next = {
          x: area.x + 40,
          y: area.y + 40,
          width: Math.min(1000, area.width - 80),
          height: Math.min(700, area.height - 80),
        };
        target?.setBounds(next);
        return next;
      });
      const closed = game.waitForEvent('close');
      await game.evaluate(() => window.limea.closeWindow());
      await closed;
      assert.equal(await windowCount(application), 1);
      assert.equal(application.process().exitCode, null);

      // 重开后照片仍在且保持选用；删除选用中的照片后回到默认墙纸。
      const reopened = await openGameCenter(application, main);
      const reopenedRoot = reopened.locator('.game-center');
      await reopened.locator('.game-center > .gc-wallpaper-photo').waitFor();
      assert.equal(await reopenedRoot.getAttribute('data-wallpaper'), 'custom');
      assert.equal(await reopenedRoot.getAttribute('data-ink'), 'light');
      await reopened.locator('.gc-dock-item[data-launch-id="settings"]').click();
      const reopenedPhotos = reopened.locator('[data-wallpaper-option^="photo:"]');
      await reopenedPhotos.nth(1).waitFor();
      await reopened.locator('.gc-wallpaper-photo-option').nth(1).hover();
      await reopened.locator('[data-wallpaper-remove]').nth(1).click();
      await reopened.waitForFunction(
        () => document.querySelectorAll('[data-wallpaper-option^="photo:"]').length === 1,
      );
      assert.equal(await reopenedRoot.getAttribute('data-wallpaper'), 'lime');
      assert.equal(await reopened.locator('.game-center > .gc-wallpaper-photo').count(), 0);
      await reopened.keyboard.press('Escape');
      await reopened.waitForSelector('.gc-app-layer', { state: 'detached' });
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((window) => window.webContents.getURL().includes('surface=game-center'))
            ?.getBounds(),
        ),
        bounds,
      );
      assert.ok(reopened);

      const exited = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      const [code] = await exited;
      assert.equal(code, 0);
      await application.close();
      application = undefined;
    } finally {
      await application?.close().catch(() => undefined);
      await rm(userData, { recursive: true, force: true });
    }
  },
);
