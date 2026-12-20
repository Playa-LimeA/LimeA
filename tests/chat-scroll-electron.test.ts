import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron, type CDPSession, type Page } from 'playwright';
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
  let received = Promise.withResolvers<void>();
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
  const env = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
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

    await t.test('编辑器和工具栏的共享边框稳定，键盘可聚焦权限控件', async () => {
      const shell = page.locator('.cy-composer-shell');
      const box = shell.locator('.chat-composer-box');
      const sender = page.locator('.cy-composer.ant-sender');
      const toolbar = box.getByRole('group', { name: '输入工具栏', exact: true });
      const permission = toolbar.getByRole('combobox', { name: /^权限:/ });
      const send = await toolbar.getByRole('button', { name: '发送', exact: true }).boundingBox();
      assert.ok(send && send.width === send.height, '发送按钮保持等宽高');
      await input.evaluate((element) => element.blur());
      const before = await shell.boundingBox();
      assert.ok(before);
      const neutralBorder = await box.evaluate((element) => getComputedStyle(element).borderColor);
      await input.click();
      const focus = await box.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          color: style.borderColor,
          width: style.borderWidth,
          shadow: style.boxShadow,
        };
      });
      assert.equal(focus.color, neutralBorder, '聚焦时共享边框颜色保持不变');
      assert.equal(focus.width, '1px');
      assert.equal(focus.shadow, 'none');
      assert.deepEqual(
        await sender.evaluate((element) => {
          const style = getComputedStyle(element);
          return [style.borderWidth, style.boxShadow];
        }),
        ['0px', 'none'],
      );
      assert.deepEqual(await shell.boundingBox(), before);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(
        await permission.evaluate(
          (element) => element === document.activeElement && element.matches(':focus-visible'),
        ),
        true,
      );
      assert.equal(
        await permission.evaluate((element) => getComputedStyle(element).outlineStyle),
        'none',
      );
      assert.deepEqual(await shell.boundingBox(), before);
      await shell.screenshot({ path: resolve('artifacts/composer-toolbar-focus.png') });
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

    const currentSession = page.locator('.sidebar-session[aria-current="page"]').first();
    const sessionId = (await currentSession.getAttribute('data-session-id'))!;
    const unreadDot = currentSession.locator('.sidebar-unread-dot');
    const storedUnread = async () => {
      const sessions = await page.evaluate(() => window.limea.listSessions());
      return sessions.items.find((session) => session.sessionId === sessionId)?.isUnread;
    };
    await t.test('当前对话收到回复后持续显示为已读', async () => {
      await page.waitForFunction(async () => {
        const api: DesktopApi = window.limea;
        return (
          (await api.getWindowState()).isVisible === true && !document.hidden && document.hasFocus()
        );
      });
      const unreadProbe = await page.evaluateHandle(() => {
        let appeared = false;
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (
                node instanceof Element &&
                (node.matches('.sidebar-unread-dot') || node.querySelector('.sidebar-unread-dot'))
              )
                appeared = true;
            }
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return {
          stop: () => {
            observer.disconnect();
            return appeared;
          },
        };
      });
      response!.end(frame({}, 'stop') + 'data: [DONE]\n\n');
      await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      // 侧栏不再显示消息预览，改为等会话列表摘要写入最新回复，确认列表已刷新。
      await page.waitForFunction(
        async (id) =>
          (await window.limea.listSessions()).items
            .find((session) => session.sessionId === id)
            ?.preview.includes('滚动段落') === true,
        sessionId,
      );
      assert.equal(await unreadProbe.evaluate((probe) => probe.stop()), false);
      await unreadProbe.dispose();
      assert.equal(await unreadDot.count(), 0);
      assert.equal(await storedUnread(), false);
    });

    await t.test('在定时任务页收到回复时保留未读，回到对话后清除', async () => {
      received = Promise.withResolvers<void>();
      await input.fill('切出对话后继续回复');
      await input.press('Enter');
      await received.promise;
      await page.getByRole('button', { name: '定时任务', exact: true }).click();
      await input.waitFor({ state: 'hidden' });
      response!.end(
        frame({ role: 'assistant' }) +
          frame({ content: '在定时任务页完成的回复。' }) +
          frame({}, 'stop') +
          'data: [DONE]\n\n',
      );
      await unreadDot.waitFor();
      assert.equal(await storedUnread(), true);
      await currentSession.click();
      await page
        .locator('.chat-assistant-content')
        .filter({ hasText: '在定时任务页完成的回复。' })
        .waitFor();
      await unreadDot.waitFor({ state: 'hidden' });
      assert.equal(await storedUnread(), false);
    });

    await t.test('窗口隐藏时收到回复保留未读，重新聚焦后清除', async () => {
      received = Promise.withResolvers<void>();
      await input.fill('隐藏窗口后继续回复');
      await input.press('Enter');
      await received.promise;
      const hiddenEvent = await page.evaluateHandle(() => {
        const api: DesktopApi = window.limea;
        const hidden = Promise.withResolvers<void>();
        const unsubscribe = api.onWindowStateChanged((state) => {
          if (state.isVisible !== false) return;
          unsubscribe();
          hidden.resolve();
        });
        return { hidden: hidden.promise };
      });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide());
      await hiddenEvent.evaluate(({ hidden }) => hidden);
      await hiddenEvent.dispose();
      response!.end(
        frame({ role: 'assistant' }) +
          frame({ content: '窗口隐藏时完成的回复。' }) +
          frame({}, 'stop') +
          'data: [DONE]\n\n',
      );
      await unreadDot.waitFor({ state: 'attached' });
      assert.equal(await storedUnread(), true);
      await app.evaluate(({ BrowserWindow }) => {
        const mainWindow = BrowserWindow.getAllWindows()[0]!;
        mainWindow.show();
        mainWindow.focus();
      });
      await unreadDot.waitFor({ state: 'detached' });
      assert.equal(await storedUnread(), false);
    });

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

