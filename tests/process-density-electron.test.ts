import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron, type Page } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { nativeSearchStream } from './fixtures/native-search-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

const electronExecutable: string = electronPath as unknown as string;

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

async function ready(page: Page) {
  page.setDefaultTimeout(12_000);
  await page.waitForFunction(
    async () => (await window.limea.getStartupState()).phase === 'shell-ready',
  );
  await page.waitForSelector('.cy-composer textarea');
  await page.waitForFunction(async () => {
    try {
      await window.limea.listModelServices();
      return true;
    } catch {
      return false;
    }
  });
}

async function launchProcessDensity(
  context: TestContext,
  directory: string,
  root: string,
  server: Server,
  nativeSearch = false,
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;

  const launch = once(server.listen(0, '127.0.0.1'), 'listening').then(() =>
    electron.launch({ executablePath: electronExecutable, args: [resolve('.')], env }),
  );
  context.after(async () => {
    try {
      const application = await launch.catch(() => undefined);
      await application?.close();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const child = relative(resolve(tmpdir()), resolve(directory));
      assert.ok(
        child.startsWith('limea-process-density-') && !child.startsWith('..') && !isAbsolute(child),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  const application = await launch;
  const page = await application.firstWindow();
  await ready(page);
  assert.equal(
    (await page.evaluate(() => window.limea.getAppearanceSettings())).processDensity,
    'compact',
  );
  await page.evaluate(
    async ({ baseURL, nativeSearch }) => {
      const providerId = nativeSearch ? 'deepseek' : 'minimax-cn';
      const apiModelId = nativeSearch ? 'deepseek-v4-pro' : 'MiniMax-M3';
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === providerId)!;
      const model = channel.models.find((item) => item.apiModelId === apiModelId)!;
      await window.limea.saveModelSettings({
        name: 'Density',
        providerId,
        protocol: nativeSearch ? 'responses' : 'chat-completions',
        baseURL,
        makeActive: true,
        apiKey: 'density-test-only',
        defaultOfferingId: model.offeringId,
        models: [
          {
            offeringId: model.offeringId,
            settings: { maxOutputTokens: 128 },
            ...(nativeSearch ? { metadata: { nativeWebSearch: true } } : {}),
          },
        ],
      });
    },
    { baseURL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1', nativeSearch },
  );
  await page.reload();
  await ready(page);
  await application.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.getByRole('button', { name: /^选择目录:/ }).click();
  await createProjectFromOpenMenu(page);
  return page;
}

function planStream(callId: string, active: number) {
  return readProtocolStream(
    'chat-completions',
    {
      items: Array.from({ length: 10 }, (_, index) => ({
        content:
          index === 0 ? '读取项目文件' : index === 9 ? '搜索文档' : '准备第 ' + (index + 1) + ' 步',
        status: index === active ? 'in_progress' : index < active ? 'completed' : 'pending',
      })),
    },
    { name: 'Todo', callId },
  );
}

test(
  '精简过程跟随当前活动与长计划，按真实路径计数并保留待办失败',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    await writeFile(join(root, 'notes.txt'), 'hello\n');
    await writeFile(join(root, 'readme.md'), '# readme\n');

    const steps = [
      protocolStream('chat-completions', { chunks: ['先整理计划'], finish: false }) +
        planStream('todo-1', 0),
      readProtocolStream('chat-completions', { file_path: 'notes.txt' }, { callId: 'read-1' }),
      planStream('todo-2', 9),
      readProtocolStream(
        'chat-completions',
        { file_path: join(root, 'notes.txt') },
        { callId: 'read-2' },
      ),
      readProtocolStream(
        'chat-completions',
        { items: [{ content: '无效更新', status: 'invalid' }] },
        { name: 'Todo', callId: 'todo-invalid' },
      ),
      readProtocolStream(
        'chat-completions',
        { pattern: '**/*.md' },
        { name: 'Glob', callId: 'glob-1' },
      ),
      planStream('todo-3', 10),
      protocolStream('chat-completions', { chunks: ['全部完成🌱'] }),
    ];
    const afterFirstRead = gate();
    const afterFailedUpdate = gate();
    context.after(() => {
      afterFirstRead.open();
      afterFailedUpdate.open();
    });
    let request = 0;
    const server = createServer(async (incoming, response) => {
      for await (const _ of incoming) void _;
      const index = request++;
      if (index === 2) await afterFirstRead.promise;
      if (index === 5) await afterFailedUpdate.promise;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(steps[Math.min(index, steps.length - 1)]);
    });
    const page = await launchProcessDensity(context, directory, root, server);
    await page.locator('.cy-composer textarea').fill('整理一下');
    await page.locator('.cy-composer textarea').press('Enter');

    const plan = page.locator('.chat-plan');
    const active = plan.locator('.chat-plan-item[data-state="active"]');
    const activity = page.locator('.chat-activity');
    const timeline = page.locator('.chat-process-timeline');
    await activity.getByText('读取 1 个文件', { exact: true }).waitFor();
    await activity.getByText('正在思考', { exact: true }).waitFor();
    assert.equal(await plan.locator('.chat-plan-title').innerText(), '还剩 10 步');
    assert.equal(await active.innerText(), '读取项目文件');
    assert.equal(await activity.getAttribute('aria-expanded'), 'false');
    assert.equal(await timeline.count(), 0);
    afterFirstRead.open();

    await activity.getByText('1 项未成功', { exact: false }).waitFor();
    assert.equal(
      await activity.locator('.chat-activity-counts').innerText(),
      '读取 1 个文件，1 项未成功',
    );
    assert.equal(await plan.locator('.chat-plan-title').innerText(), '还剩 1 步');
    assert.equal(await active.innerText(), '搜索文档');
    assert.equal(await active.locator('.text-shimmer').count(), 1);
    assert.equal(
      await active.evaluate((item) => {
        const list = item.closest('.chat-plan-list')!;
        const itemBox = item.getBoundingClientRect();
        const listBox = list.getBoundingClientRect();
        return (
          list.scrollTop > 0 && itemBox.top >= listBox.top && itemBox.bottom <= listBox.bottom + 1
        );
      }),
      true,
      '进行中的最后一项应自动滚进卡片视口',
    );
    assert.equal(await page.locator('.chat-process-pinned .chat-tool').count(), 0);
    if (process.env.LIMEA_DENSITY_SHOT)
      await page.screenshot({
        path: process.env.LIMEA_DENSITY_SHOT.replace('.png', '-running.png'),
      });
    afterFailedUpdate.open();

    await page.getByText('全部完成🌱', { exact: true }).waitFor();
    const summary = page.locator('.chat-summary');
    await summary.waitFor();
    await page.locator('.chat-process-trigger[aria-expanded="false"]').waitFor();
    assert.equal(await plan.count(), 0);
    assert.equal(await activity.count(), 0);
    assert.equal(
      await summary.locator('.chat-summary-text').innerText(),
      '已完成 10/10 步 · 读取 1 个文件，搜索 1 次文件 · 1 项未成功',
    );
    const failedTodo = '.chat-tool[data-renderer="todo"][data-status="failed"]';
    await page.locator('.chat-process-pinned').locator(failedTodo).waitFor();

    await summary.click();
    await timeline.locator(failedTodo).waitFor();
    await timeline.locator('.chat-tool[data-renderer="search"]').waitFor();
    assert.deepEqual(
      await timeline
        .locator('.chat-tool')
        .evaluateAll((tools) => tools.map((tool) => tool.getAttribute('data-renderer'))),
      ['read', 'read', 'todo', 'search'],
    );
    if (process.env.LIMEA_DENSITY_SHOT)
      await page.screenshot({ path: process.env.LIMEA_DENSITY_SHOT });

    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.locator('[aria-labelledby="process-density-title"]').click();
    await page.getByRole('option', { name: '详细', exact: true }).click();
    await page.waitForFunction(
      async () => (await window.limea.getAppearanceSettings()).processDensity === 'detailed',
    );
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    const trigger = page.locator('.chat-process-trigger');
    await trigger.waitFor();
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
    await page.locator('.chat-tool[data-renderer="todo"]').first().waitFor();
    assert.equal(
      await page.locator('.chat-summary, .chat-plan, .chat-process-timeline').count(),
      0,
    );
    assert.equal(await page.locator('.chat-tool').count(), 7);
  },
);

test(
  '只有原生搜索时也展示精简活动和摘要，晚于正文的完成事件计入',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const search = nativeSearchStream({ completeAfterText: true });
    const finishSearch = gate();
    context.after(() => finishSearch.open());
    let receivedHostedSearch = false;
    const server = createServer(async (incoming, response) => {
      let body = '';
      for await (const chunk of incoming) body += chunk.toString();
      const request = JSON.parse(body) as { tools: { type: string }[] };
      receivedHostedSearch = request.tools.some((tool) => tool.type.startsWith('web_search'));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(search.started);
      await finishSearch.promise;
      response.end(search.remaining);
    });
    const page = await launchProcessDensity(context, directory, root, server, true);
    await page.locator('.cy-composer textarea').fill('搜索资料');
    await page.locator('.cy-composer textarea').press('Enter');

    const activity = page.locator('.chat-activity');
    await activity.getByText('正在搜索网页', { exact: true }).waitFor();
    assert.equal(receivedHostedSearch, true);
    assert.equal(await activity.locator('.chat-activity-counts').count(), 0);
    assert.equal(await activity.getAttribute('aria-expanded'), 'false');
    finishSearch.open();

    const summary = page.locator('.chat-summary');
    await summary.getByText('搜索 1 次网页', { exact: true }).waitFor();
    await page.locator('.chat-assistant-content').getByText('结果', { exact: true }).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    const source = page.locator('.chat-native-sources').getByRole('link', { name: /官方来源/ });
    assert.equal(await source.getAttribute('href'), 'https://example.com/source');
    await summary.click();
    const searchRow = page.locator('.chat-process-timeline .chat-native-search');
    await searchRow.getByText('已完成', { exact: true }).waitFor();
    assert.equal(await searchRow.count(), 1);
    assert.equal(await page.locator('.chat-process-timeline .chat-tool').count(), 0);
  },
);
