import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IpcMainInvokeEvent } from 'electron';
import { _electron as electron, type ElectronApplication, type Locator } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

const electronPath: string = createRequire(import.meta.url)('electron');

const turnCount = 40;

function holdNextRead(app: ElectronApplication, channel: string) {
  return app.evaluateHandle(({ ipcMain }, key) => {
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, (event: IpcMainInvokeEvent, input: unknown) => unknown>;
      }
    )._invokeHandlers;
    const original = handlers.get(key);
    if (!original) throw new Error(`Missing test handler: ${key}`);
    const pending = Promise.withResolvers<void>();
    ipcMain.removeHandler(key);
    ipcMain.handle(key, async (event, input: unknown) => {
      ipcMain.removeHandler(key);
      ipcMain.handle(key, original);
      await pending.promise;
      return original(event, input);
    });
    return { release: pending.resolve };
  }, channel);
}

async function assertAssistantAvatarGutter(message: Locator, size: number) {
  const geometry = await message.evaluate((row) => {
    const conversation = row.closest('.chat-conversation')!;
    const rail = conversation.querySelector('.chat-turn-rail')?.getBoundingClientRect();
    const avatarElement = row.querySelector('.chat-message-avatar')!;
    const avatar = avatarElement.getBoundingClientRect();
    const body = row.querySelector('.chat-assistant-content')!;
    const content = body.getBoundingClientRect();
    const header = avatarElement.closest('.chat-process, .chat-process-summary')!;
    const process = header.getBoundingClientRect();
    const label = header.querySelector('.chat-process-label, .chat-activity-text');
    return {
      avatarLeft: avatar.left,
      avatarRight: avatar.right,
      avatarWidth: avatar.width,
      avatarCenter: avatar.top + avatar.height / 2,
      firstLineCenter: content.top + parseFloat(getComputedStyle(body).lineHeight) / 2,
      contentTop: content.top,
      hasProcess: header.matches('.chat-process'),
      processBottom: process.bottom,
      contentLeft: content.left,
      processLeft: process.left,
      labelLeft: label?.getBoundingClientRect().left ?? null,
      gutterLeft: rail?.width ? rail.right : conversation.getBoundingClientRect().left,
    };
  });
  assert.equal(geometry.avatarWidth, size);
  assert.ok(geometry.avatarLeft >= geometry.gutterLeft, '头像在滚动边缘和轮次导航右侧');
  assert.ok(geometry.avatarRight < geometry.contentLeft, '头像留在正文列左侧');
  if (geometry.hasProcess)
    assert.ok(geometry.processBottom <= geometry.contentTop, '有过程时仍在过程行下方展示正文');
  else
    assert.ok(
      Math.abs(geometry.avatarCenter - geometry.firstLineCenter) < 1,
      '无过程时头像与正文首行居中对齐',
    );
  if (geometry.labelLeft !== null)
    assert.ok(Math.abs(geometry.labelLeft - geometry.contentLeft) < 1, '过程标题与正文左对齐');
  assert.ok(Math.abs(geometry.processLeft - geometry.contentLeft) < 1, '分隔线与正文左对齐');
}

async function assertUserAvatarAlignment(message: Locator, size: number) {
  const geometry = await message.evaluate((row) => {
    const avatar = row.querySelector('.chat-message-user > .chat-message-avatar')!;
    const bubble = row.querySelector('.chat-message-user > [data-slot="bubble"]')!;
    const time = row.querySelector('.chat-message-actions--user time')!;
    const { left, width, height } = avatar.getBoundingClientRect();
    return {
      left,
      width,
      height,
      bubbleRight: bubble.getBoundingClientRect().right,
      timeRight: time.getBoundingClientRect().right,
    };
  });
  assert.equal(geometry.width, size);
  assert.equal(geometry.height, size);
  assert.ok(geometry.left > geometry.bubbleRight, '用户头像在气泡右侧');
  assert.ok(Math.abs(geometry.timeRight - geometry.bubbleRight) < 1, '操作栏与气泡右对齐');
}

// page.evaluate / waitForFunction 里的浏览器代码运行在渲染进程。
declare const window: Window & {
  limea: DesktopApi;
  hoverUnsafe?: boolean;
  markdownFallbacks?: number;
};

