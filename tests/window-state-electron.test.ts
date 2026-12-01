import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { ElectronApplication } from 'playwright';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

const electronPath: string = createRequire(import.meta.url)('electron');

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// page.waitForFunction 里的浏览器代码运行在渲染进程，这里只声明用例用到的桥接方法。
declare const window: Window & { limea: DesktopApi };

// electron.launch 只接受字符串环境变量，这里丢掉 process.env 里可能的 undefined。
function launcherEnvironment(overrides: Record<string, string>): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) inherited[key] = value;
  }
  return { ...inherited, ...overrides };
}

test(
  '真实窗口首次自适应，重启恢复边界与最大化，最小化退出不覆盖正常尺寸',
  { timeout: 90_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-window-electron-'));
    const environment = launcherEnvironment({
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    const filePath = join(userData, 'settings', 'window-state.json');
    let application: ElectronApplication | undefined;
    const launch = async () => {
      application = await electron.launch({
        executablePath: electronPath,
        args: [project],
        env: environment,
      });
      const page = await application.firstWindow();
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await application.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (window.isVisible()) return;
        return new Promise<void>((resolve) => window.once('show', () => resolve()));
      });
      return page;
    };
    const quit = async (closeWindow = true) => {
      const current = application;
      assert.ok(current);
      if (closeWindow) {
        const visible = await current.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.close();
          return window.isVisible();
        });
        assert.equal(visible, false);
        assert.equal(current.process().exitCode, null);
      }
      const exited = once(current.process(), 'exit');
      await current.evaluate(({ app }) => app.quit());
      const [code] = await exited;
      assert.equal(code, 0);
      await current.close();
      application = undefined;
    };
    try {
      await launch();
      assert.ok(application);
      const initial = await application.evaluate(({ BrowserWindow, screen }) => {
        const window = BrowserWindow.getAllWindows()[0];
        return {
          bounds: window.getBounds(),
          workArea: screen.getPrimaryDisplay().workArea,
          maximized: window.isMaximized(),
        };
      });
      assert.equal(initial.maximized, false);
      assert.ok(initial.bounds.x >= initial.workArea.x && initial.bounds.y >= initial.workArea.y);
      assert.ok(
        initial.bounds.x + initial.bounds.width <= initial.workArea.x + initial.workArea.width,
      );
      assert.ok(
        initial.bounds.y + initial.bounds.height <= initial.workArea.y + initial.workArea.height,
      );
      if (initial.workArea.width >= 1000 && initial.workArea.width <= 2200) {
        assert.ok(Math.abs(initial.bounds.width / initial.workArea.width - 0.88) < 0.001);
      }
      const normal = {
        x: initial.workArea.x + 24,
        y: initial.workArea.y + 24,
        width: Math.min(1032, initial.workArea.width - 48),
        height: Math.min(668, initial.workArea.height - 48),
      };
      await application.evaluate(
        ({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds),
        normal,
      );
      await quit();
      assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
        version: 1,
        bounds: normal,
        isMaximized: false,
      });

      await launch();
      assert.ok(application);
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].getBounds(),
        ),
        normal,
      );
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].maximize(),
      );
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].minimize(),
      );
      await quit(false);
      assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
        version: 1,
        bounds: normal,
        isMaximized: true,
      });

      await launch();
      assert.ok(application);
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          return { bounds: window.getNormalBounds(), maximized: window.isMaximized() };
        }),
        { bounds: normal, maximized: true },
      );
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].unmaximize(),
      );
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].getBounds(),
        ),
        normal,
      );
      await quit();

      await writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          bounds: { ...normal, x: 900_000, y: 900_000 },
          isMaximized: false,
        }),
      );
      await launch();
      assert.ok(application);
      const recovered = await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getBounds(),
      );
      assert.equal(recovered.width, normal.width);
      assert.equal(recovered.height, normal.height);
      assert.equal(
        recovered.x,
        Math.round(initial.workArea.x + (initial.workArea.width - normal.width) / 2),
      );
      assert.equal(
        recovered.y,
        Math.round(initial.workArea.y + (initial.workArea.height - normal.height) / 2),
      );
      await quit();
    } finally {
      if (application) await application.close();
      await rm(userData, { recursive: true, force: true });
    }
  },
);