function seedRichMarkdownConversation(profileDir: string, turnCount: number): void {
  const db = new DatabaseSync(join(profileDir, 'storage/limea.sqlite'));
  try {
    db.exec('BEGIN');
    const now = Date.now();
    db.prepare(
      'INSERT INTO sessions(session_id,title,created_at,updated_at,next_sequence) VALUES (?,?,?,?,?)',
    ).run('recalc-guard', '样式重算回归测试', now, now, turnCount * 2 + 1);
    const insertRun = db.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES (?,'recalc-guard',?,?,?,'completed',?,?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,'recalc-guard',?,?,?,'complete',1,?,?,?)",
    );
    const insertPart = db.prepare(
      "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES (?,?,?,?,?,'complete',?,?)",
    );
    for (let turn = 0; turn < turnCount; turn++) {
      const userId = `recalc-user:${turn}`;
      const assistantId = `recalc-assistant:${turn}`;
      const runId = `recalc-run:${turn}`;
      const reply = Array.from({ length: 6 }, (_, section) => {
        const paragraph = `第 ${turn + 1} 轮第 ${section + 1} 节：**粗体内容**、*斜体说明* 与 \`inline-code\` 组合校验样式重算边界。`;
        return `### ${section + 1}. 章节 ${turn + 1}-${section + 1}\n\n${paragraph}\n\n${paragraph}\n\n- 列表项甲 \`token\`\n- 列表项乙 **emphasis**`;
      }).join('\n\n');
      insertRun.run(runId, runId, userId, assistantId, now + turn * 10, now + turn * 10 + 5);
      insertMessage.run(
        userId,
        runId,
        turn * 2 + 1,
        'user',
        `第 ${turn + 1} 轮提问`,
        now + turn * 10,
        now + turn * 10,
      );
      insertMessage.run(
        assistantId,
        runId,
        turn * 2 + 2,
        'assistant',
        reply,
        now + turn * 10 + 1,
        now + turn * 10 + 5,
      );
      insertPart.run(
        assistantId,
        `recalc-text:${turn}`,
        0,
        'text',
        reply,
        now + turn * 10 + 1,
        now + turn * 10 + 5,
      );
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

async function measureStyleRecalcElements(
  cdp: CDPSession,
  action: () => Promise<void>,
): Promise<number> {
  const events: Array<{ name?: string; args?: { elementCount?: number } }> = [];
  const onData = ({ value }: { value: unknown }) => {
    if (Array.isArray(value)) {
      events.push(...(value as Array<{ name?: string; args?: { elementCount?: number } }>));
    }
  };
  const completed = Promise.withResolvers<void>();
  const onComplete = () => completed.resolve();
  cdp.on('Tracing.dataCollected', onData);
  cdp.on('Tracing.tracingComplete', onComplete);
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline',
    transferMode: 'ReportEvents',
  });
  try {
    await action();
  } finally {
    await cdp.send('Tracing.end');
    await completed.promise;
    cdp.off('Tracing.dataCollected', onData);
    cdp.off('Tracing.tracingComplete', onComplete);
  }
  let totalElements = 0;
  for (const event of events) {
    if (event.name === 'UpdateLayoutTree') {
      totalElements += event.args?.elementCount ?? 0;
    }
  }
  return totalElements;
}

