import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '外部面板安装、模式入口、二进制资源、暂停、重启存档和停用清理',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-plugin-panels-'));
    const plugin = join(root, 'plugin');
    await mkdir(plugin);
    const id = 'fixture.panel';
    await writeFile(
      join(plugin, 'limea.plugin.json'),
      JSON.stringify({
        id,
        name: '面板夹具',
        version: '1.0.0',
        apiVersion: 5,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        panels: [
          {
            id: `${id}.game`,
            name: '外部小游戏',
            entry: 'panel.mjs',
            icon: 'icon.png',
            placement: 'miniGame',
            modes: ['chat', 'work'],
          },
        ],
        resources: ['asset.glb'],
        permissions: ['fs:plugin-data'],
      }),
    );
    await writeFile(join(plugin, 'asset.glb'), new Uint8Array([1, 2, 3, 4]));
    await writeFile(
      join(plugin, 'icon.png'),
      await readFile(resolve('tests/fixtures/test-image.png')),
    );
    await writeFile(
      join(plugin, 'backend.mjs'),
      `
    export async function apply(ctx) {
      const db = await ctx.storage.openDatabase({ name: 'state', migrations: [{ id: '1000_initial', sql: 'CREATE TABLE IF NOT EXISTS counter (key TEXT PRIMARY KEY, value INTEGER);' }] });
      ctx.commands.register('read', async () => (await db.get("SELECT value FROM counter WHERE key='count'"))?.value ?? 0);
      ctx.commands.register('increment', async () => { await db.run("INSERT INTO counter VALUES ('count',1) ON CONFLICT(key) DO UPDATE SET value=value+1"); return (await db.get("SELECT value FROM counter WHERE key='count'")).value; });
    }
  `,
    );
    await writeFile(
      join(plugin, 'panel.mjs'),
      `
    export async function mount(container, ctx) {
      const resource = await fetch(new URL('asset.glb', ctx.resourceBase));
      if (!resource.ok || resource.headers.get('content-type') !== 'model/gltf-binary' || (await resource.arrayBuffer()).byteLength !== 4) throw new Error('resource-denied');
      const button = document.createElement('button'); button.textContent = '执行插件动作';
      const output = document.createElement('output'); output.textContent = String(await ctx.command('read'));
      const visible = document.createElement('span'); visible.className='fixture-visible';
      const character = document.createElement('span'); character.className='fixture-character';
      character.dataset.mount = crypto.randomUUID();
      const refreshCharacter = () => { character.textContent = ctx.characterName ?? '未选择角色'; };
      refreshCharacter();
      const timer = setInterval(refreshCharacter, 50);
      ctx.onVisibilityChange(value => { visible.textContent=String(value); });
      button.onclick = async () => { output.textContent=String(await ctx.command('increment')); };
      container.append(button,output,visible,character);
      return () => { clearInterval(timer); button.remove(); output.remove(); visible.remove(); character.remove(); };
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
    const launch = async () => {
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
      return page;
    };
    try {
      let page = await launch();
      await app!.evaluate(({ dialog }, directory) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
      }, plugin);
      await page.evaluate(async () => {
        await window.limea.importPlugin();
      });
      assert.equal(
        (await page.evaluate(() => window.limea.getPluginSettings())).plugins[0]!.panels?.length,
        0,
      );
      const inactiveResources = async () =>
        page.evaluate(async () => {
          const icon = (await window.limea.getPluginSettings()).plugins[0]!.iconUrl!;
          return Promise.all(
            [
              icon,
              new URL('panel.mjs', icon).href,
              new URL('__data__/current.json', icon).href,
            ].map(async (url) => (await fetch(url)).status),
          );
        });
      assert.deepEqual(await inactiveResources(), [200, 403, 403], '停用时只可读取图标');
      await page.evaluate(async (pluginId) => {
        await window.limea.setPluginEnabled({ pluginId, enabled: true });
        await window.limea.characterLibrary({ type: 'create', name: '陪玩角色甲' });
        await window.limea.characterLibrary({ type: 'create', name: '陪玩角色乙' });
      }, id);
      await page.reload();
      const workspace = () => page.locator('.workspace-root:visible');
      await workspace().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      await workspace().locator('.cy-sidebar-toggle[data-side=right]').click();
      await workspace().getByRole('button', { name: '小游戏', exact: true }).click();
      await workspace().getByRole('button', { name: '外部小游戏', exact: true }).click();
      const character = workspace().locator('.fixture-character');
      await character.filter({ hasText: /^未选择角色$/ }).waitFor();
      const mountId = await character.getAttribute('data-mount');
      for (const name of ['陪玩角色甲', '陪玩角色乙']) {
        const cards = workspace().locator('.conversation-character-picker .character-tile');
        const index = await cards.evaluateAll(
          (elements, name) => elements.findIndex((element) => element.textContent?.includes(name)),
          name,
        );
        assert.ok(index >= 0);
        await workspace().locator('.character-tile[aria-pressed=true]').press('Home');
        for (let step = 0; step < index; step++) await page.keyboard.press('ArrowRight');
        await character.filter({ hasText: name }).waitFor();
        assert.equal(
          await character.getAttribute('data-mount'),
          mountId,
          '换角色只更新姓名，不重建游戏实例',
        );
      }
      assert.equal(
        await workspace()
          .locator('.plugin-launcher')
          .evaluate((node) => Math.abs(node.clientWidth - node.parentElement!.clientWidth) <= 1),
        true,
      );
      await workspace().getByRole('button', { name: '执行插件动作' }).click();
      await workspace().locator('output').filter({ hasText: /^1$/ }).waitFor();
      assert.equal(await workspace().locator('.fixture-visible').textContent(), 'true');
      await workspace().getByRole('button', { name: '返回列表', exact: true }).click();
      assert.equal(await page.locator('.fixture-visible').textContent(), 'false');
      await workspace().getByRole('button', { name: '外部小游戏', exact: true }).click();
      assert.equal(await workspace().locator('output').textContent(), '1');
      await workspace().locator('.cy-mode-switch').getByText('Work', { exact: true }).click();
      assert.equal(
        await workspace().getByRole('button', { name: '小游戏', exact: true }).count(),
        0,
      );
      assert.equal(await page.locator('.fixture-visible').textContent(), 'false');
      await workspace().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      await workspace().getByRole('button', { name: '管理插件', exact: true }).click();
      const settings = page.locator('.settings-page:visible');
      await settings.getByRole('button', { name: '导入插件', exact: true }).click();
      await settings.getByRole('alert').filter({ hasText: '插件标识已存在' }).waitFor();
      const manifestPath = join(plugin, 'limea.plugin.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { version: string };
      manifest.version = '1.1.0';
      await writeFile(manifestPath, JSON.stringify(manifest));
      await settings.getByRole('button', { name: /更多操作/ }).click();
      await page.getByRole('button', { name: '从目录升级', exact: true }).click();
      await settings.getByText('v1.1.0', { exact: true }).waitFor();
      await page.waitForFunction(
        async () =>
          (await window.limea.getPluginSettings()).plugins[0]?.status === 'pending-restart',
      );
      assert.deepEqual(await inactiveResources(), [200, 403, 403], '待重启时只可读取新安装包图标');
      await app!.close();
      app = undefined;
      page = await launch();
      await page.reload();
      await page.waitForFunction(
        async (pluginId) => {
          try {
            await window.limea.pluginCommand({ pluginId, method: 'read' });
            return true;
          } catch {
            return false;
          }
        },
        id,
        { timeout: 30000 },
      );
      await workspace().locator('.cy-mode-switch').getByText('Chat', { exact: true }).click();
      if (
        (await workspace()
          .locator('.workspace-content-layout')
          .getAttribute('data-details-collapsed')) === 'true'
      )
        await workspace().locator('.cy-sidebar-toggle[data-side=right]').click();
      const panelEntry = workspace().getByRole('button', { name: '外部小游戏', exact: true });
      if (!(await panelEntry.isVisible())) {
        await workspace().getByRole('button', { name: '小游戏', exact: true }).click();
      }
      await panelEntry.click({ timeout: 30000 });
      await workspace().getByRole('button', { name: '执行插件动作' }).waitFor();
      assert.equal(await workspace().locator('output').textContent(), '1');
      await workspace().getByRole('button', { name: '管理插件', exact: true }).click();
      await workspace()
        .getByRole('switch', { name: /面板夹具/ })
        .click();
      await page.waitForFunction(
        () =>
          !document.querySelector('.plugin-workspace-surface')?.shadowRoot?.querySelector('output'),
      );
      assert.equal(
        (await page.evaluate(() => window.limea.getPluginSettings())).plugins[0]!.panels?.length,
        0,
      );
      assert.deepEqual(await inactiveResources(), [200, 403, 403]);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
