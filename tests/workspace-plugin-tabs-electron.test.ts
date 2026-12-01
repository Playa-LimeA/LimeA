import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { WorkspacePanelContext } from '@limea/plugin-api/browser';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi; __tabContexts: WorkspacePanelContext[] };

test(
  '纯面板插件注册右侧标签：入口打开、重复打开去重、切走隐藏、停用后清理',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-plugin-tabs-'));
    const plugin = join(root, 'plugin');
    await mkdir(plugin);
    const id = 'fixture.tabs';
    await writeFile(
      join(plugin, 'limea.plugin.json'),
      JSON.stringify({
        id,
        name: '标签夹具',
        version: '1.0.0',
        apiVersion: 13,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        permissions: ['character:avatar', 'character:town-state'],
        panels: [
          {
            id: `${id}.notes`,
            name: '笔记标签',
            entry: 'panel.mjs',
            icon: 'icon.png',
            placement: 'tab',
            modes: ['work', 'chat'],
          },
        ],
      }),
    );
    await writeFile(
      join(plugin, 'icon.png'),
      await readFile(resolve('tests/fixtures/test-image.png')),
    );
    await writeFile(join(plugin, 'backend.mjs'), 'export function apply() {}\n');
    await writeFile(
      join(plugin, 'panel.mjs'),
      `
    export function mount(container, ctx) {
      (window.__tabContexts ??= []).push(ctx);
      const marker = document.createElement('span'); marker.className = 'fixture-tab-mount';
      marker.textContent = crypto.randomUUID();
      const visible = document.createElement('span'); visible.className = 'fixture-tab-visible';
      ctx.onVisibilityChange((value) => { visible.textContent = String(value); });
      container.append(marker, visible);
      return () => { marker.remove(); visible.remove(); };
    }
  `,
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(root, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
        env,
      });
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
      await app.evaluate(({ dialog }, directory) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
      }, plugin);
      await page.evaluate(async (pluginId) => {
        await window.limea.importPlugin();
        await window.limea.setPluginEnabled({ pluginId, enabled: true });
      }, id);
      await page.reload();

      const workspace = () => page.locator('.workspace-root:visible');
      await workspace().locator('.cy-mode-switch').getByText('Work', { exact: true }).click();
      if (
        (await workspace()
          .locator('.workspace-content-layout')
          .getAttribute('data-details-collapsed')) === 'true'
      )
        await workspace().locator('.cy-sidebar-toggle[data-side=right]').click();

      const tabs = workspace().getByRole('tab', { name: '笔记标签', exact: true });
      await workspace()
        .locator('.details-launcher')
        .getByRole('button', { name: '笔记标签', exact: true })
        .click();
      await tabs.waitFor();
      const mount = workspace().locator('.fixture-tab-mount');
      const visible = workspace().locator('.fixture-tab-visible');
      await visible.filter({ hasText: /^true$/ }).waitFor();
      const mountId = await mount.textContent();

      // 加号菜单重复打开只激活已有标签，不重建实例。
      const openFromMenu = async (name: string) => {
        await workspace().getByRole('button', { name: '添加工作区标签', exact: true }).click();
        await page
          .locator('.workspace-tab-menu')
          .getByRole('button', { name, exact: true })
          .click();
      };
      await openFromMenu('文件');
      await visible.filter({ hasText: /^false$/ }).waitFor({ state: 'attached' });
      assert.equal(
        await page.evaluate(() =>
          window.__tabContexts.at(-1)!.insertPrompt!({ label: '试卷', content: '隐藏时禁止' }),
        ),
        false,
      );
      await openFromMenu('笔记标签');
      await visible.filter({ hasText: /^true$/ }).waitFor();
      assert.equal(await tabs.count(), 1);
      assert.equal(await mount.textContent(), mountId, '重复打开不重建插件实例');

      assert.equal(
        await page.evaluate(() =>
          window.__tabContexts.at(-1)!.insertPrompt!({ label: '试卷', content: '可见面板提示' }),
        ),
        true,
      );
      await workspace().locator('.plugin-prompt-label').waitFor();
      assert.equal(
        await page.evaluate(() =>
          window.__tabContexts.at(-1)!.insertPrompt!({ label: '试卷', content: 'x'.repeat(6001) }),
        ),
        false,
      );
      const oldContext = await page.evaluate(() => window.__tabContexts.length - 1);
      await workspace()
        .getByRole('button', { name: /新建会话/ })
        .click();
      await page.waitForFunction((index) => window.__tabContexts.length > index + 1, oldContext);
      assert.equal(
        await page.evaluate(
          (index) =>
            window.__tabContexts[index]!.insertPrompt!({
              label: '试卷',
              content: '旧草稿不能插入新草稿',
            }),
          oldContext,
        ),
        false,
      );
      assert.equal(await workspace().locator('.plugin-prompt-label').count(), 0);
      // Learn 模式不在插件 modes 中，入口不出现。
      await workspace().locator('.cy-mode-switch').getByText('Learn', { exact: true }).click();
      assert.equal(
        await workspace().getByRole('button', { name: '笔记标签', exact: true }).count(),
        0,
      );
      assert.equal(
        await page.evaluate(() =>
          window.__tabContexts.at(-1)!.insertPrompt!({ label: '试卷', content: '切换模式后禁止' }),
        ),
        false,
      );
      await workspace().locator('.cy-mode-switch').getByText('Work', { exact: true }).click();

      await workspace().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      if (
        (await workspace()
          .locator('.workspace-content-layout')
          .getAttribute('data-details-collapsed')) === 'true'
      )
        await workspace().locator('.cy-sidebar-toggle[data-side=right]').click();
      const chatEntry = workspace().locator('.details-launcher').getByRole('button', {
        name: '笔记标签',
        exact: true,
      });
      if (await chatEntry.isVisible()) await chatEntry.click();
      else await openFromMenu('笔记标签');
      await visible.filter({ hasText: /^true$/ }).waitFor();
      assert.equal(
        await page.evaluate(() => window.__tabContexts.at(-1)?.onCharacterChange === undefined),
        true,
        '其他插件声明相同权限也不会收到角色快照接口',
      );

      // 在设置中停用插件后，标签移出且实例被清理。
      await workspace().locator('.sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      await page
        .locator('.plugin-management-page:visible')
        .getByRole('switch', { name: /标签夹具/ })
        .click();
      await page.waitForFunction(
        async () => (await window.limea.getPluginSettings()).plugins[0]?.enabled === false,
      );
      await page.waitForFunction(
        () =>
          ![...document.querySelectorAll('.plugin-workspace-surface')].some((host) =>
            host.shadowRoot?.querySelector('.fixture-tab-mount'),
          ),
      );
      assert.equal(await page.getByRole('tab', { name: '笔记标签', exact: true }).count(), 0);
      assert.equal(
        await page.evaluate(() =>
          window.__tabContexts.at(-1)!.insertPrompt!({ label: '试卷', content: '卸载后禁止' }),
        ),
        false,
      );
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
