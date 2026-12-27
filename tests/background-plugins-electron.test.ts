import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };

test('背景接口9：就绪激活、原生隐藏通知、停用清理与重新挂载', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-background9-'));
  const plugin = join(root, 'plugin');
  await mkdir(plugin);
  await writeFile(
    join(plugin, 'limea.plugin.json'),
    JSON.stringify({
      id: 'fixture.background',
      name: '背景夹具',
      version: '1.0.0',
      apiVersion: 9,
      hostVersion: '>=0.1.0 <1',
      entry: 'backend.mjs',
      background: 'background.mjs',
      settings: 'settings.mjs',
    }),
  );
  await writeFile(
    join(plugin, 'backend.mjs'),
    `export function apply(ctx) { ctx.commands.register('ping', () => 'pong'); }`,
  );
  await writeFile(
    join(plugin, 'settings.mjs'),
    `export function mount(node) { node.textContent = '背景设置夹具'; }`,
  );
  await writeFile(
    join(plugin, 'background.mjs'),
    `export async function mount(node, ctx) {
    const data = document.documentElement.dataset;
    data.backgroundMounted = 'true';
    delete data.backgroundCleaned;
    ctx.setAppearance(null);
    data.backgroundReply = await ctx.command('ping');
    ctx.onVisibilityChange(visible => { data.nativeBackgroundVisible = String(visible); });
    node.innerHTML = '<div data-test-background style="position:absolute;inset:0;background:white"></div>';
    ctx.setAppearance({ glass: true, opacity: -1, blur: 1000, shellDim: 0.35 });
    return () => { data.backgroundCleaned = String(ctx.signal.aborted); node.replaceChildren(); };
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
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
    env,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.limea));
    await page.evaluate(() => window.limea.getPluginSettings());
    const originalBackground = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--background'),
    );
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, plugin);
    await page.evaluate(async () => {
      await window.limea.importPlugin();
      await window.limea.setPluginEnabled({ pluginId: 'fixture.background', enabled: true });
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.backgroundReply === 'pong');
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-wallpaper-blur'),
      ),
      '24px',
    );
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-wallpaper-opacity'),
      ),
      '50%',
    );
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-wallpaper-shell-dim'),
      ),
      '0.35',
    );
    // Bright media exposes uncovered strips. The titlebar and all insets must
    // share the darker frame, while nested content keeps the lighter material.
    const assertWindowMaterial = async (contentSelector?: string) => {
      if (contentSelector) await page.locator(contentSelector).first().waitFor();
      const content = contentSelector
        ? await page.locator(contentSelector).first().boundingBox()
        : null;
      if (contentSelector) assert.ok(content, `${contentSelector} must be visible`);
      const { data: pixels, info } = await sharp(await page.screenshot({ scale: 'css' }))
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => pixels[(y * info.width + x) * info.channels];
      const frameSamples = [
        pixel(Math.floor(info.width * 0.33), 12),
        pixel(Math.floor(info.width * 0.65), info.height - 2),
        pixel(info.width - 2, Math.floor(info.height * 0.5)),
        pixel(4, Math.floor(info.height * 0.5)),
      ];
      const paneSamples = [pixel(info.width - 30, info.height - 30)];
      // Sample inside the page's padding too: a transparent outer shell can
      // still hide an opaque full-height settings page underneath.
      if (content) {
        paneSamples.push(
          pixel(Math.floor(content.x + 8), Math.floor(content.y + content.height / 2)),
        );
      }
      assert.ok(
        Math.max(...frameSamples) - Math.min(...frameSamples) <= 18,
        `inconsistent frame material: ${frameSamples}`,
      );
      assert.ok(
        Math.max(...paneSamples) - Math.min(...paneSamples) <= 18,
        `opaque nested content (${contentSelector ?? 'window'}): ${paneSamples}`,
      );
      assert.ok(
        Math.min(...paneSamples) - Math.max(...frameSamples) >= 20,
        `frame must be darker without shading the workspace: ${frameSamples}; ${paneSamples}`,
      );
      assert.ok(
        Math.max(...frameSamples) < 200,
        'white wallpaper must be tinted even at the window edge',
      );
    };
    await assertWindowMaterial('.workspace-root:visible .workspace-chat');
    await page.evaluate(() => window.limea.toggleMaximizeWindow());
    await page.waitForFunction(async () => (await window.limea.getWindowState()).isMaximized);
    await assertWindowMaterial();
    await page.locator('.workspace-root:visible .app-titlebar-brand button').click();
    await page
      .locator('.workspace-root:visible .workspace-layout[data-sidebar-collapsed="true"]')
      .waitFor();
    await assertWindowMaterial();
    await page.locator('.workspace-root:visible .app-titlebar-brand button').click();
    await page.evaluate(() => window.limea.toggleMaximizeWindow());
    assert.equal(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--background'),
      ),
      originalBackground,
      'wallpaper must not make global semantic background transparent',
    );
    assert.equal(
      await page
        .locator('.workspace-root:visible .app-titlebar')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
      'drag',
    );
    assert.equal(
      await page
        .locator('.workspace-root:visible .workspace-chat')
        .first()
        .evaluate((el) => getComputedStyle(el).backdropFilter),
      'none',
      'content panes must not apply a second blur',
    );
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize());
    await page.waitForFunction(
      () => document.documentElement.dataset.nativeBackgroundVisible === 'false',
      null,
      { polling: 100 },
    );
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());
    await page.waitForFunction(
      () => document.documentElement.dataset.nativeBackgroundVisible === 'true',
    );
    await page.locator('.workspace-root:visible .sidebar-settings').click();
    for (const name of ['常规', '外观', '插件']) {
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name, exact: true })
        .click();
      await assertWindowMaterial('.workspace-root:visible .settings-page:visible');
    }
    const card = page.locator('.plugin-manager-card').filter({ hasText: '背景夹具' });
    await card.getByRole('button', { name: '设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '背景夹具 · 设置' });
    await dialog.getByText('背景设置夹具', { exact: true }).waitFor();
    assert.equal(
      await dialog.evaluate((el) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3];
      }),
      255,
      'dialogs must keep an opaque background over the wallpaper',
    );
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await card.getByRole('switch').click();
    await page.waitForFunction(() => document.documentElement.dataset.backgroundCleaned === 'true');
    assert.equal(await page.locator('[data-test-background]').count(), 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.backgroundActive),
      undefined,
    );
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-wallpaper-shell-dim'),
      ),
      '',
      'disabling a background must clear the frame shading',
    );
    await card.getByRole('switch').click();
    await page.locator('[data-test-background]').waitFor({ state: 'attached' });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.backgroundActive),
      'wallpaper',
    );

    // 手账主题只暂停背景插槽，不能停用插件或改写壁纸设置。
    const appearance = page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '外观', exact: true });
    await appearance.click();
    const scheme = page.getByRole('combobox', { name: '明暗主题' });
    await scheme.click();
    await page.getByRole('option', { name: '手账', exact: true }).click();
    await page.waitForFunction(
      async () =>
        document.documentElement.dataset.backgroundCleaned === 'true' &&
        (await window.limea.getAppearanceSettings()).colorScheme === 'scrapbook',
    );
    assert.equal(await page.locator('[data-test-background]').count(), 0);
    assert.equal(
      await page.locator('html[data-background-active],html[data-background-glass]').count(),
      0,
    );
    assert.deepEqual(
      await page.evaluate(() =>
        ['opacity', 'blur', 'shell-dim'].map((property) =>
          document.documentElement.style.getPropertyValue(`--ui-wallpaper-${property}`),
        ),
      ),
      ['', '', ''],
    );
    await page.reload();
    await page.locator('html[data-scrapbook]').waitFor();
    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await appearance.click();
    assert.equal(
      await page.evaluate(
        async () =>
          (await window.limea.getPluginSettings()).plugins.find(
            (item) => item.id === 'fixture.background',
          )?.enabled,
      ),
      true,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.backgroundMounted),
      undefined,
      '重载手账主题时不应短暂启动壁纸',
    );
    await scheme.click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    await page
      .locator('html[data-background-active="wallpaper"] [data-test-background]')
      .waitFor({ state: 'attached' });
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-wallpaper-shell-dim'),
      ),
      '0.35',
    );
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