function seedConversation(directory: string): void {
  const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'));
  try {
    db.exec('BEGIN');
    const time = Date.now();
    db.prepare(
      'INSERT INTO sessions(session_id,title,created_at,updated_at,next_sequence) VALUES (?,?,?,?,?)',
    ).run('navigation', '轮次导航测试', time, time, turnCount * 2 + 1);
    const insertRun = db.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES (?,'navigation',?,?,?,'completed',?,?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,'navigation',?,?,?,'complete',1,?,?,?)",
    );
    const insertPart = db.prepare(
      "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES (?,?,?,?,?,'complete',?,?)",
    );
    for (let index = 0; index < turnCount; index++) {
      const userId = `user:${index}`;
      const assistantId = `assistant:${index}`;
      const runId = `run:${index}`;
      const question = `第 ${index + 1} 轮：讲解文件读取与检查点。\n\n<script>window.hoverUnsafe=true</script>`;
      const reply =
        `最终回复 ${index + 1}：正文只显示这段摘要。\n\n` +
        Array.from(
          { length: 7 + (index % 3) },
          (_, section) =>
            `### ${section + 1}. 工作记录\n\n${'读取记录由工作区边界校验，完成后保存结果，并按稳定标识返回。'.repeat(12)}`,
        ).join('\n\n');
      insertRun.run(runId, runId, userId, assistantId, time + index, time + index + 1);
      insertMessage.run(userId, runId, index * 2 + 1, 'user', question, time + index, time + index);
      insertMessage.run(
        assistantId,
        runId,
        index * 2 + 2,
        'assistant',
        reply,
        time + index,
        time + index + 1,
      );
      insertPart.run(
        assistantId,
        `reasoning:${index}`,
        0,
        'reasoning',
        '不要出现在悬停摘要里的思考',
        time + index,
        time + index + 1,
      );
      insertPart.run(
        assistantId,
        `text:${index}`,
        1,
        'text',
        reply,
        time + index,
        time + index + 1,
      );
    }
    db.prepare(
      'INSERT INTO sessions(session_id,title,created_at,updated_at,is_unread) VALUES (?,?,?,?,1)',
    ).run('switch-target', '会话切换目标', time, time);
    db.prepare(
      "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at) VALUES ('switch-run','switch-target','switch-run','switch-user','switch-answer','completed',?,?)",
    ).run(time, time);
    db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,content,created_at,updated_at) VALUES (?,'switch-target','switch-run',?,?,'complete',?,?,?)",
    ).run('switch-user', 1, 'user', '目标问题', time, time);
    db.prepare(
      "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,content,created_at,updated_at) VALUES (?,'switch-target','switch-run',?,?,'complete',?,?,?)",
    ).run('switch-answer', 2, 'assistant', '目标回答', time, time);
    insertPart.run('switch-answer', 'switch-text', 0, 'text', '目标回答', time, time);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
}