test('顶部插入和移除空消息行不触发整棵消息列表样式重算', { timeout: 60_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-chat-scroll-recalc-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  let app;
  const errors: string[] = [];
  const launch = async () => {
    const instance = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const page = await instance.firstWindow();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await waitForReady(page);
    await instance.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1536, height: 920 }),
    );
    const collapse = page.getByRole('button', { name: '收起右侧栏', exact: true });
    if (await collapse.count()) await collapse.click();
    return { instance, page };
  };
  try {
    const first = await launch();
    await first.instance.close();

    seedRichMarkdownConversation(profile, 20);

    const second = await launch();
    app = second.instance;
    const page = second.page;

    const sessionRow = page.locator('.sidebar-session').filter({ hasText: '样式重算回归测试' });
    await sessionRow.waitFor();
    await sessionRow.click();

    await page.waitForFunction(
      () => document.querySelectorAll('.chat-virtual-space .chat-message-row').length >= 2,
    );
    await page.evaluate(() => {
      const scroll = document.querySelector('.chat-scroll')!;
      scroll.scrollTop = Math.floor((scroll.scrollHeight - scroll.clientHeight) * 0.5);
    });
    await paint(page);
    await paint(page);

    const mounted = await page.evaluate(() => {
      const space = document.querySelector('.chat-virtual-space')!;
      return {
        rows: space.querySelectorAll('.chat-message-row').length,
        elements: space.querySelectorAll('*').length,
      };
    });
    assert.ok(mounted.rows >= 10, `预期至少挂载 10 行消息，实际为 ${mounted.rows}`);
    assert.ok(
      mounted.elements >= 1000,
      `预期消息列表至少含 1000 个元素，实际为 ${mounted.elements}`,
    );

    const cdp = await page.context().newCDPSession(page);
    const runProbe = async () => {
      const insertElements = await measureStyleRecalcElements(cdp, async () => {
        await page.evaluate(async () => {
          const space = document.querySelector<HTMLElement>('.chat-virtual-space')!;
          const row = document.createElement('article');
          row.className = 'chat-message-row';
          row.dataset.probe = 'empty';
          space.prepend(row);
          void space.offsetHeight;
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        });
      });
      const removeElements = await measureStyleRecalcElements(cdp, async () => {
        await page.evaluate(async () => {
          const space = document.querySelector<HTMLElement>('.chat-virtual-space')!;
          space.querySelector('[data-probe="empty"]')?.remove();
          void space.offsetHeight;
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        });
      });
      return { insertElements, removeElements };
    };

    // 预热一次，再记录稳态插入与移除的样式重算元素数。
    await runProbe();
    const { insertElements, removeElements } = await runProbe();
    assert.ok(
      insertElements < 100,
      `顶部插入空行不应触发整棵消息列表样式重算（当前 ${insertElements} / 总节点 ${mounted.elements}）`,
    );
    assert.ok(
      removeElements < 100,
      `顶部移除空行不应触发整棵消息列表样式重算（当前 ${removeElements} / 总节点 ${mounted.elements}）`,
    );
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    assert.equal(resolve(dirname(profile)), resolve(tmpdir()));
    assert.ok(basename(profile).startsWith('limea-chat-scroll-recalc-'));
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
