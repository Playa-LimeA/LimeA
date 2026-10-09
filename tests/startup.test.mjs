import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));

test('真实 Electron 冷启动、桥接、单实例、两段式退出与正常重启', { timeout: 120_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-startup-'));
  const environment = { ...process.env, LIMEA_USER_DATA_DIR: userData };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;

  try {
    for (let run = 0; run < 2; run += 1) {
      const app = await electron.launch({ executablePath: electronPath, args: [project], env: environment });
      const electronProcess = app.process();
      const exitReport = join(userData, `exit-${run}.json`);
      const pageErrors = [];
      try {
        const page = await app.firstWindow();
        page.on('pageerror', (error) => pageErrors.push(error.message));
        if (run === 0) {
          await page.getByRole('combobox').selectOption('zh-CN');
        } else {
          // 上一轮退出前选择的语言应该在整个应用重启后保留。
          await page.getByRole('heading', { name: 'Desktop host is ready' }).waitFor();
          assert.equal(await page.locator('html').getAttribute('lang'), 'en-US');
          await page.getByRole('combobox').selectOption('zh-CN');
        }
        await page.getByRole('heading', { name: '桌面宿主已启动' }).waitFor();
        assert.equal(await page.title(), 'LimeA');
        const info = await page.evaluate(() => window.limea.getAppInfo());
        assert.equal(info.name, 'LimeA');
        assert.equal(info.version, manifest.version);
        assert.equal(info.versions.electron, manifest.devDependencies.electron);
        assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
        assert.deepEqual(await page.evaluate(() => Object.keys(window.limea)), ['getAppInfo', 'getStartupState', 'onStartupStateChanged']);
        assert.equal((await page.evaluate(() => window.limea.getStartupState())).phase, 'shell-ready');

        const preferences = await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          const prefs = window.webContents.getLastWebPreferences();
          return { sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration };
        });
        assert.deepEqual(preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false });

        await page.reload();
        await page.getByRole('heading', { name: '桌面宿主已启动' }).waitFor();
        await app.evaluate(({ app }) => app.emit('activate'));
        assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);

        if (run === 0) {
          await app.evaluate(({ app }) => {
            app.testSecondInstanceReceived = false;
            app.once('second-instance', () => { app.testSecondInstanceReceived = true; });
          });
          const duplicate = spawn(electronPath, [project], { env: environment, stdio: 'ignore' });
          try {
            const [code] = await once(duplicate, 'exit', { signal: AbortSignal.timeout(15_000) });
            assert.equal(code, 0);
            assert.equal(await app.evaluate(({ app }) => app.testSecondInstanceReceived), true);
            assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
          } finally {
            if (duplicate.exitCode === null) duplicate.kill();
          }

          await mkdir(join(project, 'artifacts'), { recursive: true });
          await page.screenshot({ path: join(project, 'artifacts/startup.png') });
        }
        await page.getByRole('combobox').selectOption('en-US');
        await page.getByRole('heading', { name: 'Desktop host is ready' }).waitFor();
        assert.equal(await page.locator('html').getAttribute('lang'), 'en-US');
        await page.reload();
        await page.getByRole('heading', { name: 'Desktop host is ready' }).waitFor();
        assert.deepEqual(pageErrors, []);
        await app.evaluate(({ app, BrowserWindow }, reportPath) => {
          const fs = process.getBuiltinModule('fs');
          const events = [];
          const states = [];
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          const send = contents.send.bind(contents);
          contents.send = (channel, ...args) => {
            if (channel === 'limea:app:startup-state-changed') states.push(args[0]);
            send(channel, ...args);
          };
          app.on('before-quit', (event) => events.push(event.defaultPrevented));
          app.on('will-quit', () => {
            fs.writeFileSync(reportPath, JSON.stringify({ events, states, windows: BrowserWindow.getAllWindows().length }));
          });
        }, exitReport);
        if (run === 1 && process.platform !== 'darwin') {
          const closed = app.waitForEvent('close');
          await app.evaluate(({ BrowserWindow }) => {
            setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 0);
          });
          await closed;
        }
      } finally {
        await app.close();
      }
      assert.equal(electronProcess.exitCode, 0);
      const report = JSON.parse(await readFile(exitReport, 'utf8'));
      assert.deepEqual(report.events, [true, false]);
      assert.equal(report.windows, 0);
      assert.deepEqual(report.states.map((state) => state.phase), ['quitting']);
    }
  } finally {
    // 只清理本测试创建的系统临时目录。
    assert.ok(userData.startsWith(join(tmpdir(), 'limea-startup-')));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
