import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test('下一句建议可用 Tab 填入和撤销，编辑与重载不会恢复旧建议', { timeout: 80_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-next-message-suggestion-'));
  const idea = '找个子代理审查一下吧';
  const firstInput = '现在先检查验收条件';
  const cancelInput = '验证打字后删空也取消建议';
  const menuInput = '主回复完成前打开菜单';
  const hiddenInput = '原生窗口隐藏时完成回复';
  const mainReply = '本轮检查已完成，可以开始审查。';
  const held = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const mainHolds = new Map(
    [menuInput, hiddenInput].map((input) => [
      input,
      {
        started: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
        claimed: false,
      },
    ]),
  );
  const requests: Record<string, unknown>[] = [];
  let mainRequests = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const suggestion = request.url?.startsWith('/suggestion/') ?? false;
    if (suggestion) {
      const data = JSON.parse(body) as Record<string, unknown>;
      requests.push(data);
      if (JSON.stringify(data.messages).includes(cancelInput) && requests.length === 2) {
        response.once('close', () => closed.resolve());
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        held.resolve();
        return;
      }
    } else {
      mainRequests++;
      const hold = [...mainHolds].find(
        ([input, entry]) => !entry.claimed && body.includes(input),
      )?.[1];
      if (hold) {
        hold.claimed = true;
        hold.started.resolve();
        await hold.release.promise;
      }
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      protocolStream('chat-completions', {
        chunks: [suggestion ? idea : mainReply],
      }),
    );
  });
  let app: ElectronApplication | undefined;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(async () => {
      const state = await window.limea?.getStartupState();
      if (state?.phase === 'failed' || state?.phase === 'quitting')
        throw new Error(`测试宿主启动失败：${JSON.stringify(state)}`);
      return state?.phase === 'shell-ready';
    });
    await page.evaluate(
      async (port) => {
        const api = window.limea;
        const provider = (await api.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((channel) => channel.providerId === 'deepseek')!;
        const offeringId = provider.defaultOfferingId;
        const profile = {
          providerId: provider.providerId,
          protocol: 'chat-completions' as const,
          apiKey: 'local-only',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 1024 } }],
        };
        await api.saveModelSettings({
          ...profile,
          name: '主模型',
          baseURL: `http://127.0.0.1:${port}/main/v1`,
          makeActive: true,
        });
        const result = await api.saveModelSettings({
          ...profile,
          name: '辅助模型',
          baseURL: `http://127.0.0.1:${port}/suggestion/v1`,
          makeActive: false,
        });
        await api.saveModelAssistanceSettings({
          enabled: true,
          autoTitle: false,
          nextMessageSuggestions: true,
          selection: {
            profileId: result.profiles.find((entry) => entry.name === '辅助模型')!.profileId,
            offeringId,
          },
        });
      },
      (server.address() as AddressInfo).port,
    );
    await page.reload();
    await page.bringToFront();

    const workspace = page.locator('.workspace-root:visible');
    const composer = workspace.locator('.cy-composer:visible');
    const textarea = composer.locator('textarea');
    const stop = page.locator('.workspace-root .chat-composer-stop-glyph');
    const preview = workspace.locator('.cy-composer textarea').and(page.getByPlaceholder(idea));
    const submit = async (text: string) => {
      await textarea.fill(text);
      await composer.getByRole('button', { name: '发送', exact: true }).click();
    };
    const rendezvous = async (promise: Promise<void>, stage: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error(`${stage}：主请求 ${mainRequests}，建议请求 ${requests.length}`)),
              12_000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    // Mock main model finishes as soon as it receives the first request.
    await submit(firstInput);
    await preview.waitFor({ state: 'visible' });
    assert.equal(await textarea.inputValue(), '');
    const messages = requests[0]!.messages as { role: string; content: string }[];
    assert.deepEqual(
      messages.map((message) => message.role),
      ['system', 'user'],
    );
    assert.match(messages[0]!.content, /Predict the next message/);
    assert.doesNotMatch(messages[0]!.content, /现在先检查验收条件|本轮检查已完成/);
    assert.deepEqual(JSON.parse(messages[1]!.content).latestExchange, {
      user: firstInput,
      assistant: mainReply,
    });
    assert.equal(Object.hasOwn(requests[0]!, 'tools'), false);

    await textarea.focus();
    await textarea.press('Tab');
    assert.equal(await textarea.inputValue(), idea);
    assert.equal(mainRequests, 1);
    await textarea.press('ControlOrMeta+z');
    assert.equal(await textarea.inputValue(), '');
    await preview.waitFor({ state: 'hidden' });
    assert.equal(requests.length, 1);

    await submit(cancelInput);
    await rendezvous(held.promise, '等待第二轮建议请求');
    await textarea.fill('我先自己写');
    await textarea.fill('');
    await rendezvous(closed.promise, '编辑后等待取消正在进行的请求');
    assert.equal(await preview.isVisible(), false);

    await submit('检查反向焦点导航');
    await preview.waitFor({ state: 'visible' });
    await textarea.focus();
    await textarea.press('Shift+Tab');
    assert.equal(await textarea.inputValue(), '');
    await preview.waitFor({ state: 'hidden' });

    await submit('检查中文输入法组字');
    await preview.waitFor({ state: 'visible' });
    await textarea.focus();
    await textarea.evaluate((editor) => {
      editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', isComposing: true, bubbles: true }),
      );
      editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    assert.equal(await textarea.inputValue(), '');
    await preview.waitFor({ state: 'hidden' });

    await submit('检查 Esc 收起建议');
    await preview.waitFor({ state: 'visible' });
    await textarea.focus();
    await textarea.press('Escape');
    assert.equal(await textarea.inputValue(), '');
    await preview.waitFor({ state: 'hidden' });

    await submit(menuInput);
    const menuHold = mainHolds.get(menuInput)!;
    await rendezvous(menuHold.started.promise, '等待菜单用例的主请求');
    await stop.waitFor({ state: 'attached' });
    await composer.getByRole('button', { name: '添加到输入框', exact: true }).click();
    const addMenu = page.getByRole('menu', { name: '添加到输入框', exact: true });
    await addMenu.waitFor({ state: 'visible' });
    menuHold.release.resolve();
    await stop.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await addMenu.waitFor({ state: 'hidden' });
    assert.equal(await preview.isVisible(), false);

    await submit(hiddenInput);
    const hiddenHold = mainHolds.get(hiddenInput)!;
    await rendezvous(hiddenHold.started.promise, '等待隐藏窗口用例的主请求');
    await stop.waitFor({ state: 'attached' });
    const hiddenSignal = await page.evaluateHandle(() => {
      const signal = Promise.withResolvers<void>();
      const unsubscribe = window.limea.onWindowStateChanged((state) => {
        if (state.isVisible !== false) return;
        unsubscribe();
        signal.resolve();
      });
      return { hidden: signal.promise };
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide());
    await rendezvous(
      hiddenSignal.evaluate(({ hidden }) => hidden),
      '等待宿主窗口隐藏通知',
    );
    await hiddenSignal.dispose();
    hiddenHold.release.resolve();
    await stop.waitFor({ state: 'detached' });
    await app.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows()[0]!;
      mainWindow.show();
      mainWindow.focus();
    });
    assert.equal(await preview.isVisible(), false);

    await page.reload();
    await workspace.locator('.sidebar-session').getByText(firstInput, { exact: true }).click();
    await workspace.getByText('检查中文输入法组字', { exact: true }).waitFor();
    await textarea.focus();
    await textarea.press('Tab');
    assert.equal(await textarea.inputValue(), '');
    assert.equal(requests.length, 5);
    assert.equal(mainRequests, 7);
  } finally {
    for (const hold of mainHolds.values()) hold.release.resolve();
    server.closeAllConnections();
    server.close();
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
