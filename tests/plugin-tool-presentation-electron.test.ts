import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { pluginToolName } from '../src/plugins/backend/tool-registry.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { useDetailedProcess } from './fixtures/process-density.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '插件工具品牌贯穿运行、失败与历史回放，坏图标回退且停用不加载插件界面',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-plugin-tool-ui-'));
    await useDetailedProcess(join(root, 'profile'));
    const fixtureIcon =
      process.env['LIMEA_TEST_PLUGIN_ICON'] ?? resolve('tests/fixtures/test-image.png');
    const icon = await readFile(fixtureIcon);
    for (const broken of [false, true]) {
      const id = broken ? 'fixture.broken-brand' : 'fixture.notion-brand';
      const source = join(root, id);
      await mkdir(source);
      await writeFile(
        join(source, 'limea.plugin.json'),
        JSON.stringify({
          id,
          name: broken ? 'Broken plugin' : 'Notion 只读',
          version: '1.0.0',
          apiVersion: 6,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
          toolPresentation: { name: broken ? 'Broken' : 'Notion', icon: 'brand.png' },
          tools: (broken ? ['read'] : ['search', 'info']).map((tool) => ({
            id: tool,
            name: tool === 'search' ? '搜索页面' : '读取页面信息',
            description: 'Fixture read tool',
            modes: ['work'],
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          })),
        }),
      );
      await writeFile(join(source, 'brand.png'), broken ? Buffer.from('invalid image') : icon);
      await writeFile(
        join(source, 'backend.mjs'),
        broken
          ? 'export function apply(ctx) { ctx.tools.register("read", async () => ({ok:true})); }'
          : `export function apply(ctx) {
        let release; const gate = new Promise(resolve => {release=resolve;});
        ctx.commands.register('release', () => {release();return null;});
        ctx.tools.registerForUserRun('search', async () => {await gate;return {pages:['项目笔记']};});
        ctx.tools.register('info', async () => {throw Error('fixture-read-failed');});
      }`,
      );
    }
    const names = [
      pluginToolName('fixture.notion-brand', 'search'),
      pluginToolName('fixture.notion-brand', 'info'),
      pluginToolName('fixture.broken-brand', 'read'),
    ];
    const pageOnly = join(root, 'fixture.page-only');
    await mkdir(pageOnly);
    await writeFile(
      join(pageOnly, 'limea.plugin.json'),
      JSON.stringify({
        id: 'fixture.page-only',
        name: '仅页面插件',
        version: '1.0.0',
        apiVersion: 11,
        hostVersion: '>=0.1.0',
        entry: 'backend.mjs',
        page: { entry: 'page.mjs', description: '仅提供页面' },
      }),
    );
    await writeFile(join(pageOnly, 'backend.mjs'), 'export function apply() {}');
    await writeFile(join(pageOnly, 'page.mjs'), 'export function mount() {}');
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(raw);
      const count = body.messages.filter((item: { role: string }) => item.role === 'tool').length;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        count < names.length
          ? readProtocolStream(
              'chat-completions',
              {},
              { name: names[count]!, callId: `call-${count}` },
            )
          : protocolStream('chat-completions', { chunks: ['工具展示验证完成'] }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(root, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await page.waitForFunction(async () => {
        try {
          await window.limea.getPluginSettings();
          return true;
        } catch {
          return false;
        }
      });
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1250, height: 900 }),
      );
      for (const id of ['fixture.notion-brand', 'fixture.broken-brand', 'fixture.page-only']) {
        await app.evaluate(
          ({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
          },
          join(root, id),
        );
        await page.evaluate(async (id) => {
          await window.limea.importPlugin();
          await window.limea.setPluginEnabled({ pluginId: id, enabled: true });
        }, id);
      }
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            providerId: channel.providerId,
            protocol: 'chat-completions',
            name: 'Plugin UI fixture',
            baseURL,
            apiKey: 'local-fixture-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 256 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      const composer = page.locator('.cy-composer:visible');
      const input = composer.locator('textarea, [contenteditable="true"]').first();
      const menu = page.locator('.conversation-command-menu');
      const notion = menu.getByRole('option', { name: /Notion 只读/ });
      const installed = await page.evaluate(() => window.limea.getPluginSettings());
      assert.equal(installed.plugins.find((p) => p.id === 'fixture.page-only')?.status, 'active');
      await page.locator('.cy-mode-switch:visible').getByText('Chat', { exact: true }).click();
      await input.pressSequentially('/Notion');
      await menu.getByText('没有匹配项', { exact: true }).waitFor();
      assert.equal(await notion.count(), 0);
      await input.press('Escape');
      await page.locator('.cy-mode-switch:visible').getByText('Work', { exact: true }).click();
      await input.pressSequentially('/');
      await notion.waitFor();
      assert.equal(await notion.count(), 1);
      assert.equal(await menu.getByText('仅页面插件').count(), 0);
      await menu.getByText('插件', { exact: true }).waitFor();
      await menu
        .getByRole('option', { name: /Broken plugin/ })
        .locator('svg.lucide-puzzle')
        .waitFor();
      await mkdir(resolve('artifacts'), { recursive: true });
      await menu.getByText('Broken plugin', { exact: true }).scrollIntoViewIfNeeded();
      await menu.screenshot({ path: resolve('artifacts/plugin-mention-menu.png') });
      await page.keyboard.press('Escape');
      await input.fill('');
      await composer.getByRole('button', { name: '添加到输入框' }).click();
      const addMenu = page.getByRole('menu', { name: '添加到输入框' });
      await addMenu.getByRole('menuitem', { name: '插件', exact: true }).press('ArrowRight');
      const pluginMenu = page.getByRole('menu', { name: '插件', exact: true });
      const plugin = pluginMenu.getByRole('menuitem', { name: 'Notion 只读', exact: true });
      await plugin.waitFor();
      assert.equal(await pluginMenu.getByText('仅页面插件').count(), 0);
      const rootBounds = await addMenu.boundingBox();
      const subBounds = await pluginMenu.boundingBox();
      assert.ok(rootBounds && subBounds);
      const x = Math.floor(Math.min(rootBounds.x, subBounds.x));
      const y = Math.floor(Math.min(rootBounds.y, subBounds.y));
      await mkdir(resolve('artifacts/composer-add-menu'), { recursive: true });
      await page.screenshot({
        path: resolve('artifacts/composer-add-menu/plugins.png'),
        clip: {
          x,
          y,
          width:
            Math.ceil(Math.max(rootBounds.x + rootBounds.width, subBounds.x + subBounds.width)) - x,
          height:
            Math.ceil(Math.max(rootBounds.y + rootBounds.height, subBounds.y + subBounds.height)) -
            y,
        },
      });
      await plugin.click();
      const chip = composer.locator('.plugin-mention-chip');
      assert.equal(await chip.innerText(), 'Notion 只读');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLImageElement>('.cy-composer .plugin-mention-chip img')
            ?.naturalWidth ?? 0) > 0,
      );
      await chip.hover();
      assert.equal(
        await chip
          .locator('.conversation-command-chip-icon')
          .evaluate((icon) => getComputedStyle(icon).opacity),
        '0',
      );
      await chip.getByRole('button').click();
      await chip.waitFor({ state: 'detached' });
      await input.press('Control+z');
      await chip.waitFor();
      await input.press('End');
      await input.pressSequentially('/Notion');
      await notion.click();
      // 替换斜杠菜单文本时编辑器会重建引用节点，等待新节点挂载后再检查去重。
      await chip.waitFor();
      assert.equal(await chip.count(), 1);
      await input.press('End');
      await input.pressSequentially('/Broken');
      await menu.getByRole('option', { name: /Broken plugin/ }).click();
      await chip.nth(1).waitFor();
      assert.deepEqual(await chip.allInnerTexts(), ['Notion 只读', 'Broken plugin']);
      await chip.nth(1).getByRole('button').click();
      await input.press('End');
      await page.keyboard.insertText('查找项目笔记');
      assert.equal(requests.length, 0);
      const enableNotion = (enabled: boolean) =>
        page.evaluate(
          (enabled) => window.limea.setPluginEnabled({ pluginId: 'fixture.notion-brand', enabled }),
          enabled,
        );
      // Simulate another window changing state without a renderer notification.
      await enableNotion(false);
      await input.press('Enter');
      await page.getByText(/当前无法使用「Notion 只读」/).waitFor();
      assert.equal(await chip.count(), 1);
      assert.equal(requests.length, 0);
      await enableNotion(true);
      await page.getByRole('button', { name: '重新检查' }).click();
      await page.getByText(/当前无法使用「Notion 只读」/).waitFor({ state: 'detached' });
      await mkdir(resolve('artifacts'), { recursive: true });
      await composer.screenshot({ path: resolve('artifacts/plugin-mention-composer.png') });
      await input.press('Enter');
      const running = page.locator('.chat-tool[data-status="running"]');
      await running.waitFor();
      const first = JSON.parse(requests[0]!);
      assert.ok(
        first.messages.some(
          (m: { role: string; content: unknown }) =>
            m.role === 'user' &&
            JSON.stringify(m.content).includes('[@Notion 只读](plugin://fixture.notion-brand)'),
        ),
      );
      const functions = first.tools.map(
        (tool: { function: { name: string; description: string } }) => tool.function,
      );
      for (const name of names.slice(0, 2))
        assert.match(
          functions.find((fn: { name: string }) => fn.name === name)?.description ?? '',
          /plugin:\/\/fixture\.notion-brand/,
        );
      assert.ok(functions.some((fn: { name: string }) => fn.name === names[2]));
      assert.ok(!first.tool_choice || first.tool_choice === 'auto');
      assert.equal(await running.locator('.chat-tool-kind').innerText(), 'Notion');
      assert.equal(await running.locator('.chat-tool-name').innerText(), '搜索页面');
      assert.equal(await running.locator('.chat-tool-icon img').count(), 1);
      await page.evaluate(() =>
        window.limea.pluginCommand({ pluginId: 'fixture.notion-brand', method: 'release' }),
      );
      await page
        .locator('.chat-assistant-content')
        .getByText('工具展示验证完成', { exact: true })
        .waitFor();
      const cards = page.locator('.chat-tool');
      const expandProcess = async () => {
        const trigger = page.locator('.chat-process-trigger');
        if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click();
      };
      await expandProcess();
      assert.equal(await cards.count(), 3);
      assert.equal(await cards.nth(1).getAttribute('data-status'), 'failed');
      assert.equal(await cards.nth(1).locator('.chat-tool-kind').innerText(), 'Notion');
      assert.equal(await cards.nth(1).locator('.chat-tool-name').innerText(), '读取页面信息');
      await cards.nth(2).locator('.chat-tool-icon svg').waitFor();
      assert.equal(await cards.nth(2).locator('.chat-tool-kind').innerText(), 'Broken');
      await cards.first().locator('.chat-tool-trigger').click();
      assert.match(await cards.first().locator('.chat-tool-details').innerText(), /项目笔记/);
      await cards.first().locator('.chat-tool-trigger').click();
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/notion-tool-branding.png') });
      await cards.first().screenshot({ path: resolve('artifacts/notion-tool-row.png') });
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '个人资料', exact: true }).click();
      const ranking = page.getByRole('region', { name: '热门插件', exact: true });
      await ranking.waitFor();
      const icons = ranking.getByRole('img');
      assert.deepEqual(
        await icons.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label'))),
        ['Notion 只读', 'Broken plugin'],
      );
      const rankingText = await ranking.innerText();
      assert.match(rankingText, /^热门插件\n/);
      assert.match(rankingText, /Notion 只读\s+\d+ 次/);
      assert.match(rankingText, /Broken plugin\s+\d+ 次/);
      assert.equal(await icons.first().getAttribute('title'), 'Notion 只读');
      const firstIcon = await icons.first().boundingBox();
      const secondIcon = await icons.nth(1).boundingBox();
      assert.ok(firstIcon && secondIcon);
      assert.equal(firstIcon.y, secondIcon.y);
      assert.ok(firstIcon.x + firstIcon.width < secondIcon.x);
      await ranking.locator('li').first().locator('img').scrollIntoViewIfNeeded();
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLImageElement>('.profile-plugin-icon img')?.naturalWidth ??
            0) > 0,
      );
      await ranking.locator('li').nth(1).locator('svg').waitFor();
      await ranking.screenshot({ path: resolve('artifacts/profile-plugin-ranking.png') });
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
      // Reload reads persisted tool calls; disabled plugins retain passive images and metadata.
      await page.evaluate(() =>
        window.limea.setPluginEnabled({ pluginId: 'fixture.notion-brand', enabled: false }),
      );
      await page.reload();
      await page.locator('.sidebar-session').first().click();
      await page.locator('.chat-message-user .plugin-mention-chip').first().waitFor();
      await expandProcess();
      await cards.first().waitFor();
      assert.equal(await cards.first().locator('.chat-tool-kind').innerText(), 'Notion');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLImageElement>('.chat-tool-icon img')?.naturalWidth ?? 0) > 0,
      );
      const record = (await page.evaluate(() => window.limea.getPluginSettings())).plugins.find(
        (p) => p.id === 'fixture.notion-brand',
      )!;
      assert.equal(record.status, 'disabled');
      await page.evaluate(() => window.limea.removePlugin('fixture.notion-brand'));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(
        () => document.querySelector('.chat-tool')?.getAttribute('data-renderer') === 'fallback',
      );
      assert.equal(await cards.first().locator('.chat-tool-name').innerText(), '搜索页面');
      assert.equal(await cards.first().locator('.chat-tool-icon img').count(), 0);
      // A delayed check belongs to the old draft. Editing and sending the new draft need not wait.
      await input.pressSequentially('/Broken');
      await menu.getByRole('option', { name: /Broken plugin/ }).click();
      const view = await page.evaluate(() => window.limea.getPluginSettings());
      const delayed = await app.evaluateHandle(
        ({ ipcMain }, { channel, view }) => {
          const started = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async () => {
            started.resolve();
            await release.promise;
            return view;
          });
          return { started: started.promise, finish: release.resolve };
        },
        { channel: DESKTOP_IPC.getPluginSettings, view },
      );
      try {
        await input.press('Enter');
        await delayed.evaluate((gate) => gate.started);
        await chip.getByRole('button').click();
        await input.fill('只发送修改后的问题');
        await input.press('Enter');
        await page
          .locator('.chat-message-user')
          .getByText('只发送修改后的问题', { exact: true })
          .waitFor();
      } finally {
        await delayed.evaluate((gate) => gate.finish());
        await delayed.dispose();
      }
      await page
        .locator('.chat-assistant-content')
        .getByText('工具展示验证完成', { exact: true })
        .nth(1)
        .waitFor();
      assert.equal(await page.locator('.chat-message-user .plugin-mention-chip').count(), 1);
      // 前面的回车已验证真实工具执行。这里截获最后一段 IPC，验证点击、错配和重放。
      await app.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, _input, direct) => ({ ok: true, value: direct === true }));
      }, DESKTOP_IPC.chatStartRun);
      await input.fill('验证发送按钮');
      const send = composer.locator('[data-main-submit="true"]');
      for (const scenario of ['click', 'script', 'late', 'session', 'mode', 'content']) {
        const pending = await page.evaluateHandle((scenario) => {
          const done = Promise.withResolvers<unknown[]>();
          const original = {
            sessionId: 'bound',
            conversationMode: 'work' as const,
            content: '引用插件',
          };
          const start = (changes = {}) =>
            window.limea.startRun({ ...original, requestKey: crypto.randomUUID(), ...changes });
          document.addEventListener(
            'click',
            (event) => {
              event.preventDefault();
              event.stopImmediatePropagation();
              void window.limea
                .checkPluginSubmission(original, () => {
                  const changes =
                    scenario === 'session'
                      ? { sessionId: 'other' }
                      : scenario === 'mode'
                        ? { conversationMode: 'chat' }
                        : scenario === 'content'
                          ? { content: '其他内容' }
                          : {};
                  if (scenario === 'late') {
                    queueMicrotask(() => done.resolve(Promise.all([start(), start()])));
                  } else {
                    done.resolve(Promise.all([start(changes), start()]));
                  }
                })
                .catch(done.reject);
            },
            { capture: true, once: true },
          );
          return { result: done.promise };
        }, scenario);
        if (scenario === 'script') await send.evaluate((node: HTMLElement) => node.click());
        else await send.click();
        assert.deepEqual(
          await pending.evaluate((entry) => entry.result),
          [scenario === 'click', false],
          scenario,
        );
        await pending.dispose();
      }
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((accept, reject) =>
        server.close((error) => (error ? reject(error) : accept())),
      );
      assert.ok(root.startsWith(join(tmpdir(), 'limea-plugin-tool-ui-')));
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
