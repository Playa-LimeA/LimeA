import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

async function waitForReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (['failed', 'quitting'].includes(state.phase)) ready.reject(new Error('宿主未就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timeout = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15_000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
  await page.locator('.chat-composer-model-trigger').waitFor();
}

async function position(page: Page) {
  return page.locator('.chat-scroll').evaluate((element) => ({
    top: element.scrollTop,
    height: element.scrollHeight,
    client: element.clientHeight,
    distance: element.scrollHeight - element.clientHeight - element.scrollTop,
  }));
}

async function expectBottom(page: Page) {
  await page.waitForFunction(() => {
    const element = document.querySelector('.chat-scroll')!;
    return element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
  });
}

async function paint(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

async function waitForScrollEnd(page: Page) {
  await page.locator('.chat-scroll').evaluate(
    (element) =>
      new Promise<void>((done) => {
        let previous = element.scrollTop;
        let stable = 0;
        const check = () => {
          stable = Math.abs(element.scrollTop - previous) < 0.5 ? stable + 1 : 0;
          previous = element.scrollTop;
          if (stable >= 5) done();
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );
}

test('输入框焦点与消息流阅读意图的桌面回归', { timeout: 60_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-chat-scroll-'));
  let response: ServerResponse | undefined;
  const received = Promise.withResolvers<void>();
  const server = createServer(async (request, reply) => {
    await Array.fromAsync(request);
    response = reply;
    reply.writeHead(200, { 'content-type': 'text/event-stream' });
    reply.flushHeaders();
    received.resolve();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const frame = (delta: Record<string, string>, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: 'scroll-regression', object: 'chat.completion.chunk', created: 1, model: 'local', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const env = { ...process.env, LIMEA_DISABLE_SANDBOX_SETUP: '1', LIMEA_USER_DATA_DIR: profile };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  let app;
  const errors: string[] = [];
  try {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await waitForReady(page);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1360, height: 900 }),
    );
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        const offeringId = channel.defaultOfferingId;
        await window.limea.saveModelSettings({
          name: '滚动回归',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 8192 } }],
          apiKey: 'local-scroll-test-only',
          baseURL,
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    await page.reload();
    await waitForReady(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
    );
    const collapse = page.getByRole('button', { name: '收起右侧栏', exact: true });
    if (await collapse.count()) await collapse.click();
    const input = page.locator('.cy-composer textarea');
    await mkdir(resolve('artifacts'), { recursive: true });

    await t.test('保留上下分层，输入区聚焦不变色或改变投影和尺寸', async () => {
      const shell = page.locator('.cy-composer-shell');
      const sender = page.locator('.cy-composer.ant-sender');
      const before = await shell.boundingBox();
      const neutral = await sender.evaluate((element) => ({
        border: getComputedStyle(element).borderColor,
        shadow: getComputedStyle(element).boxShadow,
      }));
      await input.click();
      await shell.evaluate((element) =>
        Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished),
        ),
      );
      const focus = await sender.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          color: style.borderColor,
          width: style.borderWidth,
          shadow: style.boxShadow,
        };
      });
      assert.equal(focus.color, neutral.border, '聚焦保持中性描边');
      assert.equal(focus.width, '1px');
      assert.notEqual(focus.shadow, 'none', '保留输入区与工具栏之间的分层投影');
      assert.equal(focus.shadow, neutral.shadow, '聚焦不叠加外扩光晕');
      assert.equal(
        await shell.evaluate((element) => getComputedStyle(element, '::after').content),
        'none',
      );
      assert.deepEqual(await shell.boundingBox(), before);
      await shell.screenshot({ path: resolve('artifacts/composer-no-focus-highlight.png') });
      const permission = page.locator(
        '.chat-composer-select[data-permission-mode] [role="combobox"]',
      );
      await permission.hover();
      await permission.focus();
      await shell.evaluate((element) =>
        Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished),
        ),
      );
      assert.equal(await sender.evaluate((element) => element.matches(':focus-within')), false);
      assert.equal(
        await sender.evaluate((element) => getComputedStyle(element).borderColor),
        neutral.border,
      );
    });

    await input.fill('生成持续输出以检查阅读位置');
    await input.press('Enter');
    await received.promise;
    response!.write(frame({ role: 'assistant' }));
    let sequence = 0;
    const append = async (count: number) => {
      const marker = `滚动段落 ${++sequence}`;
      response!.write(
        frame({
          content: Array.from(
            { length: count },
            (_, index) => `\n\n${marker} 第 ${index + 1} 行，持续输出保持阅读位置。`,
          ).join(''),
        }),
      );
      await page.waitForFunction(
        (text) => document.querySelector('.chat-scroll')?.textContent?.includes(text),
        marker,
      );
      await paint(page);
    };

    await t.test('流式增长、异步行增高、缩小和视口缩放均持续贴底', async () => {
      await append(40);
      await expectBottom(page);
      assert.ok((await position(page)).top > 300);
      for (let index = 0; index < 4; index++) {
        await append(3);
        await expectBottom(page);
      }
      const before = await position(page);
      // 模拟图片解码或详情异步完成，只改变真实行高，不触发下一条模型消息。
      await page
        .locator('.chat-message-row')
        .last()
        .evaluate((row) => {
          const block = document.createElement('div');
          block.id = 'async-layout-probe';
          block.style.height = '320px';
          row.appendChild(block);
        });
      await page.waitForFunction(
        (height) => document.querySelector('.chat-scroll')!.scrollHeight >= height + 318,
        before.height,
      );
      await expectBottom(page);
      await page.locator('#async-layout-probe').evaluate((element) => element.remove());
      await page.waitForFunction(
        (height) => document.querySelector('.chat-scroll')!.scrollHeight <= height + 2,
        before.height,
      );
      await expectBottom(page);
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setBounds({ height: 720 }),
      );
      await paint(page);
      await expectBottom(page);
    });

    await t.test('小幅上翻立即暂停，新内容提示与平滑返回恢复跟随', async () => {
      await page.locator('.chat-scroll').hover();
      const initial = await position(page);
      await page.mouse.wheel(0, -24);
      await page.waitForFunction(
        (top) => document.querySelector('.chat-scroll')!.scrollTop < top - 10,
        initial.top,
      );
      const reading = await position(page);
      await page.getByRole('button', { name: '回到最新', exact: true }).waitFor();
      await append(8);
      assert.ok(
        Math.abs((await position(page)).top - reading.top) <= 2,
        '上翻不足旧阈值也不能被新内容拉回',
      );
      const back = page.getByRole('button', { name: '有新内容', exact: true });
      await back.waitFor();
      await page.screenshot({ path: resolve('artifacts/chat-scroll-new-content.png') });
      await back.click();
      await expectBottom(page);
      await page.locator('.chat-scroll-latest').waitFor({ state: 'hidden' });
      await append(3);
      await expectBottom(page);
      // 内层可滚动内容先消费滚轮，不暂停主列表。
      await page
        .locator('.chat-message-row')
        .last()
        .evaluate((row) => {
          const nested = document.createElement('div');
          nested.id = 'nested-scroll-probe';
          nested.style.cssText = 'height:100px;overflow:auto';
          nested.innerHTML = '<div style="height:400px">内层阅读内容</div>';
          row.appendChild(nested);
          nested.scrollTop = 200;
        });
      await paint(page);
      await expectBottom(page);
      await page.locator('#nested-scroll-probe').hover();
      await page.mouse.wheel(0, -24);
      await page.waitForFunction(
        () => document.querySelector('#nested-scroll-probe')!.scrollTop < 190,
      );
      await append(2);
      await expectBottom(page);
      assert.equal(await page.locator('.chat-scroll-latest').count(), 0);
      await page.locator('#nested-scroll-probe').evaluate((element) => element.remove());
      await paint(page);
      await expectBottom(page);
    });

    await t.test('键盘上翻暂停、回底可中断、减弱动态效果与手动触底恢复', async () => {
      const scroll = page.locator('.chat-scroll');
      await scroll.focus();
      await scroll.press('PageUp');
      await page.locator('.chat-scroll-latest').waitFor();
      await waitForScrollEnd(page);
      const reading = await position(page);
      await append(4);
      assert.ok(Math.abs((await position(page)).top - reading.top) <= 2);
      await scroll.evaluate((element) => {
        element.scrollTop = 100;
      });
      await waitForScrollEnd(page);
      await page.locator('.chat-scroll-latest').click();
      await page.waitForFunction(() => {
        const element = document.querySelector('.chat-scroll')!;
        return (
          element.scrollTop > 110 &&
          element.scrollHeight - element.clientHeight - element.scrollTop > 200
        );
      });
      await scroll.hover();
      await page.mouse.wheel(0, -120);
      await waitForScrollEnd(page);
      const interrupted = await position(page);
      assert.ok(interrupted.distance > 100, '主动上翻能够中断回底动画');
      await append(2);
      assert.ok(Math.abs((await position(page)).top - interrupted.top) <= 2);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.locator('.chat-scroll-latest').click();
      await expectBottom(page);
      await scroll.evaluate((element) => {
        element.scrollTop -= 160;
      });
      await page.locator('.chat-scroll-latest').waitFor();
      await append(2);
      assert.ok((await position(page)).distance >= 160);
      await scroll.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await page.locator('.chat-scroll-latest').waitFor({ state: 'hidden' });
      await append(2);
      await expectBottom(page);
    });

    response!.end(frame({}, 'stop') + 'data: [DONE]\n\n');
    await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    response?.end();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-chat-scroll-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
