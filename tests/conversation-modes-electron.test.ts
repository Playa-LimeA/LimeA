import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test('模式侧栏、草稿、后台流式回复、共享面板与重启回放', { timeout: 90000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-modes-ui-'));
  const requests: { tools?: { function: { name: string } }[]; messages: { content: unknown }[] }[] =
    [];
  const pending: ServerResponse[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    pending.push(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  const logs: string[] = [];
  const ready = async (page: Page) => {
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
    for (let attempt = 0; ; attempt++) {
      try {
        await page.evaluate(() => window.limea.listModelServices());
        break;
      } catch (error) {
        if (attempt >= 100) throw error;
        await page.waitForTimeout(100);
      }
    }
  };
  const launch = async () => {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
      env,
    });
    app.process().stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    await ready(page);
    return page;
  };
  try {
    let page = await launch();
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        await window.limea.saveModelSettings({
          name: '模式回归',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: channel.defaultOfferingId,
          models: [{ offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-modes-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    await ready(page);
    const visible = () => page.locator('.workspace-root:visible');
    const textarea = () => visible().locator('.cy-composer textarea');
    const switchTo = async (name: string) => {
      await visible().locator('.cy-mode-switch').getByText(name, { exact: true }).click();
      await page
        .locator(`.workspace-root[data-conversation-mode="${name.toLowerCase()}"]:visible`)
        .waitFor();
    };
    assert.equal(await visible().getByText('Craft', { exact: true }).count(), 0);
    assert.equal(await visible().getByRole('button', { name: '小游戏', exact: true }).count(), 0);
    assert.equal(await visible().getByRole('radio', { name: /Learn/ }).isDisabled(), true);
    assert.equal(await visible().getByRole('radio', { name: /Group/ }).isDisabled(), true);
    await textarea().fill('Work 的草稿');
    await switchTo('Chat');
    assert.equal(await textarea().inputValue(), '');
    assert.equal(await visible().getByText('定时任务', { exact: true }).count(), 0);
    assert.equal(await visible().locator('.sidebar-project-heading').count(), 0);
    await textarea().fill('Chat 的草稿');
    await switchTo('Work');
    assert.equal(await textarea().inputValue(), 'Work 的草稿');
    await textarea().fill('办公模式会话');
    await textarea().press('Enter');
    await page.waitForFunction(
      async () =>
        (await window.limea.listSessions({ conversationMode: 'work' })).items.length === 1,
    );
    await visible().locator('.sidebar-session').first().waitFor();
    await switchTo('Chat');
    assert.equal(await textarea().inputValue(), 'Chat 的草稿');
    assert.equal(await visible().locator('.sidebar-session').count(), 0);
    await textarea().fill('日常聊天会话');
    await textarea().press('Enter');
    await page.waitForFunction(
      async () =>
        (await window.limea.listSessions({ conversationMode: 'chat' })).items.length === 1,
    );
    // 后台 Work 与当前 Chat 并行，切换不能取消或串接回复。
    for (let attempt = 0; pending.length < 2 && attempt < 150; attempt++)
      await page.waitForTimeout(100);
    assert.equal(pending.length, 2);
    const workTools = requests[0]!.tools!.map((tool) => tool.function.name);
    const chatTools = requests[1]!.tools!.map((tool) => tool.function.name);
    assert.ok(workTools.includes('shell') && workTools.includes('Automation'));
    assert.ok(chatTools.includes('Write') && chatTools.includes('Read'));
    assert.ok(
      !chatTools.includes('shell') &&
        !chatTools.includes('Automation') &&
        !chatTools.includes('Skill'),
    );
    assert.match(JSON.stringify(requests[1]!.messages), /日常对话|natural, direct conversation/);
    assert.ok(!JSON.stringify(requests[1]!.messages).includes('Current command environment'));
    pending[0]!.end(protocolStream('chat-completions', { chunks: ['办公回复完成'] }));
    pending[1]!.end(protocolStream('chat-completions', { chunks: ['聊天回复完成'] }));
    await visible()
      .locator('.chat-assistant-content')
      .getByText('聊天回复完成', { exact: true })
      .waitFor();
    assert.equal(
      await visible().locator('.chat-assistant-content').getByText('办公回复完成').count(),
      0,
    );
    await visible().locator('.sidebar-search input').fill('办公模式');
    assert.equal(await visible().locator('.sidebar-session').count(), 0);
    await visible().locator('.sidebar-search input').fill('');
    // Chat 右侧复用文件与审查面板，默认折叠。
    assert.equal(
      await visible().locator('.workspace-content-layout').getAttribute('data-details-collapsed'),
      'true',
    );
    await visible().locator('.cy-sidebar-toggle[data-side=right]').click();
    await visible().getByRole('button', { name: '文件', exact: true }).waitFor();
    assert.equal(await visible().getByRole('button', { name: '终端', exact: true }).count(), 0);
    await visible().getByRole('button', { name: '小游戏', exact: true }).click();
    await visible().getByRole('heading', { name: '还没有可用的插件', exact: true }).waitFor();
    await visible().getByText('在设置中导入并启用插件，即可在这里打开。').waitFor();
    assert.equal(await visible().getByRole('tab', { name: '小游戏', exact: true }).count(), 1);
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/conversation-modes-mini-game.png') });
    await visible().getByRole('button', { name: '添加工作区标签', exact: true }).click();
    // 浮层入口挂到文档根节点，不属于工作区容器。
    await page.getByRole('button', { name: '审查', exact: true }).click();
    await mkdir(resolve('artifacts'), { recursive: true });
    await visible().locator('.file-change-empty:not([aria-busy=true])').waitFor();
    await page.screenshot({ path: resolve('artifacts/conversation-modes-chat.png') });
    await switchTo('Work');
    await visible()
      .locator('.chat-assistant-content')
      .getByText('办公回复完成', { exact: true })
      .waitFor();
    await textarea().fill('保留办公草稿');
    await switchTo('Chat');
    await visible().getByRole('tab', { name: '审查', exact: true }).waitFor();
    // Chat 同样能通过真实文件工具保存文档，结果继续进入共享审查面板。
    await textarea().fill('把今天的经历写入 today.md');
    await textarea().press('Enter');
    for (let attempt = 0; pending.length < 3 && attempt < 150; attempt++)
      await page.waitForTimeout(100);
    assert.equal(pending.length, 3);
    const frame = (delta: unknown, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'local-test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    pending[2]!.end(
      frame({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'save-today',
            type: 'function',
            function: {
              name: 'Write',
              arguments: JSON.stringify({
                file_path: 'today.md',
                content: '# 今天\n一起聊了生活。',
              }),
            },
          },
        ],
      }) +
        frame({}, 'tool_calls') +
        'data: [DONE]\n\n',
    );
    for (let attempt = 0; pending.length < 4 && attempt < 150; attempt++)
      await page.waitForTimeout(100);
    assert.equal(pending.length, 4);
    pending[3]!.end(
      protocolStream('chat-completions', { chunks: ['已保存 [today.md](today.md)'] }),
    );
    await visible()
      .locator('.chat-assistant-content')
      .getByText('已保存', { exact: false })
      .waitFor();
    const root = await page.evaluate(
      async () =>
        (await window.limea.listSessions({ conversationMode: 'chat' })).items[0]!.workspaceRoot!,
    );
    assert.equal(await readFile(join(root, 'today.md'), 'utf8'), '# 今天\n一起聊了生活。');
    await textarea().press('Control+n');
    assert.equal(await textarea().inputValue(), '');
    await textarea().press('Control+k');
    assert.equal(
      await visible()
        .locator('.sidebar-search input')
        .evaluate((element) => element === document.activeElement),
      true,
    );
    await switchTo('Work');
    assert.equal(await textarea().inputValue(), '保留办公草稿');
    await page.screenshot({ path: resolve('artifacts/conversation-modes-work.png') });
    // IPC 直接调用也不能改变会话归属，未开放模式不能启动。
    const rejected = await page.evaluate(async () => {
      const session = (await window.limea.listSessions({ conversationMode: 'chat' })).items[0]!;
      const result = await Promise.allSettled([
        window.limea.openConversation({
          sessionId: session.sessionId,
          conversationMode: 'work',
          subscriptionId: 'wrong-mode-subscription',
        }),
        window.limea.startRun({
          sessionId: session.sessionId,
          conversationMode: 'work',
          content: '错误模式',
          requestKey: 'wrong-mode',
        }),
        window.limea.startRun({
          sessionId: null,
          conversationMode: 'learn' as 'work',
          content: '占位模式',
          requestKey: 'future-mode',
        }),
      ]);
      return result.map((item) => item.status);
    });
    assert.deepEqual(rejected, ['rejected', 'rejected', 'rejected']);
    assert.equal(requests.length, 4);
    await app!.close();
    app = undefined;
    page = await launch();
    assert.equal(await visible().locator('.sidebar-session').count(), 1);
    await switchTo('Chat');
    await visible().locator('.sidebar-session').first().click();
    await visible()
      .locator('.chat-assistant-content')
      .getByText('聊天回复完成', { exact: true })
      .waitFor();
    assert.equal(await visible().locator('.sidebar-session').count(), 1);
    assert.equal(requests.length, 4);
    assert.deepEqual(errors, []);
  } finally {
    await mkdir(resolve('artifacts'), { recursive: true });
    await writeFile(resolve('artifacts/conversation-modes-process.log'), logs.join(''));
    for (const response of pending) response.end();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    assert.ok(resolve(profile).startsWith(resolve(join(tmpdir(), 'limea-modes-ui-'))));
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
