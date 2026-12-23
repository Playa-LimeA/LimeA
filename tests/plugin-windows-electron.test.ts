import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };
test(
  '插件系统窗口：真实点击、键盘、单实例、托盘、隔离、独立关闭和更新撤销',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-plugin-windows-'));
    const directory = join(root, 'plugin');
    const pluginId = 'fixture.player';
    const manifest = {
      id: pluginId,
      name: '独立窗口夹具',
      version: '1.0.0',
      apiVersion: 18,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      settings: 'open.mjs',
      page: { entry: 'open.mjs', description: 'Window fixture' },
      panels: [
        {
          id: pluginId + '.panel',
          name: '启动器标签',
          entry: 'open.mjs',
          placement: 'tab',
          modes: ['work'],
        },
      ],
      resources: ['data.json'],
      windows: [
        {
          id: pluginId + '.player',
          title: '播放主窗',
          entry: 'player.mjs',
          width: 540,
          height: 360,
        },
        {
          id: pluginId + '.list',
          title: '播放清单',
          entry: 'list.mjs',
          width: 420,
          height: 360,
          resizable: false,
        },
      ],
    };
    await mkdir(directory);
    const write = () => writeFile(join(directory, 'limea.plugin.json'), JSON.stringify(manifest));
    await write();
    await writeFile(
      join(directory, 'backend.mjs'),
      `export function apply(ctx){
        let n=0;
        ctx.commands.register('count',()=>++n);
        ctx.windowHost.registerCommand('fixture.player.player','private',()=> 'allowed');
      }`,
    );
    await writeFile(
      join(directory, 'open.mjs'),
      `export function mount(root,ctx){
 const button=document.createElement('button');button.textContent='插件打开主窗';root.append(button);
 button.onclick=async()=>{try{button.dataset.result=await ctx.windows.open('fixture.player.player')}catch(error){button.dataset.result=error.code}};
 }`,
    );
    await writeFile(join(directory, 'data.json'), '{"ok":true}');
    const content = `export async function mount(root,ctx){
  document.title='Overridden';
  root.dataset.identity=crypto.randomUUID();
  root.dataset.name=ctx.windowId;
  ctx.onVisibilityChange(visible=>root.dataset.visible=String(visible));
  root.innerHTML='<button>计数</button><output></output><button>本窗关闭</button>';
  root.querySelector('button').onclick=async()=>root.querySelector('output').textContent=await ctx.command('count');
  root.lastElementChild.onclick=()=>ctx.close();
  root.dataset.private=await ctx.command('private').catch(()=> 'denied');
  root.dataset.data=String((await (await fetch(ctx.resourceBase+'data.json')).json()).ok);
 }`;
    await writeFile(join(directory, 'player.mjs'), content);
    await writeFile(join(directory, 'list.mjs'), content);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(root, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
        env,
      });
      const main = await app.firstWindow();
      main.setDefaultTimeout(10000);
      app.on('window', (page) =>
        page.on('pageerror', (error) => console.error('window:', error.message)),
      );
      await main.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await main.waitForFunction(async () => {
        try {
          await window.limea.getPluginSettings();
          return true;
        } catch {
          return false;
        }
      });
      await app.evaluate(({ dialog, BrowserWindow }, directory) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
        BrowserWindow.getAllWindows()[0]!.focus();
      }, directory);
      const focusMain = () =>
        app!.evaluate(({ BrowserWindow }) => {
          const host = BrowserWindow.getAllWindows().find(
            (w) => !w.webContents.getURL().startsWith('limea-plugin-window:'),
          )!;
          host.show();
          host.focus();
        });
      const publicView = await main.evaluate(async (pluginId) => {
        await window.limea.importPlugin();
        return (await window.limea.setPluginEnabled({ pluginId, enabled: true })).plugins.find(
          (p) => p.id === pluginId,
        )!.windows!;
      }, pluginId);
      assert.equal(publicView.items.length, 2);
      await assert.rejects(
        main.evaluate(
          (pluginId) => window.limea.pluginCommand({ pluginId, method: 'private' }),
          pluginId,
        ),
      );
      assert.equal('entry' in publicView.items[0]!, false);
      assert.deepEqual(
        await main.evaluate(
          ({ pluginId, view }) =>
            window.limea.openPluginWindow({
              pluginId,
              activationId: view.activationId!,
              windowId: view.items[0]!.id,
              language: 'zh-CN',
              theme: 'dark',
            }),
          { pluginId, view: publicView },
        ),
        { ok: false, code: 'gesture-required' },
      );
      await main.reload();
      const workspace = main.locator('.workspace-root:visible');
      await workspace.locator('.cy-mode-switch').getByText('Work', { exact: true }).click();
      if (
        (await workspace
          .locator('.workspace-content-layout')
          .getAttribute('data-details-collapsed')) === 'true'
      )
        await workspace.locator('.cy-sidebar-toggle[data-side=right]').click();
      await workspace
        .locator('.details-launcher')
        .getByRole('button', { name: '启动器标签' })
        .click();
      const open = main.getByRole('button', { name: '插件打开主窗' }).last();
      await open.evaluate((button) => (button as HTMLButtonElement).click());
      await main.locator('[data-result="gesture-required"]').waitFor();
      const opened = app.waitForEvent('window', { timeout: 10000 });
      await open.click();
      const player = await opened;
      player.setDefaultTimeout(8000);
      const marker = player.locator('#app[data-visible="true"][data-data="true"]');
      const identity = await marker.getAttribute('data-identity');
      assert.ok(identity);
      assert.equal(await marker.getAttribute('data-private'), 'allowed');
      assert.equal(await player.evaluate(() => typeof window.limea), 'undefined');
      assert.equal(await player.evaluate(() => typeof process), 'undefined');
      assert.equal(await player.evaluate(() => window.open('about:blank') === null), true);
      assert.equal(
        await player
          .evaluate(async () =>
            Promise.all(
              ['backend.mjs', 'list.mjs', '__data__/current.json', 'open.mjs'].map(
                async (path) => (await fetch('/plugin/' + path)).status,
              ),
            ),
          )
          .then((values) => values.every((v) => v === 403)),
        true,
      );
      await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(
          (w) => !w.webContents.getURL().startsWith('limea-plugin-window:'),
        )!;
        main.close();
      });
      await player.getByText('计数').click();
      await player.locator('output').filter({ hasText: '1' }).waitFor();
      await focusMain();
      await workspace.locator('.sidebar-settings').click();
      await main
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      const card = main.locator('.plugin-manager-card').filter({ hasText: manifest.name });
      await card.getByRole('button', { name: '打开窗口' }).click();
      await main.getByRole('button', { name: '播放主窗', exact: true }).press('Enter');
      await player.waitForFunction(() => document.hasFocus());
      assert.equal(await marker.getAttribute('data-identity'), identity);
      await focusMain();
      await main.getByRole('button', { name: '列表视图' }).click();
      const row = main.locator('.plugin-manager-row').filter({ hasText: manifest.name });
      await row.getByRole('button', { name: '打开窗口' }).click();
      const listOpened = app.waitForEvent('window', { timeout: 10000 });
      await main.getByRole('button', { name: '播放清单', exact: true }).click();
      const list = await listOpened;
      list.setDefaultTimeout(8000);
      await list.getByText('计数').click();
      await list.locator('output').filter({ hasText: '2' }).waitFor();
      assert.equal(await list.locator('#app').getAttribute('data-private'), 'denied');
      assert.equal(
        await app.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter(
              (w) => w.getTitle().includes('播放清单') && !w.isResizable(),
            ).length,
        ),
        1,
      );
      const listClosed = list.waitForEvent('close');
      await list.getByText('本窗关闭').click();
      await listClosed;
      assert.ok(!player.isClosed());
      await focusMain();
      await row.getByRole('button', { name: '设置', exact: true }).click();
      const settings = main.locator('.plugin-settings-dialog');
      await settings.getByText('插件打开主窗').click();
      await settings.locator('[data-result="focused"]').waitFor();
      await focusMain();
      await main.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      await row.locator('.plugin-manager-open-title').click();
      const detail = main.locator('.plugin-detail-content');
      await detail.getByText('插件打开主窗').click();
      await detail.locator('[data-result="focused"]').waitFor();
      await focusMain();
      const gone = player.waitForEvent('close');
      manifest.version = '1.0.1';
      await write();
      await main.evaluate((id) => window.limea.importPlugin(id), pluginId);
      await gone;
      assert.equal(app.windows().length, 1);
    } finally {
      await app?.close();
      assert.ok(relative(tmpdir(), root).startsWith('limea-plugin-windows-'));
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);
