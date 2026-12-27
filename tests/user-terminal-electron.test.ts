import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { openWorkspaceLauncher } from './fixtures/workspace-launcher.ts';
declare const window: Window & { limea: DesktopApi };

test(
  'manual terminal: real input, reconnect, session isolation, resize and child cleanup',
  { timeout: 90000, skip: process.platform !== 'win32' },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-user-terminal-'));
    const workspace = join(profile, 'workspace');
    await mkdir(workspace);
    const db = await openDatabase({
      databasePath: join(profile, 'storage/limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    db.store.registerWorkspace({
      workspaceId: 'terminal-workspace',
      root: workspace,
      kind: 'project',
      selected: true,
    });
    for (const sessionId of ['terminal-one', 'terminal-two']) {
      db.store.createSession({ sessionId, title: sessionId, conversationMode: 'work' });
      db.store.setSessionWorkspace({ sessionId, workspaceRoot: workspace });
      db.store.beginRun({
        sessionId,
        runId: `${sessionId}-run`,
        requestKey: 'seed',
        inputMessageId: `${sessionId}-user`,
        outputMessageId: `${sessionId}-answer`,
        content: '终端验证',
      });
      db.store.finishRun({
        runId: `${sessionId}-run`,
        revision: 1,
        content: '准备完成',
        status: 'completed',
      });
    }
    db.store.saveUserTerminal({
      terminalId: 'previous-boot',
      sessionId: 'terminal-two',
      title: 'Previous terminal',
      cwd: workspace,
      status: 'running',
      cols: 80,
      rows: 24,
      exitCode: null,
      createdAt: Date.now(),
      inputRevision: 1,
      inputPending: true,
      screen: 'SAVED_BEFORE_RESTART',
    });
    await db.close();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_MODEL_HTTP_DEBUG: '0',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const logs: string[] = [];
    let childPid: number | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      app.process().stderr?.on('data', (chunk) => logs.push(String(chunk)));
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.locator('[data-session-id="terminal-one"]').first().waitFor();
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      const launcher = await openWorkspaceLauncher(page);
      await launcher.getByRole('button', { name: '终端', exact: true }).click();
      const panel = page.locator('.workspace-root:visible .user-terminal-panel');
      await panel.getByText('请先打开已保存的会话，再新建终端。', { exact: true }).waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.user-terminal-toolbar option')].some(
          (el) => el.textContent === 'Command Prompt',
        ),
      );
      assert.equal(await panel.getByRole('combobox', { name: '命令解释器' }).isEnabled(), true);
      assert.equal(
        await panel.getByRole('button', { name: '新建终端', exact: true }).isEnabled(),
        false,
      );
      await mkdir(resolve('artifacts/user-terminal'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/user-terminal/empty.png') });
      await page.locator('[data-session-id="terminal-one"]').first().click();
      await page.locator('.details-launcher-entry').filter({ hasText: '终端' }).click();
      const emptyBounds = await panel.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const host = element.closest('.workspace-tab-panel')!.getBoundingClientRect();
        const empty = element.querySelector('.user-terminal-empty')!.getBoundingClientRect();
        return {
          widthGap: host.width - bounds.width,
          centerGap: empty.left + empty.width / 2 - (host.left + host.width / 2),
        };
      });
      assert.ok(
        Math.abs(emptyBounds.widthGap) <= 1,
        `terminal must fill pane: ${JSON.stringify(emptyBounds)}`,
      );
      assert.ok(
        Math.abs(emptyBounds.centerGap) <= 1,
        'empty state must be centered in the entire pane',
      );
      const select = panel.getByRole('combobox', { name: '命令解释器' });
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.user-terminal-toolbar option')].some(
          (el) => el.textContent === 'Command Prompt',
        ),
      );
      await select.selectOption({ label: 'Command Prompt' });
      await panel.getByRole('button', { name: '新建终端', exact: true }).click();
      const input = panel.getByRole('textbox', { name: '终端输入' });
      await input.waitFor();
      await page.waitForFunction(() => {
        const outer = document.querySelector('.user-terminal-screen');
        const screen = outer?.querySelector('.xterm-screen');
        if (!outer || !screen || screen.getBoundingClientRect().height === 0) return false;
        return outer.getBoundingClientRect().bottom - screen.getBoundingClientRect().bottom >= 28;
      });
      const send = async (text: string) => {
        await input.focus();
        await page.keyboard.insertText(text);
        await page.keyboard.press('Enter');
      };
      await send('set LIMEA_TERMINAL_TEST=RECONNECTED_OK');
      await send('echo INITIAL_OUTPUT');
      await page.waitForFunction(async () => {
        const list = await window.limea.terminalRequest({
          action: 'list',
          sessionId: 'terminal-one',
        });
        const terminalId = list.terminals?.[0]?.terminalId;
        if (!terminalId) return false;
        const read = await window.limea.terminalRequest({
          action: 'read',
          sessionId: 'terminal-one',
          terminalId,
        });
        return read.output?.data.includes('INITIAL_OUTPUT');
      });
      const terminalId = await page.evaluate(
        async () =>
          (await window.limea.terminalRequest({ action: 'list', sessionId: 'terminal-one' }))
            .terminals![0]!.terminalId,
      );
      const denied = await page.evaluate(async (terminalId) => {
        try {
          await window.limea.terminalRequest({
            action: 'write',
            sessionId: 'terminal-two',
            terminalId,
            data: 'echo CROSS_SESSION\r',
          });
          return false;
        } catch {
          return true;
        }
      }, terminalId);
      assert.equal(denied, true);
      await panel.getByRole('button', { name: '新建终端', exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll('.user-terminal-tab').length === 2,
      );
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      const terminalRows = page
        .locator('.session-status-row')
        .filter({ hasText: 'Command Prompt' });
      await terminalRows.nth(1).waitFor();
      assert.equal(await page.getByText('npm run dev', { exact: true }).count(), 0);
      await terminalRows.first().click();
      await page.waitForFunction(
        () =>
          document.querySelector('.user-terminal-tab button')?.getAttribute('aria-selected') ===
          'true',
      );
      // Close only the second terminal so the existing reconnect assertions target the first.
      await panel.getByRole('button', { name: '关闭终端', exact: true }).nth(1).click();
      await page.getByRole('button', { name: '收起右侧栏', exact: true }).click();
      assert.equal(
        await page.evaluate(
          async () =>
            (await window.limea.terminalRequest({ action: 'list', sessionId: 'terminal-one' }))
              .terminals![0]!.status,
        ),
        'running',
      );
      await page.locator('[data-session-id="terminal-two"]').first().click();
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      await page.locator('.session-status-row').filter({ hasText: 'Previous terminal' }).waitFor();
      assert.equal(
        await page.locator('.session-status-row').filter({ hasText: 'Command Prompt' }).count(),
        0,
      );
      await page.getByRole('button', { name: '收起会话状态', exact: true }).first().click();
      const recovered = await page.evaluate(() =>
        window.limea.terminalRequest({
          action: 'read',
          sessionId: 'terminal-two',
          terminalId: 'previous-boot',
        }),
      );
      assert.equal(recovered.terminal?.status, 'interrupted');
      assert.equal(recovered.terminal?.inputPending, true);
      assert.equal(recovered.output?.data, 'SAVED_BEFORE_RESTART');
      await page.locator('[data-session-id="terminal-one"]').first().click();
      await page.reload();
      await page.locator('[data-session-id="terminal-one"]').first().click();
      await page.getByRole('button', { name: '展开右侧栏', exact: true }).click();
      await page.locator('.details-launcher-entry').filter({ hasText: '终端' }).click();
      await input.waitFor();
      await send('echo %LIMEA_TERMINAL_TEST%');
      await page.waitForFunction(
        async (terminalId) =>
          (
            await window.limea.terminalRequest({
              action: 'read',
              sessionId: 'terminal-one',
              terminalId,
            })
          ).output?.data.includes('RECONNECTED_OK'),
        terminalId,
      );
      await app.browserWindow(page).then((win) => win.evaluate((w) => w.setSize(1080, 760)));
      await mkdir(resolve('artifacts/user-terminal'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/user-terminal/terminal.png') });
      await send(
        `node -e "require('fs').writeFileSync('child.pid', String(process.pid)); setInterval(()=>{},1000)"`,
      );
      for (let i = 0; i < 100; i++) {
        try {
          childPid = Number(await readFile(join(workspace, 'child.pid'), 'utf8'));
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      assert.ok(childPid);
      await panel.getByRole('button', { name: '关闭终端', exact: true }).click();
      await page.waitForFunction(
        async () =>
          !(await window.limea.terminalRequest({ action: 'list', sessionId: 'terminal-one' }))
            .terminals?.length,
      );
      let alive = true;
      for (let i = 0; i < 50; i++) {
        try {
          process.kill(childPid, 0);
          await new Promise((r) => setTimeout(r, 100));
        } catch {
          alive = false;
          break;
        }
      }
      assert.equal(alive, false, 'closing terminal must terminate its attached child');
    } catch (error) {
      console.error(logs.join('').slice(-6000));
      throw error;
    } finally {
      await app?.close();
      const boundary = relative(tmpdir(), profile);
      assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
