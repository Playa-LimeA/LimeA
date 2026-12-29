import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { useDetailedProcess } from './fixtures/process-density.ts';

// electron 默认导出在类型上是跨进程导出对象，运行时才是可执行文件路径。
const electronExecutable: string = electronPath as unknown as string;

// 页面侧桥接面只声明测试用到的属性：恶意脚本探针（脚本若执行才会写入）。
declare global {
  interface Window {
    searchUnsafe?: boolean;
  }
}

test('桌面三协议搜索、惰性展开、审批拒绝和重启恢复', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-ui-'));
  await useDetailedProcess(directory);
  const root = join(directory, 'workspace'),
    outside = join(directory, 'outside');
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(root, '.env'), 'needle\n');
  await writeFile(join(root, '中文.ts'), 'needle <script>window.searchUnsafe=true</script>\n');
  await writeFile(join(outside, 'secret.ts'), 'needle\n');
  const diagnostics = [];
  let application,
    external = false;
  const requests = [];
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    const protocol = request.url.endsWith('/messages')
      ? 'anthropic'
      : request.url.endsWith('/responses')
        ? 'responses'
        : 'chat-completions';
    requests.push({ protocol, body });
    const serialized = JSON.stringify(body).replaceAll('\\', '');
    const results =
      protocol === 'responses'
        ? body.input.filter((item) => item.type === 'function_call_output')
        : body.messages.filter(
            (item) =>
              item.role === 'tool' ||
              (Array.isArray(item.content) &&
                item.content.some((part) => part.type === 'tool_result')),
          );
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (external) {
      response.end(
        results.length
          ? protocolStream(protocol, { chunks: ['已停止外部搜索'] })
          : readProtocolStream(
              protocol,
              { pattern: 'needle', path: outside },
              { name: 'Grep', callId: 'external-search' },
            ),
      );
    } else if (!results.length) {
      response.end(
        readProtocolStream(protocol, { pattern: '**/*' }, { name: 'Glob', callId: 'glob-call' }),
      );
    } else if (!serialized.includes('"type\\":\\"grep"') && !serialized.includes('"type":"grep"')) {
      response.end(
        readProtocolStream(
          protocol,
          { pattern: 'needle', output_mode: 'content' },
          { name: 'Grep', callId: 'grep-call' },
        ),
      );
    } else response.end(protocolStream(protocol, { chunks: ['搜索完成😀'] }));
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const ready = async (page) => {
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
          /* Backend initialization can finish after shell-ready. */
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('search backend readiness timeout');
    });
  };
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    application = await electron.launch({
      executablePath: process.env.LIMEA_TEST_EXECUTABLE ?? electronExecutable,
      args: process.env.LIMEA_TEST_EXECUTABLE
        ? [`--user-data-dir=${directory}`, `--disk-cache-dir=${join(directory, 'cache')}`]
        : [resolve('.')],
      env,
    });
    application.process().stderr.on('data', (chunk) => diagnostics.push(chunk.toString()));
    assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), directory);
    let page = await application.firstWindow();
    await ready(page);
    const profiles = await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((v) => v.channels)
          .find((v) => v.providerId === 'minimax-cn');
        const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3');
        const profiles = [];
        for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
          const saved = await window.limea.saveModelSettings({
            name: `Search ${protocol}`,
            providerId: channel.providerId,
            protocol,
            baseURL,
            makeActive: false,
            apiKey: 'search-ui-test-only',
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
          profiles.push(saved.profiles.find((p) => p.name === `Search ${protocol}`).profileId);
        }
        return profiles;
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    for (const [index, profileId] of profiles.entries()) {
      await page.evaluate((profileId) => window.limea.selectModelProfile(profileId), profileId);
      await page.reload();
      await ready(page);
      if (index > 0) await page.getByRole('button', { name: /^新建会话/ }).click();
      await application.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await page.getByRole('button', { name: /^选择目录:/ }).click();
      await createProjectFromOpenMenu(page);
      await page.waitForFunction(
        (root) => document.querySelector('.chat-workspace-button')?.getAttribute('title') === root,
        root,
      );
      await page.locator('.cy-composer textarea').fill(`搜索 ${index}`);
      await page.locator('.cy-composer textarea').press('Enter');
      await page.waitForFunction(() =>
        document.querySelector('.chat-assistant-content')?.textContent.includes('搜索完成😀'),
      );
      const processTrigger = page.locator('.chat-process-trigger');
      // 最终文本先于整轮完成到达；等自动收起后再手动展开，避免完成事件移除卡片。
      await page.locator('.chat-process-trigger[aria-expanded="false"]').waitFor();
      await processTrigger.click();
      const cards = page.locator('.chat-tool[data-renderer="search"]');
      assert.equal(await cards.count(), 2);
      assert.deepEqual(
        await cards.evaluateAll((cards) => cards.map((card) => card.getAttribute('data-status'))),
        ['succeeded', 'succeeded'],
      );
      assert.equal(
        await page.locator('.chat-search-results').count(),
        0,
        'full results load only on expand',
      );
      await cards.nth(0).locator('.chat-tool-trigger').click();
      await page
        .locator('.chat-search-results')
        .first()
        .getByText('.env', { exact: true })
        .waitFor();
      await cards.nth(1).locator('.chat-tool-trigger').click();
      await page.locator('.chat-search-entry pre').filter({ hasText: '<script>' }).waitFor();
      assert.equal(await page.evaluate(() => window.searchUnsafe), undefined);
      const names = requests.at(-1).body.tools.map((tool) => tool.name ?? tool.function?.name);
      // 图片服务已装配；没有就绪的联网搜索来源，因此不注入 WebSearch。
      // 直接发送的 Windows 工作会话只额外获得申请入口，未授权时不得出现操作工具。
      assert.deepEqual(names, [
        ...(process.platform === 'win32' && process.arch === 'x64' ? ['ComputerControl'] : []),
        'Ask',
        'Todo',
        'Automation',
        'Read',
        'ReadImage',
        'Glob',
        'Grep',
        'Edit',
        'Write',
        'WebFetch',
        'Skill',
        'shell',
        'job',
        'SpawnAgent',
        'GetAgent',
        'SendAgent',
        'WaitAgents',
        'StopAgent',
        'KnowledgeBase',
        'KnowledgeImport',
        'KnowledgeRead',
        'KnowledgeSearch',
        'KnowledgeWritePage',
        'KnowledgeTask',
        'ContextArchive',
        'BrowserControl',
        'BrowserTabs',
        'BrowserNavigate',
        'BrowserRead',
        'BrowserInspect',
        'BrowserAct',
        'BrowserScreenshot',
        'BrowserWait',
      ]);
      assert.equal(names.includes('WebSearch'), false, '未配置搜索来源时不开放 WebSearch');
    }
    await page.screenshot({ path: resolve('internal-docs/search-tools-ui.png'), fullPage: true });
    await application.close();
    application = undefined;
    application = await electron.launch({
      executablePath: process.env.LIMEA_TEST_EXECUTABLE ?? electronExecutable,
      args: process.env.LIMEA_TEST_EXECUTABLE
        ? [`--user-data-dir=${directory}`, `--disk-cache-dir=${join(directory, 'cache')}`]
        : [resolve('.')],
      env,
    });
    page = await application.firstWindow();
    await ready(page);
    await page.locator('.sidebar-session').first().click();
    await page.waitForFunction(() => document.querySelector('.chat-process-trigger'));
    if ((await page.locator('.chat-process-trigger').getAttribute('aria-expanded')) !== 'true')
      await page.locator('.chat-process-trigger').click();
    await page
      .locator('.chat-tool[data-renderer="search"]')
      .nth(1)
      .locator('.chat-tool-trigger')
      .click();
    await page.locator('.chat-search-entry pre').filter({ hasText: '<script>' }).waitFor();
    external = true;
    await page.getByRole('button', { name: /^新建会话/ }).click();
    await page.locator('.cy-composer textarea').fill('搜索外部目录');
    await page.locator('.cy-composer textarea').press('Enter');
    const approval = page.locator('.tool-approval-card');
    await approval.waitFor();
    assert.match(await approval.innerText(), /递归|目录/);
    assert.ok((await approval.innerText()).includes(outside));
    // 查询条件默认精简收起，展开后仍能核对原查询。
    await approval.locator('summary').click();
    assert.ok((await approval.innerText()).includes('needle'));
    await approval.getByRole('button', { name: '拒绝', exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('.chat-assistant-content')?.textContent.includes('已停止外部搜索'),
    );
    assert.ok(JSON.stringify(requests.at(-1).body).includes('search-approval-denied'));
  } catch (error) {
    console.error(diagnostics.join(''));
    throw error;
  } finally {
    await application?.close();
    await new Promise((resolve) => server.close(resolve));
    const child = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(
      child.startsWith('limea-search-ui-') && !child.startsWith('..') && !isAbsolute(child),
    );
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
