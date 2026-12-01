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
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';

test('桌面搜索设置、加密凭据、插件导入、工具审批与重启恢复', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-web-search-ui-'));
  await seedProcessDensity(directory, 'compact');
  const environment: Record<string, string | undefined> = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_MODEL_HTTP_DEBUG: '0',
  };
  delete environment['ELECTRON_RUN_AS_NODE'];
  delete environment['ELECTRON_RENDERER_URL'];
  let application: ElectronApplication | undefined;
  let searches = 0;
  let holdApprovedSearch = false;
  const releaseApprovedSearch = Promise.withResolvers<void>();
  const pageErrors: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: { role: string }[];
    };
    if (request.url === '/v1/search') {
      if (holdApprovedSearch) await releaseApprovedSearch.promise;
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
    const services = page.getByRole('button', { name: '服务配置', exact: true });
    await services.click();
    await page.getByRole('heading', { name: '服务配置', level: 1, exact: true }).waitFor();
    await page.getByRole('heading', { name: '联网搜索', level: 2, exact: true }).waitFor();
    assert.equal(await page.locator('.settings-nav-subitems').count(), 0);
    assert.equal(
      await page
        .locator('.settings-navigation')
        .getByRole('button', { name: '联网搜索', exact: true })
        .count(),
      0,
    );
    await page.getByRole('button', { name: '配置 AnySearch', exact: true }).waitFor();
  }
  try {
    let launched = await launch();
    application = launched.app;
    let page = launched.page;
    // 模拟端点从测试桥接配置；用户界面只需要填写密钥。
    await page.evaluate(
      (endpoint) =>
        (window as unknown as { limea: DesktopApi }).limea.saveSearchSource({
          providerId: 'limea.anysearch',
          endpoint,
          options: {},
        }),
      `${baseURL}/`,
    );
    await openSearch(page);
    const before = searches;
    await page.locator('#search-default-label').waitFor();
    const sourceSelectBounds = await page
      .getByRole('combobox', { name: '联网搜索源' })
      .boundingBox();
    assert.ok(sourceSelectBounds && sourceSelectBounds.width <= 240, '来源选择器保持紧凑');
    assert.equal(searches, before, '打开设置不联网探测');
    const searchToggle = page.getByRole('switch', { name: '启用第三方搜索', exact: true });
    assert.equal(await searchToggle.getAttribute('aria-checked'), 'true');
    await searchToggle.click();
    await page.waitForFunction(
      async () =>
        (await (window as unknown as { limea: DesktopApi }).limea.getSearchSettings())
          .selectedProviderId === null,
    );
    await page.waitForFunction(
      () => !document.querySelector('[role="switch"]')?.hasAttribute('disabled'),
    );
    await searchToggle.click();
    await page.waitForFunction(
      async () =>
        (await (window as unknown as { limea: DesktopApi }).limea.getSearchSettings())
          .selectedProviderId === 'limea.anysearch',
    );
    await page.waitForFunction(() => {
      const toggle = document.querySelector('[role="switch"]');
      return toggle?.getAttribute('aria-checked') === 'true' && !toggle.hasAttribute('disabled');
    });
    assert.equal(await page.locator('#search-key').count(), 0, '密钥表单按需打开');
    await page.screenshot({
      path: resolve('internal-docs/web-search-initial.png'),
      fullPage: true,
    });
    const configure = page.getByRole('button', { name: '配置 AnySearch', exact: true });
    await configure.click();
    let sourceDialog = page.getByRole('dialog', { name: 'AnySearch', exact: true });
    await sourceDialog.waitFor();
    assert.equal(await sourceDialog.locator('input').count(), 1, 'AnySearch 只填写密钥');
    assert.equal(
      await sourceDialog.locator('#search-endpoint, #search-zone, #search-options').count(),
      0,
    );
    assert.equal(await page.locator('#search-key').getAttribute('type'), 'password');
    await page.locator('#search-key').fill('unsaved-test-key');
    await sourceDialog.getByRole('button', { name: '取消', exact: true }).click();
    await configure.focus();
    await configure.press('Enter');
    sourceDialog = page.getByRole('dialog', { name: 'AnySearch', exact: true });
    assert.equal(await page.locator('#search-key').inputValue(), '', '取消后丢弃未保存的密钥');
    await page.locator('#search-key').fill('web-search-test-key');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('已保存，下一轮生效', { exact: true }).waitFor();
    await configure.click();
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
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(980, 760),
    );
    await page.waitForFunction(() => window.innerWidth <= 980);
    await page.screenshot({ path: resolve('internal-docs/web-search-settings-narrow.png') });
    const dialogBounds = await sourceDialog.boundingBox();
    const inputBounds = await page.locator('#search-key').boundingBox();
    assert.ok(dialogBounds && inputBounds && inputBounds.width > 180);
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(dialogBounds.x >= 0 && dialogBounds.x + dialogBounds.width <= viewport.width);
    assert.ok(dialogBounds.y >= 0 && dialogBounds.y + dialogBounds.height <= viewport.height);
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '配置 AnySearch',
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(1600, 1000),
    );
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
    const waitingForApproval = page
      .locator('.sidebar-session[data-selected="true"]')
      .locator('.sidebar-session-attention')
      .filter({ hasText: /^待审批$/ });
    await waitingForApproval.waitFor();
    holdApprovedSearch = true;
    await page.getByRole('button', { name: '允许本次运行', exact: true }).click();
    await waitingForApproval.waitFor({ state: 'hidden' });
    releaseApprovedSearch.resolve();
    await page
      .locator('.chat-assistant-content')
      .getByText('搜索已完成', { exact: true })
      .waitFor();
    const process = page.getByRole('button', { name: /^已工作/ });
    await process.and(page.locator('[aria-expanded="false"]')).waitFor();
    await process.click();
    await page.locator('button.chat-summary[aria-expanded="false"]').click();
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
    releaseApprovedSearch.resolve();
    await application?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
