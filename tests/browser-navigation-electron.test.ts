import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { openSessionBrowser, stubBrowserSearch } from './fixtures/open-session-browser.ts';

declare const window: Window & { limea: DesktopApi };

async function readUntil<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 2000;
  let value = await read();
  while (!matches(value) && Date.now() < deadline) {
    await setTimeout(16);
    value = await read();
  }
  return value;
}

test(
  'sidebar navigation stays interruptible, opens links in session tabs and uses the full preview',
  { timeout: 60000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-browser-navigation-'));
    const db = await openDatabase({
      databasePath: join(profile, 'storage/limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    db.store.createSession({
      sessionId: 'navigation',
      title: '浏览器导航验证',
      conversationMode: 'work',
    });
    db.store.beginRun({
      sessionId: 'navigation',
      runId: 'seed',
      requestKey: 'seed',
      inputMessageId: 'seed-user',
      outputMessageId: 'seed-answer',
      content: '查看浏览器状态',
    });
    db.store.finishRun({
      runId: 'seed',
      revision: 1,
      content: '浏览器状态测试',
      status: 'completed',
    });
    await db.close();
    let slowRequests = 0;
    let unapprovedRequests = 0;
    const server = createServer((req, res) => {
      if (req.url === '/unapproved') unapprovedRequests++;
      if (req.url === '/slow') {
        slowRequests++;
        return;
      }
      if (req.url === '/broken') {
        req.socket.destroy();
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        `<html><title>${req.url === '/child' ? '新标签内容' : '链接测试'}</title><body style="margin:24px;background:#edf6f3;font:20px sans-serif"><h1>${req.url === '/child' ? '新标签内容' : '链接测试'}</h1><a target="_blank" href="/child">打开新标签</a><p>侧边栏实时网页预览</p></body></html>`,
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const packagedExecutable = process.env.LIMEA_TEST_EXECUTABLE;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_MODEL_HTTP_DEBUG: '0',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const artifacts = resolve(
      'artifacts',
      packagedExecutable ? 'browser-navigation-packaged' : 'browser-navigation',
    );
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    try {
      app = await electron.launch({
        executablePath:
          packagedExecutable ?? (createRequire(import.meta.url)('electron') as string),
        args: packagedExecutable
          ? [`--user-data-dir=${profile}`, `--disk-cache-dir=${join(profile, 'cache')}`]
          : [resolve('.')],
        env,
      });
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(packagedExecutable));
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
      const page = await app.firstWindow();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (error) => errors.push(error.message));
      await stubBrowserSearch(app);
      await page.locator('[data-session-id="navigation"]').click();
      const panel = await openSessionBrowser(page);
      const address = panel.getByRole('textbox', { name: '网页地址' });
      const home = panel.getByRole('tab', { name: 'Bing 首页', exact: true });
      await home.waitFor();
      assert.equal(await panel.locator('.browser-tab').count(), 1);
      assert.equal(await address.inputValue(), 'https://www.bing.com/');
      assert.equal(await address.getAttribute('placeholder'), '搜索或输入网址');
      await address.fill('今天的 AI 新闻 & C++');
      await address.press('Enter');
      await panel.getByRole('tab', { name: 'Bing 搜索结果' }).waitFor();
      await address.fill('github.com');
      await address.press('Enter');
      await panel.getByRole('tab', { name: '域名直达' }).waitFor();
      await address.fill('file:///local.txt');
      await address.press('Enter');
      await panel.getByRole('alert').filter({ hasText: '请检查网址' }).waitFor();
      await address.press('Escape');
      assert.equal(await address.inputValue(), 'https://github.com/');
      await panel.getByRole('button', { name: '关闭网页', exact: true }).click();
      await panel.locator('.browser-tab').waitFor({ state: 'detached' });
      await page.waitForTimeout(1100);
      assert.equal(await panel.locator('.browser-tab').count(), 0);
      await panel.getByRole('button', { name: '新建网页', exact: true }).click();
      await home.waitFor();
      await address.fill(`${origin.replace('http://', '')}/slow`);
      await address.press('Enter');
      await panel.getByRole('button', { name: '停止加载', exact: true }).waitFor();
      assert.equal(
        await panel.getByRole('button', { name: '关闭网页', exact: true }).isEnabled(),
        true,
      );
      assert.equal(await address.isEnabled(), true);
      await panel.locator('.browser-tab [aria-label="页面加载中。"] ').waitFor();
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({ path: join(artifacts, 'loading.png') });
      await panel.getByRole('button', { name: '停止加载', exact: true }).click();
      await panel.getByRole('button', { name: '打开网址', exact: true }).waitFor();
      assert.equal(await panel.locator('.browser-tab').count(), 1);
      assert.ok(slowRequests > 0);

      // A second slow navigation must not prevent creating another page or closing this one.
      await address.fill(`${origin}/slow`);
      await address.press('Enter');
      await panel.getByRole('button', { name: '停止加载', exact: true }).waitFor();
      await panel.getByRole('button', { name: '新建网页', exact: true }).click();
      await panel.locator('.browser-tab').nth(1).waitFor();
      await panel
        .locator('.browser-tab')
        .first()
        .getByRole('button', { name: '关闭网页', exact: true })
        .click();
      await page.waitForFunction(
        () => document.querySelectorAll('.workspace-root:not([hidden]) .browser-tab').length === 1,
      );
      await address.fill(`${origin}/parent`);
      await address.press('Enter');
      const parent = panel.getByRole('tab', { name: '链接测试', exact: true });
      await parent.waitFor();
      const parentUrl = `${origin}/parent`;
      const childUrl = `${origin}/child`;
      const zoom = panel.getByRole('combobox', { name: '网页缩放' });
      const readZoom = (url: string) =>
        app!.evaluate(async ({ webContents }, url) => {
          const contents = webContents
            .getAllWebContents()
            .find((contents) => contents.getURL() === url)!;
          const viewport = (await contents.executeJavaScript(
            '({ width: innerWidth, scrollWidth: document.scrollingElement.scrollWidth })',
          )) as { width: number; scrollWidth: number };
          return { id: contents.id, factor: contents.getZoomFactor(), ...viewport };
        }, url);
      const waitForZoom = async (url: string, factor: number, width: number) => {
        const actual = await readUntil(
          () => readZoom(url),
          (value) => Math.abs(value.factor - factor) < 0.001 && Math.abs(value.width - width) <= 2,
        );
        assert.ok(Math.abs(actual.factor - factor) < 0.001, `expected page zoom ${factor}`);
        assert.ok(Math.abs(actual.width - width) <= 2, `expected a CSS viewport near ${width}px`);
        return actual;
      };
      const surfaceWidth = await panel
        .locator('.browser-surface')
        .evaluate((element) => Math.round(element.getBoundingClientRect().width));
      const initialZoom = await waitForZoom(parentUrl, 1, surfaceWidth);
      assert.equal(await zoom.inputValue(), '100');
      // Set a fixed pixel width after measuring the pane so the fixture overflows at 100% on any display.
      await app.evaluate(
        async ({ webContents }, { url, minWidth }) => {
          const contents = webContents
            .getAllWebContents()
            .find((contents) => contents.getURL() === url)!;
          await contents.executeJavaScript(`document.body.style.minWidth = '${minWidth}px'`);
        },
        { url: parentUrl, minWidth: Math.ceil(initialZoom.width * 1.4) },
      );
      const overflowing = await readZoom(parentUrl);
      assert.ok(overflowing.scrollWidth > overflowing.width);
      await zoom.selectOption('50');
      const shrunk = await waitForZoom(parentUrl, 0.5, initialZoom.width * 2);
      assert.equal(shrunk.id, initialZoom.id);
      assert.ok(shrunk.scrollWidth <= shrunk.width, 'the wide page should fit at 50%');
      await app.evaluate(async ({ webContents }, url) => {
        const contents = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
        await contents.executeJavaScript('document.querySelector("a").click(); true', true);
      }, parentUrl);
      const child = panel.getByRole('tab', { name: '新标签内容', exact: true });
      await child.waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector(
            '.workspace-root:not([hidden]) .browser-panel [role="tab"][aria-selected="true"]',
          )?.textContent === '新标签内容',
      );
      assert.equal(await child.getAttribute('aria-selected'), 'true');
      assert.equal(await address.inputValue(), childUrl);
      await waitForZoom(childUrl, 1, surfaceWidth);
      assert.equal(await zoom.inputValue(), '100', 'the new same-origin tab should start at 100%');
      const records = await page.evaluate(() =>
        window.limea.browserRequest({ action: 'list', sessionId: 'navigation' }),
      );
      assert.equal(records.pages?.length, 2);
      assert.ok(
        records.pages?.every((p) => p.sessionId === 'navigation' && p.profileId === 'shared'),
      );
      await parent.click();
      assert.equal(
        await zoom.inputValue(),
        '50',
        'returning to the original tab should show its zoom',
      );
      assert.equal((await waitForZoom(parentUrl, 0.5, initialZoom.width * 2)).id, initialZoom.id);
      await zoom.selectOption('100');
      const restoredZoom = await waitForZoom(parentUrl, 1, initialZoom.width);
      assert.equal(restoredZoom.id, initialZoom.id);
      assert.ok(restoredZoom.scrollWidth > restoredZoom.width);
      await zoom.locator('option[value="100"]:checked').waitFor({ state: 'attached' });
      await page.getByRole('button', { name: '收起右侧栏', exact: true }).click();
      await page.getByRole('button', { name: '打开会话状态', exact: true }).click();
      const statusPanel = page.locator('#session-status-panel');
      await statusPanel.getByText('未接管', { exact: true }).waitFor();
      assert.equal(await statusPanel.getByText('LimeA 本地预览', { exact: true }).count(), 0);
      await page.screenshot({ path: join(artifacts, 'status-panel.png') });
      await statusPanel.getByRole('button').filter({ hasText: '新标签内容' }).click();
      await page.waitForFunction(
        (url) =>
          document.querySelector(
            '.workspace-root:not([hidden]) .browser-panel [role="tab"][aria-selected="true"]',
          )?.textContent === '新标签内容' &&
          document.querySelector<HTMLInputElement>(
            '.workspace-root:not([hidden]) .browser-panel input',
          )?.value === url,
        `${origin}/child`,
      );
      assert.equal(await address.inputValue(), `${origin}/child`);
      assert.equal(await panel.isVisible(), true);
      assert.equal(
        await panel.getByText('切换侧栏不会中断后台浏览。手动操作前请点击接管。').count(),
        0,
      );
      const bottomGap = await panel.evaluate((element) => {
        const panel = element.getBoundingClientRect();
        const surface = element.querySelector('.browser-surface')!.getBoundingClientRect();
        return panel.bottom - surface.bottom;
      });
      assert.ok(Math.abs(bottomGap) <= 1, 'page preview should reach the bottom');
      const guest = page.locator('#limea-browser-webviews > [data-limea-browser-guest-active]');
      await guest.waitFor({ state: 'visible' });
      const anchorBounds = await panel.locator('.browser-surface').boundingBox();
      assert.ok(anchorBounds);
      assert.deepEqual(await guest.boundingBox(), anchorBounds);
      assert.equal(await guest.evaluate((wrapper) => wrapper.shadowRoot === null), true);
      const getGuestId = () =>
        app!.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((contents) => contents.getType() === 'webview' && contents.getURL() === url)
              ?.id,
          childUrl,
        );
      const shownId = await getGuestId();
      assert.ok(shownId);
      const denied = await app.evaluate(async ({ BrowserWindow }, url) => {
        const owner = BrowserWindow.getAllWindows()[0]!.webContents;
        const attachment = Promise.withResolvers<boolean>();
        const listener = (
          event: Electron.Event,
          _preferences: Electron.WebPreferences,
          params: Record<string, string>,
        ) => {
          if (params.src === url) attachment.resolve(event.defaultPrevented);
        };
        owner.on('will-attach-webview', listener);
        const timeout = globalThis.setTimeout(() => attachment.resolve(false), 2000);
        try {
          await owner.executeJavaScript(`{
            const tag = document.createElement('webview');
            tag.id = 'unexpected-guest';
            tag.setAttribute('src', ${JSON.stringify(url)});
            document.body.append(tag);
          }`);
          return await attachment.promise;
        } finally {
          globalThis.clearTimeout(timeout);
          owner.off('will-attach-webview', listener);
          await owner.executeJavaScript("document.getElementById('unexpected-guest')?.remove()");
        }
      }, `${origin}/unapproved`);
      assert.equal(denied, true, 'the application must reject unregistered WebView attachment');
      assert.equal(unapprovedRequests, 0);
      const divider = page.locator(
        '.workspace-root:visible .workspace-content-layout > .workspace-separator',
      );
      const dividerBox = await divider.boundingBox();
      assert.ok(dividerBox);
      const x = dividerBox.x + dividerBox.width / 2;
      const y = dividerBox.y + dividerBox.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      try {
        await page.mouse.move(x - 70, y, { steps: 20 });
        const during = await readUntil(
          () => guest.boundingBox(),
          (box) => box !== null && box.x < anchorBounds.x - 25,
        );
        assert.ok(during && during.x < anchorBounds.x - 25);
        assert.ok(
          Math.abs(during.x - (await panel.locator('.browser-surface').boundingBox())!.x) <= 1,
        );
        await page.mouse.move(x + 70, y, { steps: 30 });
        const reversed = await readUntil(
          () => guest.boundingBox(),
          (box) => box !== null && box.x > anchorBounds.x + 25,
        );
        assert.ok(reversed && reversed.x > anchorBounds.x + 25);
      } finally {
        await page.mouse.up();
      }
      assert.equal(await getGuestId(), shownId);
      // Capture the complete desktop window.
      const screenshot = await app.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
        const target = BrowserWindow.getAllWindows()[0]!;
        const sources = await desktopCapturer.getSources({
          types: ['window'],
          thumbnailSize: { width: 2000, height: 1400 },
        });
        const source = sources.find((source) => source.id === target.getMediaSourceId());
        if (!source || source.thumbnail.isEmpty()) throw Error('native window capture unavailable');
        return source.thumbnail.toPNG().toString('base64');
      });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(artifacts, 'new-tab.png'), Buffer.from(screenshot, 'base64'));
      await address.fill(`${origin}/broken`);
      await address.press('Enter');
      await panel.getByRole('alert').filter({ hasText: '网页加载失败' }).waitFor();
      await panel
        .locator('.browser-tab')
        .last()
        .getByRole('button', { name: '关闭网页', exact: true })
        .click();
      await child.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const boundary = relative(tmpdir(), profile);
      assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
