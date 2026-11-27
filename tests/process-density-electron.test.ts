import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron, type Page } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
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

/**
 * 精简模式：计划卡片、活动行、计数摘要和竖线时间线；切到详细模式后恢复逐条展示。
 * 模型用本地 SSE 模拟，工具真实执行。
 */
test('过程区精简模式的计划、活动行、摘要与模式切换', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  await writeFile(join(root, 'notes.txt'), 'hello\n');
  await writeFile(join(root, 'readme.md'), '# readme\n');
  const diagnostics: string[] = [];
  const steps = [
    readProtocolStream(
      'chat-completions',
      {
        items: [
          { content: '读取项目文件', status: 'in_progress' },
          { content: '搜索文档', status: 'pending' },
        ],
      },
      { name: 'Todo', callId: 'todo-1' },
    ),
    readProtocolStream('chat-completions', { file_path: 'notes.txt' }, { callId: 'read-1' }),
    readProtocolStream('chat-completions', { file_path: 'notes.txt' }, { callId: 'read-2' }),
    readProtocolStream(
      'chat-completions',
      { pattern: '**/*.md' },
      { name: 'Glob', callId: 'glob-1' },
    ),
    readProtocolStream(
      'chat-completions',
      {
        items: [
          { content: '读取项目文件', status: 'completed' },
          { content: '搜索文档', status: 'completed' },
        ],
      },
      { name: 'Todo', callId: 'todo-2' },
    ),
    protocolStream('chat-completions', { chunks: ['全部完成🌱'] }),
  ];
  // 第三步（第二次读取）之前停住，便于观察运行中的计划卡片和活动行。
  const pause = gate();
  let request = 0;
  const server = createServer(async (incoming, response) => {
    for await (const _ of incoming) void _;
    const index = request++;
    if (index === 2) await pause.promise;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(steps[Math.min(index, steps.length - 1)]);
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const ready = async (page: Page) => {
    page.setDefaultTimeout(12_000);
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.waitForSelector('.cy-composer textarea');
    await page.evaluate(async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          await window.limea.listModelServices();
          return;
        } catch {
          /* 后台可能晚于外壳就绪。 */
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('backend readiness timeout');
    });
  };
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    application = await electron.launch({
      executablePath: electronExecutable,
      args: [resolve('.')],
      env,
    });
    application.process().stderr?.on('data', (chunk) => diagnostics.push(chunk.toString()));
    const page = await application.firstWindow();
    await ready(page);
    assert.equal(
      (await page.evaluate(() => window.limea.getAppearanceSettings())).processDensity,
      'compact',
      '默认使用精简模式',
    );
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((item) => item.providerId === 'minimax-cn')!;
        const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3')!;
        await window.limea.saveModelSettings({
          name: 'Density',
          providerId: channel.providerId,
          protocol: 'chat-completions',
          baseURL,
          makeActive: true,
          apiKey: 'density-test-only',
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await page.reload();
    await ready(page);
    await application.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    await page.getByRole('button', { name: /^选择目录:/ }).click();
    await createProjectFromOpenMenu(page);
    await page.locator('.cy-composer textarea').fill('整理一下');
    await page.locator('.cy-composer textarea').press('Enter');

    // 运行中：计划卡片显示进行中的项，活动行可见，时间线默认收起。
    const plan = page.locator('.chat-plan');
    await plan.waitFor();
    assert.equal(await plan.locator('.chat-plan-title').innerText(), '还剩 2 步');
    const active = plan.locator('.chat-plan-item[data-state="active"]');
    assert.equal(await active.innerText(), '读取项目文件');
    assert.equal(await active.locator('.text-shimmer').count(), 1, '进行中的项带扫光');
    const activity = page.locator('.chat-activity');
    await activity.waitFor();
    await page.waitForFunction(() =>
      document.querySelector('.chat-activity-counts')?.textContent?.includes('读取 1 个文件'),
    );
    assert.equal(await activity.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.chat-process-timeline').count(), 0);
    if (process.env.LIMEA_DENSITY_SHOT)
      await page.screenshot({
        path: process.env.LIMEA_DENSITY_SHOT.replace('.png', '-running.png'),
      });
    pause.open();

    // 完成后：卡片收起为摘要，计数按路径去重，待办不计入。
    await page.waitForFunction(() =>
      document
        .querySelector('.chat-message-body > .chat-assistant-content')
        ?.textContent?.includes('全部完成🌱'),
    );
    const summary = page.locator('.chat-summary');
    await summary.waitFor();
    await page.locator('.chat-process-trigger[aria-expanded="false"]').waitFor();
    assert.equal(await plan.count(), 0);
    assert.equal(
      await summary.locator('.chat-summary-text').innerText(),
      '已完成 2/2 步 · 读取 1 个文件，搜索 1 次文件',
    );
    assert.equal(await activity.count(), 0);

    // 展开摘要：时间线按原顺序列出工具，不重复显示待办行。
    await page.locator('.chat-process-trigger').click();
    await summary.waitFor();
    const timeline = page.locator('.chat-process-timeline');
    await timeline.waitFor();
    // 工具渲染器按需加载，先显示兜底行；等真实渲染器就位再核对顺序。
    await timeline.locator('.chat-tool[data-renderer="search"]').waitFor();
    assert.deepEqual(
      await timeline
        .locator('.chat-tool')
        .evaluateAll((tools) => tools.map((tool) => tool.getAttribute('data-renderer'))),
      ['read', 'read', 'search'],
    );
    await page.screenshot({
      path: process.env.LIMEA_DENSITY_SHOT ?? join(directory, 'compact.png'),
    });

    // 切到详细模式：逐条展示，包含待办行，没有精简模式的部件。
    await page.evaluate(async () =>
      window.limea.saveAppearanceSettings({
        ...(await window.limea.getAppearanceSettings()),
        processDensity: 'detailed',
      }),
    );
    await page.reload();
    await ready(page);
    await page.locator('.sidebar-session').first().click();
    await page.locator('.chat-process-trigger').waitFor();
    if ((await page.locator('.chat-process-trigger').getAttribute('aria-expanded')) !== 'true')
      await page.locator('.chat-process-trigger').click();
    await page.locator('.chat-tool[data-renderer="todo"]').first().waitFor();
    assert.equal(
      await page.locator('.chat-summary, .chat-plan, .chat-process-timeline').count(),
      0,
    );
    assert.equal(await page.locator('.chat-tool').count(), 5);
  } catch (error) {
    console.error(diagnostics.join(''));
    throw error;
  } finally {
    await application?.close();
    await new Promise((resolve) => server.close(resolve));
    const child = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(
      child.startsWith('limea-process-density-') && !child.startsWith('..') && !isAbsolute(child),
    );
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
