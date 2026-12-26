import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { IpcMainInvokeEvent } from 'electron';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

async function waitUntil(check: () => Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, '异步界面事实没有在期限内落定');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test(
  '输入框会话命令：选择与发送分离、撤销、粘贴、目标发送与侧聊草稿',
  { timeout: 150_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-command-composer-'));
    const database = await openDatabase({
      databasePath: join(directory, 'storage/limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    for (const sessionId of [
      'composer-source',
      'composer-other',
      'composer-branch-retry',
      'composer-compact-retry',
    ]) {
      database.store.createSession({ sessionId, title: sessionId, conversationMode: 'work' });
      const priorTurns = sessionId === 'composer-compact-retry' ? 3 : 1;
      for (let turn = 1; turn <= priorTurns; turn++) {
        const runId = `${sessionId}-run-${turn}`;
        database.store.beginRun({
          sessionId,
          runId,
          requestKey: runId,
          inputMessageId: `${runId}-input`,
          outputMessageId: `${runId}-output`,
          content: '已有问题',
        });
        database.store.finishRun({
          runId,
          revision: 1,
          status: 'completed',
          content: '冻结的已有回复',
        });
      }
    }
    const branchInput = database.store.acceptConversationCommand({
      requestKey: 'branch-retry-request',
      sourceSessionId: 'composer-branch-retry',
      command: 'branch',
      content: '保存的分支正文',
    });
    const branchAttempt = { requestKey: branchInput.requestKey, attempt: branchInput.attempt };
    const preparedBranch = database.store.prepareConversationCommandTarget(branchAttempt);
    database.store.failConversationCommand({
      ...branchAttempt,
      status: 'failed',
      errorCode: 'session-busy',
    });
    database.close();
    let app: ElectronApplication | undefined;
    const requests: string[] = [];
    const held = new Set<ServerResponse>();
    let failArchive = false;
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push(body);
      if (failArchive && body.includes('请将以下历史整理为本会话的私有归档')) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({ error: { message: '归档请求失败', type: 'invalid_request_error' } }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      if (body.includes('_HOLD_MAIN_')) {
        held.add(response);
        response.on('close', () => held.delete(response));
      } else response.end(protocolStream('chat-completions', { chunks: ['侧聊回答'] }));
    });
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
        env: environment,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await waitUntil(() =>
        page.evaluate(async () => (await window.limea?.getStartupState())?.phase === 'shell-ready'),
      );
      const root = () => page.locator('.workspace-root:visible');
      const composer = () => root().locator('.cy-composer');
      const input = () => composer().locator('textarea, [contenteditable="true"]').first();
      const slashMenu = page.getByRole('listbox', { name: '命令、技能与插件', exact: true });
      const command = (name: string) => slashMenu.getByRole('option').filter({ hasText: name });
      const selectSource = async (id = 'composer-source') => {
        await root().locator(`[data-session-id="${id}"]`).click();
        await root().locator(`[data-session-id="${id}"][data-selected="true"]`).waitFor();
        await composer().waitFor();
      };
      const openCommands = async () => {
        await input().focus();
        await page.keyboard.press('End');
        await input().pressSequentially('/');
        await slashMenu.waitFor();
        assert.equal(await input().evaluate((element) => element === document.activeElement), true);
      };
      const choose = async (name: string) => {
        await openCommands();
        await command(name).click();
      };
      await selectSource();
      assert.equal(await root().getByRole('button', { name: '命令', exact: true }).count(), 0);
      const add = root().getByRole('button', { name: '添加到输入框', exact: true });
      const addMenu = page.getByRole('menu', { name: '添加到输入框' });
      await openCommands();
      await add.click();
      await addMenu.waitFor();
      await slashMenu.waitFor({ state: 'hidden' });
      assert.deepEqual(await addMenu.getByRole('menuitem').allTextContents(), [
        '上传附件',
        '命令',
        '技能',
        '插件',
      ]);
      const upload = addMenu.getByRole('menuitem', { name: '上传附件', exact: true });
      assert.equal(await upload.isEnabled(), true);
      assert.equal(await addMenu.getByRole('separator').count(), 1);
      await mkdir(resolve('artifacts/composer-add-menu'), { recursive: true });
      await addMenu.screenshot({ path: resolve('artifacts/composer-add-menu/main.png') });
      await page.keyboard.press('Escape');
      await addMenu.waitFor({ state: 'hidden' });
      assert.equal(await input().inputValue(), '/');
      await input().fill('');
      await openCommands();
      await page.keyboard.press('Tab');
      await waitUntil(() => add.evaluate((element) => element === document.activeElement));
      await page.keyboard.press('Tab');
      const permission = root().getByRole('combobox', { name: /^权限:/ });
      await waitUntil(() => permission.evaluate((element) => element === document.activeElement));
      await slashMenu.waitFor({ state: 'hidden' });
      await page.keyboard.press('Enter');
      await page.getByRole('option', { name: /^请求审批/ }).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await input().inputValue(), '/');
      assert.equal(await composer().locator('.conversation-command-chip').count(), 0);
      await input().fill('');
      // No configured model: a pure branch can still be selected, undone and submitted.
      await add.press('ArrowDown');
      await waitUntil(() => upload.evaluate((element) => element === document.activeElement));
      await page.keyboard.press('ArrowDown');
      const commandGroup = addMenu.getByRole('menuitem', { name: '命令', exact: true });
      await commandGroup.waitFor();
      await waitUntil(() => commandGroup.evaluate((element) => element === document.activeElement));
      await page.keyboard.press('ArrowRight');
      const commandSubmenu = page.getByRole('menu', { name: '命令', exact: true });
      const branchChoice = commandSubmenu.getByRole('menuitem', { name: '分支对话' });
      await branchChoice.waitFor();
      await waitUntil(() => branchChoice.evaluate((element) => element === document.activeElement));
      await page.keyboard.press('Enter');
      await addMenu.waitFor({ state: 'hidden' });
      await waitUntil(() => input().evaluate((element) => element === document.activeElement));
      assert.equal(await composer().locator('.conversation-command-chip').count(), 1);
      assert.deepEqual(
        await page.evaluate(() =>
          window.limea.listConversationCommands({ sourceSessionId: 'composer-source' }),
        ),
        [],
      );
      await input().focus();
      await page.keyboard.press('Control+z');
      await page.waitForFunction(
        () => !document.querySelector('.cy-composer .conversation-command-chip'),
      );
      await input().focus();
      await page.keyboard.press('Control+y');
      await composer().locator('.conversation-command-chip').waitFor();
      await root().getByRole('button', { name: '发送到分支', exact: true }).click();
      await waitUntil(() =>
        page.evaluate(async () =>
          (
            await window.limea.listConversationCommands({ sourceSessionId: 'composer-source' })
          ).some((record) => record.stage === 'completed'),
        ),
      );
      const branch = (
        await page.evaluate(() =>
          window.limea.listConversationCommands({ sourceSessionId: 'composer-source' }),
        )
      )[0]!;
      await root()
        .locator(`[data-session-id="${branch.targetSessionId}"][data-selected="true"]`)
        .waitFor();
      assert.equal(requests.length, 0);
      await selectSource();
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((value) => value.providerId === 'deepseek')!;
          await window.limea.saveModelPreferences({
            ...(await window.limea.getModelPreferences()),
            contextCompactionMode: 'index',
          });
          await window.limea.saveModelSettings({
            name: '命令输入测试',
            providerId: 'deepseek',
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [
              { offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } },
            ],
            apiKey: 'local-only',
            baseURL,
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await page.reload();
      await waitUntil(() =>
        page.evaluate(async () => (await window.limea.getStartupState()).phase === 'shell-ready'),
      );
      await selectSource();
      await input().fill('');
      await input().pressSequentially('/bra');
      await command('分支对话').waitFor();
      const before = await page.evaluate(() =>
        window.limea.listConversationCommands({ sourceSessionId: 'composer-source' }),
      );
      await input().dispatchEvent('compositionstart');
      await input().dispatchEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
      });
      assert.equal(await slashMenu.isVisible(), true);
      await input().dispatchEvent('compositionend');
      await page.keyboard.press('Enter');
      await composer().locator('.conversation-command-chip').waitFor();
      assert.equal(
        (
          await page.evaluate(() =>
            window.limea.listConversationCommands({ sourceSessionId: 'composer-source' }),
          )
        ).length,
        before.length,
      );
      await selectSource('composer-other');
      assert.equal(await composer().locator('.conversation-command-chip').count(), 0);
      await selectSource();
      await composer().locator('.conversation-command-chip').waitFor();
      const chip = composer().locator('.conversation-command-chip');
      const removeCommand = chip.getByRole('button', { name: '移除命令' });
      const icon = chip.locator('.conversation-command-chip-icon');
      const closeIcon = chip.locator('.conversation-command-chip-close');
      await page.mouse.move(0, 0);
      assert.equal(await icon.evaluate((element) => getComputedStyle(element).opacity), '1');
      assert.equal(await closeIcon.evaluate((element) => getComputedStyle(element).opacity), '0');
      const chipBeforeHover = await chip.boundingBox();
      const composerImageBounds = await composer().boundingBox();
      assert.ok(composerImageBounds);
      const captureChip = async (name: string) => {
        // 页面截图会临时改写样式并清除悬停；原生窗口捕获保留真实指针状态。
        const png = await app!.evaluate(async ({ BrowserWindow }, bounds) => {
          const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage({
            x: Math.floor(bounds.x),
            y: Math.floor(bounds.y),
            width: Math.ceil(bounds.width),
            height: Math.ceil(bounds.height),
          });
          return image.toPNG().toString('base64');
        }, composerImageBounds);
        await writeFile(
          resolve(`artifacts/conversation-command-composer/chip-${name}.png`),
          Buffer.from(png, 'base64'),
        );
      };
      await mkdir(resolve('artifacts/conversation-command-composer'), { recursive: true });
      await captureChip('idle');
      await chip.hover();
      assert.equal(await icon.evaluate((element) => getComputedStyle(element).opacity), '0');
      assert.equal(await closeIcon.evaluate((element) => getComputedStyle(element).opacity), '1');
      assert.deepEqual(await chip.boundingBox(), chipBeforeHover, '悬停替换图标不改变标签尺寸');
      await captureChip('hover');
      assert.equal(await closeIcon.evaluate((element) => getComputedStyle(element).opacity), '1');
      await page.mouse.move(0, 0);
      await removeCommand.focus();
      await removeCommand.press('ArrowLeft');
      assert.equal(await closeIcon.evaluate((element) => getComputedStyle(element).opacity), '1');
      await captureChip('focus');
      await removeCommand.press('Enter');
      await chip.waitFor({ state: 'detached' });
      assert.equal(
        (
          await page.evaluate(() =>
            window.limea.listConversationCommands({ sourceSessionId: 'composer-source' }),
          )
        ).length,
        before.length,
        '关闭按钮上的回车只移除命令，不发送',
      );
      await input().focus();
      await page.keyboard.press('Control+z');
      await chip.waitFor();
      await composer().getByRole('button', { name: '移除命令' }).click();
      await input().fill('');
      await app.evaluate(({ clipboard }) => clipboard.writeText('/branch'));
      await input().focus();
      await page.keyboard.press('Control+v');
      assert.equal(await composer().locator('.conversation-command-chip').count(), 0);
      assert.equal(await page.locator('.conversation-command-menu').count(), 0);
      await input().fill('');
      // A pure side-chat opens a frozen reply and preserves the existing side draft.
      await choose('侧边对话');
      await root().getByRole('button', { name: '发送到侧聊', exact: true }).click();
      await root().locator('.side-chat textarea').waitFor();
      await root().locator('.side-chat textarea').fill('尚未发送的侧聊草稿');
      await choose('侧边对话');
      await root().getByRole('button', { name: '发送到侧聊', exact: true }).click();
      assert.equal(await root().locator('.side-chat textarea').inputValue(), '尚未发送的侧聊草稿');
      assert.ok(await root().locator('.side-chat-focus').isVisible());
      await input().fill('_HOLD_MAIN_');
      await composer().getByRole('button', { name: '发送', exact: true }).click();
      await waitUntil(() =>
        page.evaluate(
          async (id) =>
            (await window.limea.listMessages({ sessionId: id })).items.some(
              (message) => message.status === 'partial',
            ),
          'composer-source',
        ),
      );
      const runId = await page.evaluate(
        async () =>
          (await window.limea.listMessages({ sessionId: 'composer-source' })).items.find(
            (message) => message.status === 'partial',
          )!.runId,
      );
      await waitUntil(async () => requests.some((request) => request.includes('_HOLD_MAIN_')));
      const requestsBeforeDraft = requests.length;
      assert.ok(await root().getByRole('button', { name: '停止', exact: true }).isVisible());
      await input().fill('运行中暂存的正文');
      assert.equal(await input().inputValue(), '运行中暂存的正文');
      assert.equal(requests.length, requestsBeforeDraft);
      assert.equal(
        await page.evaluate(async () =>
          (await window.limea.listMessages({ sessionId: 'composer-source' })).items.some(
            (message) => message.content === '运行中暂存的正文',
          ),
        ),
        false,
      );
      assert.equal(await composer().locator('.cy-composer__actions button').count(), 1);
      assert.ok(await root().getByRole('button', { name: '加入队列', exact: true }).isVisible());
      assert.equal(await root().getByRole('button', { name: '停止', exact: true }).count(), 0);
      await input().fill('');
      assert.ok(await root().getByRole('button', { name: '停止', exact: true }).isVisible());
      await openCommands();
      assert.equal(await command('压缩上下文').getAttribute('aria-disabled'), 'true');
      await command('侧边对话').click();
      await input().focus();
      await page.keyboard.press('End');
      await page.keyboard.insertText('主聊运行中的侧聊问题');
      assert.equal(await composer().locator('.cy-composer__actions button').count(), 1);
      assert.equal(await root().getByRole('button', { name: '停止', exact: true }).count(), 0);
      assert.equal(
        await root().getByRole('button', { name: '停止当前主聊', exact: true }).count(),
        0,
      );
      await add.click();
      await addMenu.getByRole('menuitem', { name: '停止当前主聊', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await root().getByRole('button', { name: '发送到侧聊', exact: true }).click();
      await waitUntil(() =>
        page.evaluate(async () =>
          (
            await window.limea.listConversationCommands({ sourceSessionId: 'composer-source' })
          ).some((record) => record.content === '主聊运行中的侧聊问题' && record.bodyDispatched),
        ),
      );
      assert.ok(await root().getByRole('button', { name: '停止', exact: true }).isVisible());
      assert.equal(await root().locator('.side-chat textarea').inputValue(), '尚未发送的侧聊草稿');
      await page.waitForFunction(() => !document.querySelector('.side-chat-focus'));
      await root().locator('.side-chat').getByText('侧聊回答', { exact: true }).waitFor();
      await openCommands();
      await page.locator('.conversation-command-menu').waitFor();
      await mkdir(resolve('artifacts/conversation-command-composer'), { recursive: true });
      await command('分支对话').hover();
      const menuBounds = await page.locator('.conversation-command-menu').boundingBox();
      const composerBounds = await composer().boundingBox();
      assert.ok(
        menuBounds &&
          composerBounds &&
          Math.abs(menuBounds.width - composerBounds.width) <= 2 &&
          menuBounds.y + menuBounds.height <= composerBounds.y,
      );
      await page.screenshot({
        path: resolve('artifacts/conversation-command-composer/commands.png'),
      });
      for (const width of [1440, 820]) {
        await app.evaluate(({ BrowserWindow }, size) => {
          const window = BrowserWindow.getAllWindows()[0]!;
          if (window.isMaximized()) window.unmaximize();
          window.setMinimumSize(600, 600);
          window.setContentSize(size, 900);
        }, width);
        await waitUntil(() => page.evaluate((size) => innerWidth === size, width));
        const menu = page.locator('.conversation-command-menu');
        await command('分支对话').hover();
        const bounds = await menu.boundingBox();
        const sender = await composer().boundingBox();
        assert.ok(
          bounds &&
            sender &&
            Math.abs(bounds.width - sender.width) <= 2 &&
            bounds.y + bounds.height <= sender.y,
        );
        assert.equal(
          await menu.evaluate((element) => element.scrollWidth <= element.clientWidth),
          true,
        );
        await page.screenshot({
          path: resolve(`artifacts/conversation-command-composer/menu-${width}.png`),
        });
        if (width === 820) {
          const previousTheme = await page.evaluate(() => document.documentElement.dataset.theme);
          for (const theme of ['dark', 'light']) {
            const material = await page.evaluate((theme) => {
              const root = document.documentElement;
              root.dataset.theme = theme;
              root.dataset.backgroundActive = 'wallpaper';
              root.dataset.backgroundGlass = 'true';
              const menu = document.querySelector<HTMLElement>('.conversation-command-menu')!;
              const style = getComputedStyle(menu);
              const canvas = document.createElement('canvas');
              const context = canvas.getContext('2d')!;
              context.fillStyle = style.backgroundColor;
              context.fillRect(0, 0, 1, 1);
              return {
                alpha: context.getImageData(0, 0, 1, 1).data[3]!,
                blur: style.backdropFilter,
              };
            }, theme);
            assert.ok(material.alpha > 0 && material.alpha < 255, '壁纸模式使用半透明菜单');
            assert.match(material.blur, /blur\(/);
            await page.screenshot({
              path: resolve(`artifacts/conversation-command-composer/menu-wallpaper-${theme}.png`),
            });
            await page.evaluate(() => {
              document.documentElement.dataset.backgroundGlass = 'false';
            });
            assert.equal(
              await menu.evaluate((element) => getComputedStyle(element).backdropFilter),
              'none',
            );
          }
          await page.evaluate((theme) => {
            const root = document.documentElement;
            if (theme) root.dataset.theme = theme;
            else delete root.dataset.theme;
            delete root.dataset.backgroundActive;
            delete root.dataset.backgroundGlass;
          }, previousTheme);
        }
        await command('分支对话').click();
        await composer().locator('.conversation-command-chip').waitFor();
        assert.equal(
          await input().evaluate((element) => element.scrollWidth <= element.clientWidth),
          true,
        );
        await page.screenshot({
          path: resolve(`artifacts/conversation-command-composer/chip-${width}.png`),
        });
        await openCommands();
        await menu.waitFor();
      }
      await waitUntil(() =>
        command('分支对话').evaluate((element) => element.getAttribute('aria-selected') === 'true'),
      );
      await page.keyboard.press('ArrowDown');
      await waitUntil(() =>
        command('侧边对话').evaluate((element) => element.getAttribute('aria-selected') === 'true'),
      );
      await page.keyboard.press('ArrowDown');
      await waitUntil(() =>
        page
          .locator('.conversation-command-option')
          .nth(3)
          .evaluate((element) => element.getAttribute('aria-selected') === 'true'),
      );
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await waitUntil(() =>
        command('分支对话').evaluate((element) => element.getAttribute('aria-selected') === 'true'),
      );
      await page.keyboard.press('Enter');
      await page.locator('.conversation-command-menu').waitFor({ state: 'detached' });
      assert.equal(await composer().locator('.conversation-command-chip').innerText(), '分支对话');
      // 插件缺失时分支草稿无法发送，仍能原地停止主聊且保留命令和正文。
      await input().focus();
      await page.keyboard.press('End');
      await page.keyboard.insertText('保留这段草稿 [@缺失插件](plugin://missing-test-plugin)');
      await root()
        .getByText(/当前无法使用「缺失插件」/)
        .waitFor();
      const stopMain = composer().getByRole('button', { name: '停止当前主聊', exact: true });
      assert.equal(await composer().locator('.cy-composer__actions button').count(), 1);
      assert.ok(await stopMain.isEnabled());
      await stopMain.click();
      await waitUntil(() =>
        page.evaluate(
          async (id) =>
            !(await window.limea.listMessages({ sessionId: 'composer-source' })).items.some(
              (message) => message.runId === id && message.status === 'partial',
            ),
          runId,
        ),
      );
      await composer().getByText('分支对话', { exact: true }).waitFor();
      assert.match(await input().innerText(), /保留这段草稿/);
      assert.ok(
        await composer().getByRole('button', { name: '发送到分支', exact: true }).isDisabled(),
      );

      const readCommand = (requestKey: string) =>
        page.evaluate(
          (key) => window.limea.getConversationCommand({ requestKey: key }),
          requestKey,
        );
      const retry = root()
        .locator('.conversation-command-notice')
        .getByRole('button', { name: '重试', exact: true });
      await selectSource('composer-branch-retry');
      await root().getByText('分支已创建，消息未发送', { exact: false }).waitFor();
      const lostReply = await app.evaluateHandle(
        ({ ipcMain }, channels) => {
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, (event: IpcMainInvokeEvent, input: unknown) => unknown>;
            }
          )._invokeHandlers;
          const get = handlers.get(channels.get)!;
          const retry = handlers.get(channels.retry)!;
          const submit = handlers.get(channels.submit)!;
          let replyLost = false;
          ipcMain.removeHandler(channels.submit);
          ipcMain.handle(channels.submit, () => ({ ok: false, code: 'model-not-configured' }));
          ipcMain.removeHandler(channels.retry);
          ipcMain.handle(channels.retry, async (event, input: unknown) => {
            await retry(event, input);
            replyLost = true;
            throw new Error('fixture-retry-reply-lost');
          });
          ipcMain.removeHandler(channels.get);
          ipcMain.handle(channels.get, (event, input: unknown) => {
            if (replyLost) throw new Error('fixture-receipt-unavailable');
            return get(event, input);
          });
          return {
            restore() {
              ipcMain.removeHandler(channels.retry);
              ipcMain.handle(channels.retry, retry);
              ipcMain.removeHandler(channels.get);
              ipcMain.handle(channels.get, get);
              ipcMain.removeHandler(channels.submit);
              ipcMain.handle(channels.submit, submit);
            },
          };
        },
        {
          get: DESKTOP_IPC.chatGetConversationCommand,
          retry: DESKTOP_IPC.chatRetryConversationCommand,
          submit: DESKTOP_IPC.chatSubmitConversationCommand,
        },
      );
      try {
        await choose('分支对话');
        await input().focus();
        await page.keyboard.press('End');
        await page.keyboard.insertText('模型设置失败时的新正文');
        await root().getByRole('button', { name: '发送到分支', exact: true }).click();
        await root()
          .locator('.conversation-command-notice')
          .getByText(/命令未完成|请先配置模型后再发送正文/)
          .waitFor();
        assert.equal(await retry.count(), 0);
        await selectSource('composer-other');
        await selectSource('composer-branch-retry');
        await composer().getByRole('button', { name: '移除命令' }).click();
        await input().fill('稍后发送的新草稿');
        await retry.click();
        await root().getByText('状态待核对，请核对后再发送', { exact: false }).waitFor();
        assert.equal(await retry.count(), 0);
      } finally {
        await lostReply.evaluate((fault) => fault.restore());
        await lostReply.dispose();
      }
      const checkStatus = root()
        .locator('.conversation-command-notice')
        .getByRole('button', { name: '核对状态', exact: true });
      await checkStatus.click();
      await checkStatus.waitFor({ state: 'detached' });
      await waitUntil(
        async () => (await readCommand(branchInput.requestKey))?.bodyDispatched === true,
      );
      const retriedBranch = await readCommand(branchInput.requestKey);
      assert.equal(retriedBranch?.targetSessionId, preparedBranch.targetSessionId);
      assert.equal(retriedBranch?.attempt, 2);
      await retry.waitFor({ state: 'detached' });
      assert.equal(await input().inputValue(), '稍后发送的新草稿');
      assert.equal(
        await root()
          .locator('[data-session-id="composer-branch-retry"][data-selected="true"]')
          .count(),
        1,
      );
      await waitUntil(async () => requests.some((body) => body.includes('保存的分支正文')));

      await selectSource('composer-compact-retry');
      failArchive = true;
      await choose('压缩上下文');
      await input().focus();
      await page.keyboard.press('End');
      await page.keyboard.insertText('保存的压缩正文');
      await root().getByRole('button', { name: '执行压缩并发送', exact: true }).click();
      await retry.waitFor();
      const failedCompact = await page.evaluate(
        async () =>
          (
            await window.limea.listConversationCommands({
              sourceSessionId: 'composer-compact-retry',
            })
          )[0],
      );
      assert.equal(failedCompact?.stage, 'failed');
      assert.equal(failedCompact.bodyDispatched, false);
      assert.equal(await input().inputValue(), '');
      assert.equal(requests.filter((body) => body.includes('保存的压缩正文')).length, 0);
      failArchive = false;
      await retry.click();
      await waitUntil(
        async () => (await readCommand(failedCompact.requestKey))?.bodyDispatched === true,
      );
      const retriedCompact = await readCommand(failedCompact.requestKey);
      assert.equal(retriedCompact?.attempt, 2);
      await waitUntil(async () => requests.some((body) => body.includes('保存的压缩正文')));
      assert.equal(requests.filter((body) => body.includes('保存的压缩正文')).length, 1);
      await retry.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
    } finally {
      for (const response of held) response.end();
      await app?.close();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      const child = relative(resolve(tmpdir()), resolve(directory));
      assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
      await rm(directory, { recursive: true, force: true });
    }
  },
);
