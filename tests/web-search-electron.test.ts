import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.mjs';
import { readProtocolStream } from './fixtures/read-protocol-stream.mjs';

test('桌面搜索设置、加密凭据、插件导入、工具审批与重启恢复', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-web-search-ui-'));
  const environment: Record<string, string | undefined> = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_MODEL_HTTP_DEBUG: '0',
  };
  delete environment['ELECTRON_RUN_AS_NODE'];
  delete environment['ELECTRON_RENDERER_URL'];
  let application: ElectronApplication | undefined;
  let searches = 0;
  const pageErrors: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: { role: string }[];
    };
    if (request.url === '/v1/search') {
      searches++;
      assert.equal(request.headers.authorization, 'Bearer web-search-test-key');
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          code: 0,
          data: {
            results: [
              {
                title: '测试来源',
                url: 'https://example.com/source',
                snippet: '<script>window.searchUnsafe=true</script> 安全的纯文本摘要',
              },
            ],
          },
        }),
      );
    } else if (request.url === '/custom/search') {
      searches++;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ results: [{ title: '插件来源', url: 'https://example.com/plugin' }] }),
      );
    } else {
      response.setHeader('content-type', 'text/event-stream');
      response.end(
        body.messages?.some((m) => m.role === 'tool')
          ? protocolStream('chat-completions', { chunks: ['搜索已完成'] })
          : readProtocolStream(
              'chat-completions',
              { query: 'LimeA 测试搜索' },
              { name: 'WebSearch', callId: 'web-search-1' },
            ),
      );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseURL = `http://127.0.0.1:${address.port}`;
  async function launch() {
    const app = await electron.launch({
      executablePath: process.env['LIMEA_TEST_EXECUTABLE'] ?? (electronPath as unknown as string),
      args: process.env['LIMEA_TEST_EXECUTABLE']
        ? [`--user-data-dir=${directory}`, `--disk-cache-dir=${join(directory, 'cache')}`]
        : [resolve('.')],
      env: Object.fromEntries(
        Object.entries(environment).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.waitForFunction(
      async () =>
        (await (window as unknown as { limea: DesktopApi }).limea.getStartupState()).phase ===
        'shell-ready',
    );
    for (let n = 0; n < 100; n++) {
      try {
        const value = await page.evaluate(() =>
          (window as unknown as { limea: DesktopApi }).limea.getSearchSettings(),
        );
        if (value?.providers) break;
      } catch {
        /* Wait for backend admission. */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { app, page };
  }
  async function openSearch(page: Page) {
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '联网搜索', exact: true }).click();
    await page.locator('#search-key').waitFor();
  }
  try {
    let launched = await launch();
    application = launched.app;
    let page = launched.page;
    await openSearch(page);
    const before = searches;
    await page.locator('#search-default-label').waitFor();
    assert.equal(searches, before, '打开设置不联网探测');
    await page.screenshot({
      path: resolve('internal-docs/web-search-initial.png'),
      fullPage: true,
    });
    await page.locator('#search-endpoint').fill(`${baseURL}/`);
    await page.locator('#search-key').fill('web-search-test-key');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('已保存，下一轮生效', { exact: true }).waitFor();
    assert.equal(await page.locator('#search-key').inputValue(), '');
    const state = await page.evaluate(() =>
      (window as unknown as { limea: DesktopApi }).limea.getSearchSettings(),
    );
    assert.equal(state.providers[0]?.config.credentialConfigured, true);
    assert.equal(JSON.stringify(state).includes('web-search-test-key'), false);
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.getByText(/连接成功，返回 1 条结果/).waitFor();
    assert.equal(searches, before + 1);
    await page.screenshot({
      path: resolve('internal-docs/web-search-settings.png'),
      fullPage: true,
    });
    await page.evaluate(async (base) => {
      const api = (window as unknown as { limea: DesktopApi }).limea;
      const channel = (await api.listModelServices())
        .flatMap((v) => v.channels)
        .find((c) => c.providerId === 'deepseek');
      if (!channel) throw new Error('missing channel');
      const model = channel.models.find((m) => m.apiModelId === 'deepseek-v4-pro');
      if (!model) throw new Error('missing model');
      await api.saveDefaultPermission('auto');
      await api.saveModelSettings({
        name: 'Offline search',
        providerId: channel.providerId,
        protocol: 'chat-completions',
        baseURL: `${base}/v1`,
        apiKey: 'model-test-key',
        defaultOfferingId: model.offeringId,
        models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
      });
    }, baseURL);
    await page.reload();
    await page.locator('.cy-composer textarea').waitFor();
    await page.locator('.cy-composer textarea').fill('搜索一次');
    await page.locator('.cy-composer textarea').press('Enter');
    await page.locator('.tool-approval-prompt').waitFor();
    await page.getByRole('button', { name: '允许本次运行', exact: true }).click();
    await page.getByText('搜索已完成', { exact: true }).waitFor();
    const process = page.locator('.chat-process-trigger');
    if ((await process.getAttribute('aria-expanded')) !== 'true') await process.click();
    const tool = page.locator('.chat-tool[data-renderer="web-search"]');
    await tool.waitFor();
    assert.equal(await tool.getAttribute('data-status'), 'succeeded');
    assert.equal(await page.locator('.web-search-sources').count(), 0);
    await tool.locator('.chat-tool-trigger').click();
    await page.getByRole('link', { name: '测试来源' }).waitFor();
    assert.equal(await page.evaluate(() => 'searchUnsafe' in window), false);
    assert.equal(searches, before + 2);
    await page.screenshot({
      path: resolve('internal-docs/web-search-results.png'),
      fullPage: true,
    });
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '插件', exact: true }).click();
    await application.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, resolve('examples/search-provider'));
    await page.getByRole('button', { name: '导入插件', exact: true }).click();
    await page.getByText('自定义搜索示例', { exact: false }).waitFor();
    const enable = page.getByRole('switch', { name: '启用 自定义搜索示例' });
    await enable.click();
    await page.getByText('已启用', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector('[role="switch"]');
      return el?.getAttribute('aria-checked') === 'true' && !el.hasAttribute('disabled');
    });
    await page.screenshot({
      path: resolve('internal-docs/web-search-plugins.png'),
      fullPage: true,
    });
    await page.evaluate(async (endpoint) => {
      const api = (window as unknown as { limea: DesktopApi }).limea;
      await api.saveSearchSource({
        providerId: 'example.search',
        endpoint,
        options: {},
        apiKey: 'plugin-test-key',
      });
      await api.selectSearchProvider('example.search');
    }, `${baseURL}/custom/`);
    await application.close();
    application = undefined;
    const databaseBytes = await readFile(join(directory, 'storage/limea.sqlite'));
    assert.equal(databaseBytes.includes(Buffer.from('web-search-test-key')), false);
    assert.equal(databaseBytes.includes(Buffer.from('plugin-test-key')), false);
    launched = await launch();
    application = launched.app;
    page = launched.page;
    const restored = await page.evaluate(() =>
      (window as unknown as { limea: DesktopApi }).limea.getSearchSettings(),
    );
    assert.equal(restored.selectedProviderId, 'example.search');
    assert.equal(restored.providers.find((p) => p.id === 'example.search')?.status, 'ready');
    const tested = await page.evaluate(() =>
      (window as unknown as { limea: DesktopApi }).limea.testSearchProvider('example.search'),
    );
    assert.equal(tested.sourceCount, 1);
    assert.deepEqual(pageErrors, []);
  } finally {
    await application?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
