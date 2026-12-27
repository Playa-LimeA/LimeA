import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test(
  'Chat 角色筛选组合搜索、置顶与归档，按角色标识合并修订且不改变当前对话',
  { timeout: 90000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-sidebar-character-'));
    const server = createServer(async (request, response) => {
      for await (const chunk of request) void chunk;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(protocolStream('chat-completions', { chunks: ['本地测试回复'] }));
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const logs: string[] = [];
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron'),
        args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
        env,
      });
      app.process().stdout?.on('data', (value) => logs.push(value.toString()));
      app.process().stderr?.on('data', (value) => logs.push(value.toString()));
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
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
      await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, resolve('tests/fixtures/test-image.png'));
      const fixture = await page.evaluate(
        async (baseURL) => {
          const api = window.limea;
          const channel = (await api.listModelServices())
            .flatMap((item) => item.channels)
            .find((item) => item.providerId === 'deepseek')!;
          await api.saveModelSettings({
            name: '角色筛选本地测试',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'local-only',
            defaultOfferingId: channel.defaultOfferingId,
            makeActive: true,
            models: [
              { offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 1024 } },
            ],
          });
          const alphaInitial = await api.characterLibrary({ type: 'create', name: '昔涟' });
          const alpha = (await api.chooseCharacterImage({
            characterId: alphaInitial.characterId,
            expectedRevision: alphaInitial.revision,
            role: 'avatar',
          }))!;
          const beta = await api.characterLibrary({
            type: 'create',
            name: '芽衣·一位名字很长的角色用于检查侧栏宽度',
          });
          const unused = await api.characterLibrary({
            type: 'create',
            name: '只在 Work 使用的角色',
          });
          await api.characterLibrary({ type: 'create', name: '从未使用的角色' });
          const add = async (
            title: string,
            characterId: string | undefined,
            mode: 'chat' | 'work' = 'chat',
          ) => {
            const { session } = await api.startRun({
              sessionId: null,
              content: title,
              requestKey: crypto.randomUUID(),
              conversationMode: mode,
              ...(characterId ? { characterId } : {}),
            });
            for (let i = 0; i < 200; i++) {
              const subscriptionId = crypto.randomUUID();
              const view = await api.openConversation({
                sessionId: session.sessionId,
                subscriptionId,
                conversationMode: mode,
              });
              await api.closeConversation(subscriptionId);
              if (!view.activeRun) {
                await api.updateSessionSidebar({ sessionId: session.sessionId, title });
                return session.sessionId;
              }
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            throw new Error('fixture run did not finish');
          };
          const a1 = await add('昔涟的第一次旅行', alpha.characterId);
          await api.characterLibrary({
            type: 'save',
            characterId: alpha.characterId,
            expectedRevision: alpha.revision,
            name: alpha.name,
            description: '第二个修订',
            texts: alpha.texts,
          });
          const a2 = await add('昔涟的特殊关键字旅行', alpha.characterId);
          await api.updateSessionSidebar({ sessionId: a2, pinned: true });
          const b1 = await add('芽衣的日常对话', beta.characterId);
          const archived = await add('芽衣的归档对话', beta.characterId);
          await api.updateSessionSidebar({ sessionId: archived, archived: true });
          const blank1 = await add('默认空白角色对话', 'builtin:blank');
          const blank2 = await add('未指定角色对话', undefined);
          await add('办公模式的独立对话', unused.characterId, 'work');
          return { a1, a2, b1, archived, blank1, blank2, betaName: beta.name };
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1380, height: 960 }),
      );
      const ws = () => page.locator('.workspace-root:visible');
      await ws().locator('.sidebar-session').waitFor();
      assert.equal(await ws().getByRole('combobox', { name: '按角色筛选会话' }).count(), 0);
      await ws().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      const filter = () => ws().getByRole('combobox', { name: '按角色筛选会话', exact: true });
      await filter().waitFor();
      const ids = () =>
        ws()
          .locator('.sidebar-session')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-session-id')).sort());
      const choose = async (name: string) => {
        await filter().click();
        await page.getByRole('option', { name, exact: true }).click();
      };
      assert.deepEqual(
        await ids(),
        [fixture.a1, fixture.a2, fixture.b1, fixture.blank1, fixture.blank2].sort(),
      );
      await filter().click();
      assert.equal(
        await page.getByRole('option').count(),
        4,
        'only characters used in this mode appear',
      );
      assert.equal(
        await page.getByRole('option', { name: '昔涟', exact: true }).count(),
        1,
        'revisions share one character option',
      );
      await page.getByRole('option', { name: '昔涟', exact: true }).locator('img').waitFor();
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/sidebar-character-options.png') });
      await page.getByRole('option', { name: '昔涟', exact: true }).click();
      assert.deepEqual(await ids(), [fixture.a1, fixture.a2].sort());
      assert.equal(await ws().getByRole('heading', { name: '已置顶', exact: true }).count(), 1);
      const search = ws().getByRole('button', { name: '搜索会话', exact: true });
      const dialog = page.getByRole('dialog', { name: '搜索会话' });
      const input = dialog.getByRole('combobox');
      const results = dialog.getByRole('option');
      await search.click();
      await input.waitFor();
      assert.equal(await results.count(), 2);
      await input.fill('特殊关键字');
      assert.equal(await results.count(), 1);
      assert.equal(await results.locator('mark').first().innerText(), '特殊关键字');
      assert.deepEqual(await ids(), [fixture.a1, fixture.a2].sort(), '搜索时侧栏保持原样');
      await input.fill('芽衣');
      await dialog.getByText('没有匹配的会话', { exact: true }).waitFor();
      await input.press('Enter');
      await dialog.getByRole('button', { name: '清空搜索' }).click();
      assert.equal(await results.count(), 2);
      await input.press('ArrowDown');
      assert.equal(await results.nth(1).getAttribute('aria-selected'), 'true');
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
      assert.equal(await dialog.isVisible(), true, '中文选词不打开会话');
      await input.press('Enter');
      await dialog.waitFor({ state: 'hidden' });
      await ws()
        .locator('.chat-header-title')
        .getByText('昔涟的第一次旅行', { exact: true })
        .waitFor();
      await choose(fixture.betaName);
      assert.deepEqual(await ids(), [fixture.b1]);
      assert.equal(
        await ws()
          .locator('.chat-header-title')
          .getByText('昔涟的第一次旅行', { exact: true })
          .count(),
        1,
        'filter never switches the open conversation',
      );
      await ws().getByRole('button', { name: '查看归档', exact: true }).click();
      assert.deepEqual(await ids(), [fixture.archived]);
      await search.click();
      await results.getByText('芽衣的归档对话', { exact: true }).waitFor();
      assert.equal(await results.count(), 1);
      await input.fill('本地测试回复');
      assert.equal(await results.locator('mark').innerText(), '本地测试回复');
      await results.click();
      await dialog.waitFor({ state: 'hidden' });
      await ws()
        .locator('.chat-header-title')
        .getByText('芽衣的归档对话', { exact: true })
        .waitFor();
      await choose('昔涟');
      await ws().getByText('没有匹配的会话', { exact: true }).waitFor();
      await ws().getByRole('button', { name: '返回会话', exact: true }).click();
      assert.deepEqual(await ids(), [fixture.a1, fixture.a2].sort());
      await choose('无角色');
      assert.deepEqual(await ids(), [fixture.blank1, fixture.blank2].sort());
      await filter().focus();
      await page.keyboard.press('Enter');
      await page.getByRole('option', { name: '全部角色', exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option');
      await page.keyboard.press('Home');
      await page.waitForFunction(() => document.activeElement?.textContent?.includes('全部角色'));
      await page.keyboard.press('Enter');
      await ws().locator('.sidebar-session').nth(4).waitFor();
      assert.equal(
        await ws().locator('.sidebar-session').count(),
        5,
        'keyboard can clear the filter',
      );
      await choose(fixture.betaName);
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1000, height: 800 }),
      );
      const layout = await filter().evaluate((node) => {
        const box = node.getBoundingClientRect(),
          parent = node.closest('.workspace-sidebar')!.getBoundingClientRect();
        return {
          contained: box.left >= parent.left && box.right <= parent.right,
          ellipsis: getComputedStyle(node.querySelector('.sidebar-character-name')!).textOverflow,
          controlsContained: [
            ...node.querySelectorAll('.sidebar-character-count, .ui-select-chevron'),
          ].every((control) => {
            const bounds = control.getBoundingClientRect();
            return bounds.left >= box.left && bounds.right <= box.right;
          }),
          truncated: (() => {
            const name = node.querySelector('.sidebar-character-name')!;
            return name.scrollWidth > name.clientWidth;
          })(),
        };
      });
      assert.deepEqual(layout, {
        contained: true,
        ellipsis: 'ellipsis',
        controlsContained: true,
        truncated: true,
      });
      await filter().click();
      await page.screenshot({ path: resolve('artifacts/sidebar-character-narrow.png') });
      await page.keyboard.press('Escape');
      assert.equal(await filter().evaluate((node) => node === document.activeElement), true);
      await ws().locator('.cy-mode-switch').getByText('Work', { exact: true }).click();
      assert.equal(await ws().getByRole('combobox', { name: '按角色筛选会话' }).count(), 0);
      assert.equal(await ws().locator('.sidebar-session').count(), 1);
      await ws().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      assert.deepEqual(await ids(), [fixture.b1], 'mode switching retains the Chat filter');
      assert.deepEqual(errors, []);
    } catch (error) {
      if (app) {
        const page = await app.firstWindow();
        await page
          .screenshot({ path: resolve('artifacts/sidebar-character-failure.png') })
          .catch(() => {});
      }
      throw error;
    } finally {
      await app?.close();
      await mkdir(resolve('artifacts'), { recursive: true });
      await writeFile(resolve('artifacts/sidebar-character-runtime.log'), logs.join('\n'));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
      assert.ok(basename(profile).startsWith('limea-sidebar-character-'));
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);
