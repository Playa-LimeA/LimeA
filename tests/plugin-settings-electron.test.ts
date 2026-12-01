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
  '管理页独立插件设置：加载重试、命令保存、键盘、清理与受控资源',
  { timeout: 60000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-plugin-settings-'));
    const directory = join(root, 'plugin');
    await mkdir(directory);
    const id = 'fixture.settings';
    await writeFile(
      join(directory, 'limea.plugin.json'),
      JSON.stringify({
        id,
        name: '独立设置夹具',
        version: '1.0.0',
        apiVersion: 7,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        settings: 'settings.mjs',
      }),
    );
    await writeFile(
      join(directory, 'backend.mjs'),
      `export function apply(ctx) { let value = '初始值'; ctx.commands.register('read', () => value); ctx.commands.register('save', (input) => value = input); }`,
    );
    await writeFile(
      join(directory, 'settings.mjs'),
      `export async function mount(root, ctx) {
    const data = document.documentElement.dataset;
    data.settingsMounts = String(Number(data.settingsMounts || 0) + 1);
    if (data.settingsMounts === '1') {
      const target = document.createElement('span');
      root.append(target);
      ctx.controls.mount(target, { type: 'button', label: '待清理的控件', onPress() {} });
      ctx.controls.mount(target, { type: 'icon', name: 'search' });
      throw Error('fixture-first-load');
    }
    data.settingsContext = Object.keys(ctx).sort().join(',');
    ctx.signal.addEventListener('abort', () => data.settingsAborts = String(Number(data.settingsAborts || 0) + 1));
    root.innerHTML = '<label>选项<input aria-label="插件选项"></label><button>保存选项</button><output></output>';
    if (!ctx.controls.icons.includes('search')) throw Error('missing-host-icons');
    const iconSlot = document.createElement('span'); root.append(iconSlot);
    for (const [target, config] of [[document.body, {type:'icon',name:'search'}], [iconSlot, {type:'icon',name:'__proto__'}], [iconSlot, {type:'icon',name:'search',size:NaN}]]) {
      let rejected = false;
      try { ctx.controls.mount(target, config); } catch { rejected = true; }
      if (!rejected) throw Error('invalid-icon-mount-accepted');
    }
    const icon = ctx.controls.mount(iconSlot, {type:'icon',name:'search',label:'宿主搜索图标'});
    icon.update({type:'icon',name:'file-text',size:20,label:'宿主文档图标'});
    root.querySelector('input').value = await ctx.command('read');
    root.querySelector('button').onclick = async () => root.querySelector('output').textContent = await ctx.command('save', root.querySelector('input').value);
    return () => { data.settingsCleanups = String(Number(data.settingsCleanups || 0) + 1); root.replaceChildren(); };
  }`,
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
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'warning') console.log(message.text());
      });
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
      await app.evaluate(({ dialog, BrowserWindow }, directory) => {
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1000, height: 800 });
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
      }, directory);
      await page.evaluate(async (id) => {
        await window.limea.importPlugin();
        await window.limea.setPluginEnabled({ pluginId: id, enabled: true });
      }, id);
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      const card = page.locator('.plugin-manager-card').filter({ hasText: '独立设置夹具' });
      const opener = card.getByRole('button', { name: '设置', exact: true });
      await opener.click();
      const dialog = page.getByRole('dialog', { name: '独立设置夹具 · 设置' });
      await dialog.getByRole('alert').waitFor();
      await dialog.getByRole('button', { name: '重新加载' }).click();
      const field = dialog.getByRole('textbox', { name: '插件选项' });
      await field.waitFor();
      assert.equal(await field.inputValue(), '初始值');
      assert.equal(
        await dialog.locator('[data-plugin-settings-control="button"]').count(),
        0,
        'failed mounts must release host controls before retry',
      );
      const hostIcon = dialog.getByRole('img', { name: '宿主文档图标' });
      await hostIcon.waitFor();
      assert.equal(await hostIcon.getAttribute('width'), '20');
      assert.equal(await dialog.locator('[data-plugin-settings-control="icon"]').count(), 1);
      await dialog.locator('[data-slot="dialog-close"]').focus();
      await page.keyboard.press('Tab');
      assert.ok(
        await field.evaluate((el) => (el.getRootNode() as ShadowRoot).activeElement === el),
        'Tab must enter the plugin settings from the host close button',
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.settingsContext),
        'command,controls,language,resourceBase,signal',
      );
      await field.fill('保存后的值');
      await field.focus();
      await page.keyboard.press('Tab');
      assert.ok(
        await dialog
          .getByRole('button', { name: '保存选项' })
          .evaluate(
            (el) =>
              el.getRootNode() instanceof ShadowRoot &&
              (el.getRootNode() as ShadowRoot).activeElement === el,
          ),
      );
      await page.keyboard.press('Shift+Tab');
      assert.ok(
        await field.evaluate((el) => (el.getRootNode() as ShadowRoot).activeElement === el),
      );
      await dialog.getByRole('button', { name: '保存选项' }).click();
      await dialog.locator('output').filter({ hasText: '保存后的值' }).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-plugin-settings-control]').count(), 0);
      await page.waitForFunction(() => document.documentElement.dataset.settingsCleanups === '1');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.settingsAborts), '1');
      assert.ok(await opener.evaluate((el) => document.activeElement === el));
      await opener.click();
      await field.waitFor();
      assert.equal(await field.inputValue(), '保存后的值');
      const urls = await page.evaluate(async () => {
        const plugin = (await window.limea.getPluginSettings()).plugins.find(
          (p) => p.id === 'fixture.settings',
        )!;
        const base = plugin.settingsPanel!.resourceBase;
        return {
          base,
          statuses: await Promise.all(
            ['settings.mjs', 'backend.mjs', 'unknown.mjs'].map(
              async (file) => (await fetch(base + file)).status,
            ),
          ),
        };
      });
      assert.deepEqual(urls.statuses, [200, 403, 403]);
      await page.keyboard.press('Escape');
      await card.getByRole('switch').click();
      await card.getByText('已停用', { exact: true }).waitFor();
      assert.ok(await opener.isDisabled());
      assert.equal(
        await page.evaluate(async (url) => (await fetch(url)).status, urls.base + 'settings.mjs'),
        403,
      );
      assert.equal(
        (await page.evaluate(() => window.limea.listSessions({}))).items.length,
        0,
        'settings must not create conversations',
      );
      const viewMode = await page.evaluate(async () => {
        const settings = await window.limea.setPluginViewMode({ viewMode: 'list' });
        return settings.viewMode;
      });
      assert.equal(viewMode, 'list');
      await assert.rejects(
        page.evaluate(() => window.limea.setPluginViewMode({ viewMode: 'bad' as never })),
      );
      assert.deepEqual(errors, []);
    } catch (error) {
      if (app) {
        const page = await app.firstWindow();
        console.log(
          await page.evaluate(() => ({
            data: { ...document.documentElement.dataset },
            text: document.body.innerText.slice(-1200),
          })),
        );
        await page.screenshot({ path: resolve('artifacts/plugin-settings-failure.png') });
      }
      throw error;
    } finally {
      await app?.close();
      assert.ok(relative(tmpdir(), root).startsWith('limea-plugin-settings-'));
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
