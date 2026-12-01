import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

type MenuProbeHost = typeof globalThis & {
  menuProbe?: { requests: number; menu?: Electron.Menu; restore: () => Promise<void> };
};

const reply = '前缀 只复制这里 后缀\n\n[右键链接](https://example.com)';

test(
  '输入框与附件：原生右键复制和粘贴，选择与拖放，发送、预览、排队和重启恢复',
  { timeout: 180000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-attachments-'));
    const files = join(directory, 'files');
    await mkdir(files);
    const poster = join(files, 'poster.png');
    await writeFile(
      poster,
      await sharp({ create: { width: 64, height: 32, channels: 3, background: '#1d6b3a' } })
        .png()
        .toBuffer(),
    );
    const received: string[] = [];
    const gates: PromiseWithResolvers<void>[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      if (body.includes('长任务')) {
        const gate = Promise.withResolvers<void>();
        gates.push(gate);
        await gate.promise;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('chat-completions', { chunks: [reply] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(directory, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const launch = () =>
      electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
    const waitFor = async (page: Page, predicate: (arg: string) => unknown, arg = '') => {
      for (let i = 0; i < 300; i++) {
        if (await page.evaluate(predicate, arg).catch(() => false)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('Timed out: ' + predicate.toString());
    };
    const until = async (check: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 300 && !(await check()); i++)
        await new Promise((r) => setTimeout(r, 100));
      assert.ok(await check());
    };
    let app: ElectronApplication | undefined;
    try {
      app = await launch();
      let page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      await page.locator('.cy-composer textarea').waitFor();
      await waitFor(page, async () => (await window.limea.listModelServices()).length > 0);
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Attachment fixture',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'fixture-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      let composer = page.locator('.cy-composer textarea');
      await composer.waitFor();

      const current = app;
      await current.evaluate(async ({ BrowserWindow, clipboard, ClipboardItem, Menu }) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        const popup = Menu.prototype.popup;
        const snapshot =
          process.platform === 'darwin'
            ? undefined
            : await Promise.all(
                (await clipboard.read()).map(async (item) => {
                  const formats = await Promise.all(
                    item.types.map(async (type) => [type, await item.getType(type)] as const),
                  );
                  return new ClipboardItem(Object.fromEntries(formats));
                }),
              );
        const probe: NonNullable<MenuProbeHost['menuProbe']> = {
          requests: 0,
          async restore() {
            webContents.off('context-menu', countRequests);
            Menu.prototype.popup = popup;
            if (snapshot?.length) await clipboard.write(snapshot);
            else if (snapshot) clipboard.clear();
          },
        };
        function countRequests() {
          probe.requests += 1;
        }
        (globalThis as MenuProbeHost).menuProbe = probe;
        webContents.on('context-menu', countRequests);
        Menu.prototype.popup = function (this: Electron.Menu) {
          probe.menu = this;
        };
      });
      const readMenu = () =>
        current.evaluate(() =>
          (globalThis as MenuProbeHost).menuProbe!.menu?.items.map(({ role, enabled }) => ({
            role,
            enabled,
          })),
        );
      const readRequests = () =>
        current.evaluate(() => (globalThis as MenuProbeHost).menuProbe!.requests);
      const resetMenu = () =>
        current.evaluate(() => {
          delete (globalThis as MenuProbeHost).menuProbe!.menu;
        });
      const clickRole = (role: string) =>
        current.evaluate(({ BrowserWindow }, role) => {
          const window = BrowserWindow.getAllWindows()[0];
          const item = (globalThis as MenuProbeHost).menuProbe!.menu?.items.find(
            (item) => item.role === role && item.enabled,
          );
          if (!item) throw new Error(`找不到可用的菜单项 ${role}`);
          item.click({}, window, window.webContents);
        }, role);
      const openComposerMenu = async () => {
        await resetMenu();
        await composer.click({ button: 'right' });
        await until(async () => Boolean(await readMenu()));
      };

      await openComposerMenu();
      const inputMenu = await readMenu();
      assert.deepEqual(inputMenu?.map(({ role }) => role).filter(Boolean), [
        'cut',
        'copy',
        'paste',
        'selectall',
      ]);
      assert.equal(inputMenu?.find(({ role }) => role === 'copy')?.enabled, false);
      if (process.platform !== 'darwin') {
        await current.evaluate(({ clipboard }) => clipboard.writeText('右键粘贴文字'));
        await openComposerMenu();
        await clickRole('paste');
        await until(async () => (await composer.inputValue()) === '右键粘贴文字');
        await composer.fill('');
        await current.evaluate(({ clipboard, ClipboardItem, nativeImage }, path) => {
          const png = nativeImage.createFromPath(path).toPNG();
          const image = new Blob([new Uint8Array(png)], { type: 'image/png' });
          return clipboard.write([new ClipboardItem({ 'image/png': image })]);
        }, poster);
        await openComposerMenu();
        await clickRole('paste');
        const pastedImage = page.locator('.composer-attachment[data-status="ready"]');
        await pastedImage.waitFor();
        await pastedImage.locator('.composer-attachment__remove').click();
      }

      // 选择框：路径只在主进程内读取。
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, poster);
      await page.getByRole('button', { name: '添加到输入框', exact: true }).click();
      await page.getByRole('menuitem', { name: '上传附件', exact: true }).click();
      await page
        .locator('.composer-attachment[data-status="ready"]', { hasText: 'poster.png' })
        .waitFor();
      // 拖放：页面只能读取真实给出的文件字节。
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File(['预算：三万八千元'], 'notes.md', { type: 'text/markdown' }));
        const target = document.querySelector('.cy-composer-shell')!;
        target.dispatchEvent(
          new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      });
      await page
        .locator('.composer-attachment[data-status="ready"]', { hasText: 'notes.md' })
        .waitFor();
      // 粘贴二进制：显示具体原因，可移除。
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([0, 1, 2])], 'blob.bin'));
        document
          .querySelector('.cy-composer textarea')!
          .dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
          );
      });
      const failed = page.locator('.composer-attachment[data-status="error"]');
      await failed.waitFor();
      assert.match(await failed.innerText(), /仅支持图片和 UTF-8 文本/);
      await failed.locator('.composer-attachment__remove').click();

      // 只带附件、不写正文也能发送。
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await until(() => received.length === 1);
      assert.match(received[0]!, /data:image\//, '视觉模型收到图片像素');
      assert.match(received[0]!, /预算：三万八千元/);
      assert.doesNotMatch(received[0]!, /attachmentImage/);
      const sentAttachment = page.locator('.message-attachments .composer-attachment', {
        hasText: 'notes.md',
      });
      await sentAttachment.waitFor();
      assert.equal(
        await sentAttachment.evaluate((element) => getComputedStyle(element).color),
        await page.locator('html').evaluate((element) => getComputedStyle(element).color),
      );
      assert.equal(await page.locator('.composer-attachments .composer-attachment').count(), 0);

      const responseText = page.getByText('前缀 只复制这里 后缀', { exact: true });
      await responseText.scrollIntoViewIfNeeded();
      const point = await responseText.evaluate((paragraph) => {
        const text = paragraph.firstChild!;
        const range = document.createRange();
        range.setStart(text, '前缀 '.length);
        range.setEnd(text, '前缀 只复制这里'.length);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      await resetMenu();
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await until(async () => Boolean(await readMenu()));
      assert.deepEqual(await readMenu(), [{ role: 'copy', enabled: true }]);
      if (process.platform !== 'darwin') {
        await clickRole('copy');
        await until(
          async () =>
            (await current.evaluate(({ clipboard }) => clipboard.readText())) === '只复制这里',
        );
      }

      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await resetMenu();
      const requests = await readRequests();
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await until(async () => (await readRequests()) > requests);
      assert.equal(await readMenu(), undefined);

      const beforeLink = await readRequests();
      await page.getByRole('link', { name: '右键链接' }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '复制链接' }).waitFor();
      assert.equal(await readRequests(), beforeLink);
      assert.equal(await readMenu(), undefined);
      await page.keyboard.press('Escape');
      await current.evaluate(async () => {
        const host = globalThis as MenuProbeHost;
        await host.menuProbe?.restore();
        delete host.menuProbe;
      });

      // 预览已发送消息里的图片快照。
      await page
        .locator('.message-attachments .composer-attachment__main', { hasText: 'poster.png' })
        .click();
      const image = page.locator('.attachment-preview-dialog__image');
      await image.waitFor();
      await waitFor(page, () => {
        const img = document.querySelector<HTMLImageElement>('.attachment-preview-dialog__image');
        return Boolean(img?.complete && img.naturalWidth === 64);
      });
      await page.keyboard.press('Escape');

      // 运行中带附件发送：进入队列，没有引导按钮；放行后派发并带上附件。
      await composer.fill('长任务');
      await composer.press('Enter');
      await until(() => received.length === 2 && gates.length === 1);
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File(['排队附件内容'], 'queued.txt', { type: 'text/plain' }));
        document
          .querySelector('.cy-composer-shell')!
          .dispatchEvent(
            new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
      });
      await page
        .locator('.composer-attachment[data-status="ready"]', { hasText: 'queued.txt' })
        .waitFor();
      await composer.fill('之后再看');
      await composer.press('Enter');
      const item = page
        .getByLabel('排队消息', { exact: true })
        .getByRole('listitem')
        .filter({ hasText: '之后再看' });
      await item.waitFor();
      await item.locator('.composer-attachment', { hasText: 'queued.txt' }).waitFor();
      assert.equal(await item.getByRole('button', { name: '引导' }).count(), 0);
      gates.shift()!.resolve();
      await until(() => received.length === 3);
      assert.match(received[2]!, /排队附件内容/);

      // 重启后，已发送消息的附件仍在。
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      composer = page.locator('.cy-composer textarea');
      await composer.waitFor();
      await page.locator('.sidebar-session-item [data-session-id]').first().click();
      await page
        .locator('.message-attachments .composer-attachment', { hasText: 'poster.png' })
        .waitFor();
      await page
        .locator('.message-attachments .composer-attachment', { hasText: 'queued.txt' })
        .waitFor();
    } finally {
      for (const gate of gates) gate.resolve();
      await app?.evaluate(() => (globalThis as MenuProbeHost).menuProbe?.restore()).catch(() => {});
      await app?.close().catch(() => {});
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