test('轮次悬停预览、虚拟列表跳转、历史前插、窄视口和键盘导航', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-turn-navigation-'));
  // 展开会丢失 process.env 的索引签名，显式标注以便 delete 收尾。
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  let app;
  const errors = [];
  const launch = async () => {
    app = await electron.launch({
      executablePath: electronPath,
      args: [resolve('.')],
      env: environment,
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.waitForSelector('.cy-composer textarea');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1800, height: 950 }),
    );
    // 右侧默认占一半；此用例验证宽聊天区的轮次导航，先收起右侧栏。
    const collapseDetails = page.getByRole('button', { name: '收起右侧栏', exact: true });
    if (await collapseDetails.count()) await collapseDetails.click();
    return page;
  };
  try {
    await launch();
    await app.close();
    app = null;
    seedConversation(directory);
    const page = await launch();
    const sidebarLoading = page.locator('.sidebar-session-skeleton:visible');
    const messageLoading = page.locator('.chat-message-skeleton:visible');
    const sessionRow = page.locator('.sidebar-session').filter({ hasText: '轮次导航测试' });
    await sessionRow.waitFor();
    const sessionListRead = await holdNextRead(app!, DESKTOP_IPC.chatListSessions);
    try {
      await page.reload();
      await sidebarLoading.waitFor({ timeout: 3000 });
      assert.equal(await sessionRow.count(), 0);
      assert.equal(await messageLoading.count(), 0, '启动时的新对话无需等待历史消息');
      await page.screenshot({ path: resolve('artifacts', 'startup-session-skeleton.png') });
    } finally {
      await sessionListRead.evaluate((gate) => gate.release());
      await sessionListRead.dispose();
    }
    await sessionRow.waitFor();
    await sidebarLoading.waitFor({ state: 'hidden' });
    const collapseDetails = page.getByRole('button', { name: '收起右侧栏', exact: true });
    if (await collapseDetails.count()) await collapseDetails.click();

    // 空白新会话不展示导航；进入历史后才建立刻度。
    assert.equal(await page.locator('.chat-turn-nav').count(), 0);
    await page.evaluate(() => {
      window.markdownFallbacks = 0;
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (
              node instanceof Element &&
              (node.matches('span.chat-markdown-loading') ||
                node.querySelector('span.chat-markdown-loading'))
            )
              window.markdownFallbacks! += 1;
      }).observe(document.body, { subtree: true, childList: true });
    });
    const conversationRead = await holdNextRead(app!, DESKTOP_IPC.chatOpenConversation);
    try {
      await sessionRow.click();
      await messageLoading.waitFor({ timeout: 3000 });
      assert.equal(await page.locator('.chat-message-row').count(), 0);
      await page.screenshot({ path: resolve('artifacts', 'conversation-message-skeleton.png') });
    } finally {
      await conversationRead.evaluate((gate) => gate.release());
      await conversationRead.dispose();
    }
    await messageLoading.waitFor({ state: 'hidden' });
    const nav = page.getByRole('navigation', { name: '对话轮次导航' });
    await nav.waitFor({ state: 'visible' });
    const lastTick = page.locator('.chat-turn-tick[data-message-id="user:39"]');
    await lastTick.waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => !!document.querySelector('.chat-turn-tick[aria-current="location"]'),
    );
    await page.locator('.chat-markdown').first().waitFor();
    assert.equal(await page.evaluate(() => window.markdownFallbacks), 0);
    const latestReply = page.locator('.chat-message-row[data-message-id="assistant:39"]');
    const latestPrompt = page.locator('.chat-message-row[data-message-id="user:39"]');
    await assertAssistantAvatarGutter(latestReply, 40);
    await assertUserAvatarAlignment(latestPrompt, 40);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1220, height: 950 }),
    );
    await page.waitForFunction(() => {
      const width =
        document.querySelector('.chat-conversation')?.getBoundingClientRect().width ?? 0;
      return width >= 864 && width < 1056;
    });
    await assertAssistantAvatarGutter(latestReply, 28);
    await assertUserAvatarAlignment(latestPrompt, 28);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1800, height: 950 }),
    );
    await page.waitForFunction(
      () =>
        (document.querySelector('.chat-conversation')?.getBoundingClientRect().width ?? 0) >= 1056,
    );
    await lastTick.hover();
    const card = page.locator('.chat-turn-preview');
    await card.waitFor({ state: 'visible' });
    assert.match(await card.innerText(), /第 40 轮/);
    assert.match(await card.innerText(), /最终回复 40/);
    assert.ok(!(await card.innerText()).includes('悬停摘要里的思考'));
    assert.equal(await card.locator('script').count(), 0);
    assert.equal(await page.evaluate(() => window.hoverUnsafe), undefined);
    const cardBounds = await card.boundingBox();
    assert.ok(cardBounds.x >= 0 && cardBounds.x + cardBounds.width <= 1800);
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/turn-navigation-preview.png') });

    // 最早已载入的提问不在消息虚拟列表中；点击触发准确跳转和下一页前插。
    assert.equal(await page.locator('.chat-message-row[data-message-id="user:24"]').count(), 0);
    await page.locator('.chat-turn-tick[data-message-id="user:24"]').click();
    await page.waitForFunction(
      () => !!document.querySelector('.chat-turn-tick[data-message-id="user:8"]'),
    );
    const target = page.locator('.chat-message-row[data-message-id="user:24"]');
    await target.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const element = document.querySelector('.chat-message-row[data-message-id="user:24"]');
      const scroll = document.querySelector('.chat-scroll');
      return (
        element &&
        scroll &&
        Math.abs(element.getBoundingClientRect().top - scroll.getBoundingClientRect().top) < 4
      );
    });

    // 主动向上翻页补齐整个导航，不自动拉取所有历史正文。
    await page.locator('.chat-scroll').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>('.chat-turn-space')?.style.height === '400px',
    );
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1800, height: 600 }),
    );
    await page.waitForFunction(() => document.querySelectorAll('.chat-turn-tick').length < 40);
    assert.ok(
      (await page.locator('.chat-turn-tick').count()) < turnCount,
      '长刻度列表应只挂载可见项目',
    );
    await page.locator('.chat-turn-rail').evaluate((element) => {
      element.scrollTop = 0;
    });
    const firstTick = page.locator('.chat-turn-tick[data-message-id="user:0"]');
    await firstTick.waitFor({ state: 'visible' });
    await firstTick.focus();
    await page
      .locator('.chat-turn-preview[data-message-id="user:0"]')
      .waitFor({ state: 'visible' });
    assert.match(await card.innerText(), /第 1 轮/);
    await firstTick.press('Enter');
    await page.locator('.chat-message-row[data-message-id="user:0"]').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () =>
        document
          .querySelector('.chat-turn-tick[aria-current="location"]')
          ?.getAttribute('data-message-id') === 'user:0',
    );
    await page.locator('.chat-turn-rail').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await firstTick.waitFor({ state: 'detached' });
    await card.waitFor({ state: 'hidden' });
    await page.locator('.chat-turn-rail').evaluate((element) => {
      element.scrollTop = 0;
    });
    await firstTick.waitFor({ state: 'visible' });
    assert.equal(await card.count(), 0, '已卸载刻度重新挂载不能恢复旧预览');
    await firstTick.focus();
    await page
      .locator('.chat-turn-preview[data-message-id="user:0"]')
      .waitFor({ state: 'visible' });
    await firstTick.press('Escape');
    await card.waitFor({ state: 'hidden' });
    await firstTick.hover();
    await card.waitFor({ state: 'visible' });

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 900, height: 750 }),
    );
    await nav.waitFor({ state: 'hidden' });
    await card.waitFor({ state: 'hidden' });
    // 快速切换必须隔离旧订阅和迟到快照，侧栏选中态、未读状态与正文保持一致。
    const switchTarget = page.locator('.sidebar-session[title="会话切换目标"]');
    await switchTarget.waitFor();
    await page.evaluate(() => {
      for (const title of ['会话切换目标', '轮次导航测试', '会话切换目标'])
        document.querySelector<HTMLButtonElement>(`.sidebar-session[title="${title}"]`)!.click();
    });
    await page
      .locator('.chat-message-row[data-message-id="switch-answer"] .chat-markdown')
      .waitFor();
    await page.waitForFunction(
      () => !document.querySelector('.sidebar-session[title="会话切换目标"] .sidebar-unread-dot'),
    );
    assert.equal(await switchTarget.getAttribute('aria-current'), 'page');
    assert.deepEqual(
      await page
        .locator('.chat-message-row')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-message-id'))),
      ['switch-user', 'switch-answer'],
    );
    const saved = await page.evaluate(() => window.limea.listSessions({ limit: 100 }));
    assert.equal(
      saved.items.find((session) => session.sessionId === 'switch-target')?.isUnread,
      false,
    );
    assert.equal(await page.evaluate(() => window.markdownFallbacks), 0);

    const shortReply = page.locator('.chat-message-row[data-message-id="switch-answer"]');
    const shortPrompt = page.locator('.chat-message-row[data-message-id="switch-user"]');
    const chatPane = page.locator('.workspace-chat').filter({ has: shortReply });
    const captureChatPane = async (filename: string) => {
      const bounds = (await chatPane.boundingBox())!;
      await page.screenshot({
        clip: { ...bounds, height: Math.min(bounds.height, 285) },
        path: resolve('artifacts', filename),
      });
    };
    await assertAssistantAvatarGutter(shortReply, 28);
    assert.equal(await shortReply.locator('.chat-process').count(), 0);
    await assertUserAvatarAlignment(shortPrompt, 28);
    await captureChatPane('chat-avatar-narrow.png');

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1800, height: 950 }),
    );
    await page.waitForFunction(
      () => document.querySelector('.chat-conversation')!.clientWidth >= 1056,
    );
    await assertAssistantAvatarGutter(shortReply, 40);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 900, height: 750 }),
    );
    await page.waitForFunction(
      () => document.querySelector('.chat-conversation')!.clientWidth < 864,
    );

    await page.getByRole('button', { name: '展开右侧栏', exact: true }).click();
    const separator = page.locator('.workspace-separator:visible');
    await separator.waitFor();
    const handle = (await separator.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 160, handle.y + handle.height / 2, { steps: 6 });
    await page.mouse.up();
    await chatPane.locator('.chat-header-avatar').waitFor({ state: 'visible' });
    await shortReply.locator('.chat-message-avatar').waitFor({ state: 'hidden' });
    assert.equal(
      await shortReply.locator('.chat-standard-avatar').evaluate((el) => el.clientHeight),
      0,
    );
    await assertUserAvatarAlignment(shortPrompt, 28);
    const chatScroll = chatPane.locator('.chat-scroll');
    assert.equal(
      await chatScroll.evaluate((element) => element.scrollWidth <= element.clientWidth),
      true,
      '窄栏中的头像保持在滚动区域内',
    );
    await captureChatPane('chat-avatar-compact.png');
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + '\\'));
    await rm(directory, { recursive: true, force: true });
  }
});
