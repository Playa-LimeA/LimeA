import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '知识库行内标签支持前后编辑与删除，失败保留草稿，发送及重启保留位置',
  { timeout: 120_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-input-context-ui-'));
    await mkdir(resolve('artifacts'), { recursive: true });
    const requests: unknown[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('chat-completions', { chunks: ['已收到整理要求'] }));
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const stderr: string[] = [];
    async function launch() {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
        env,
      });
      app.process().stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString()));
      const page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
      for (let attempt = 0; ; attempt++) {
        try {
          await page.evaluate(() => window.limea.listModelServices());
          break;
        } catch (error) {
          if (attempt >= 100) throw error;
          await page.waitForTimeout(100);
        }
      }
      return page;
    }
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let page = await launch();
      const bases = await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((item) => item.channels)
            .find((item) => item.providerId === 'deepseek')!;
          const model = channel.models[0]!;
          await window.limea.saveModelSettings({
            providerId: channel.providerId,
            name: '知识库测试',
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'test-only',
            makeActive: true,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
          const first = (
            await window.limea.knowledgeRequest({
              action: 'createBase',
              name: '产品资料',
              purpose: '原始目标',
            })
          ).base!;
          const second = (
            await window.limea.knowledgeRequest({
              action: 'createBase',
              name: '研究笔记',
              purpose: '切换后的目标',
            })
          ).base!;
          return { first, second };
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(1440, 960),
      );
      await page.locator('.sidebar-settings').first().click();
      await page.getByRole('button', { name: '知识库', exact: true }).click();
      const settings = page.locator('.knowledge-settings-page');
      await settings.getByRole('button', { name: '打开 产品资料', exact: true }).click();
      await settings
        .locator('.knowledge-library-heading')
        .getByRole('button', { name: '添加资料', exact: true })
        .click();
      const sourcePath = 'E:\\资料\\项目调研\\设计说明.md';
      await settings.getByRole('textbox', { name: '资料路径' }).fill(sourcePath);
      await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
      const workspace = page.locator('.workspace-root[data-conversation-mode="work"]:visible');
      const composer = workspace.locator('.cy-composer');
      const task = composer.locator('.knowledge-input-context');
      const editor = composer.locator('.ant-sender-input-slot');
      await task.waitFor();
      assert.equal((await task.textContent())!, '知识库整理');
      assert.ok((await task.boundingBox())!.height <= 32, '标签只占一行，不渲染独立信息卡');
      await task.getByRole('button').focus();
      await page.keyboard.press('Enter');
      const taskInfo = page.locator('.knowledge-input-popover');
      await taskInfo.waitFor();
      assert.match((await taskInfo.textContent())!, /产品资料/);
      assert.ok((await taskInfo.textContent())!.includes(sourcePath));
      await page.keyboard.press('Escape');
      // Radix 在关闭后的异步清理中恢复焦点；等待真实恢复，不把键盘回包当作完成。
      await page.waitForFunction(
        (node) => node === document.activeElement,
        await task.getByRole('button').elementHandle(),
        { timeout: 5_000 },
      );
      assert.equal(
        await editor.locator('.knowledge-input-context').count(),
        1,
        '标签必须在编辑正文内',
      );
      assert.equal(await composer.locator('.ant-sender-header').count(), 0);
      assert.doesNotMatch((await editor.textContent())!, /base_|资料\\/);
      // 真实键盘在标签前后输入，逐字符输入也不能重置选区。
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.type('Hello ');
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText('请优先整理产品设计。');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.insertText('保留来源。');
      await editor.evaluate((node) => {
        const clipboard = new DataTransfer();
        clipboard.setData('text/plain', '\n多行粘贴\n第二行');
        node.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: clipboard,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      const edited = (await editor.textContent())!.replace('知识库整理', '');
      assert.ok(edited.startsWith('Hello '));
      assert.equal(
        edited,
        'Hello 整理这些资料，归纳重点并保留来源。请优先整理产品设计。\n保留来源。\n多行粘贴\n第二行',
        await editor.innerHTML(),
      );
      await editor.dispatchEvent('compositionstart');
      await page.keyboard.press('Enter');
      await editor.dispatchEvent('compositionend');
      assert.equal(requests.length, 0, '输入法确认不会发送');
      await task.getByRole('button').click();
      await taskInfo.getByRole('button', { name: '移除知识库任务', exact: true }).click();
      assert.equal(await task.count(), 0);
      assert.equal(await composer.locator('textarea').inputValue(), edited);
      assert.equal(
        await composer.locator('textarea').evaluate((node) => node === document.activeElement),
        true,
      );
      await page.locator('.sidebar-settings').first().click();
      await page.getByRole('button', { name: '知识库', exact: true }).click();
      await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
      await task.waitFor();
      assert.equal((await editor.textContent())!.replace('知识库整理', ''), edited);
      // 紧邻标签的退格应整块删除任务，保留文本并继续编辑。
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Backspace');
      await composer.locator('textarea').waitFor();
      assert.equal(await task.count(), 0);
      assert.equal(await composer.locator('textarea').inputValue(), edited);
      await composer.locator('textarea').fill('优先整理产品设计，列出仍有分歧的问题。');
      await page.locator('.sidebar-settings').first().click();
      await page.getByRole('button', { name: '知识库', exact: true }).click();
      await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
      await task.waitFor();
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('Delete');
      await composer.locator('textarea').waitFor();
      assert.equal(await task.count(), 0, 'Delete 也整块删除任务');
      assert.equal(
        await composer.locator('textarea').inputValue(),
        '优先整理产品设计，列出仍有分歧的问题。',
      );
      await page.locator('.sidebar-settings').first().click();
      await page.getByRole('button', { name: '知识库', exact: true }).click();
      await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
      await task.waitFor();
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.type('ABC');
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowRight');
      for (let index = 0; index < 5; index++) await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Backspace');
      await composer.locator('textarea').waitFor();
      await page.keyboard.type('Z');
      assert.equal(
        await composer.locator('textarea').inputValue(),
        'AZ整理产品设计，列出仍有分歧的问题。',
        '跨标签删除后仍在原光标位置输入',
      );
      await composer.locator('textarea').fill('优先整理产品设计，列出仍有分歧的问题。');
      await page.locator('.sidebar-settings').first().click();
      await page.getByRole('button', { name: '知识库', exact: true }).click();
      await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
      await task.waitFor();
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('请帮我 ');
      const body = '请帮我 优先整理产品设计，列出仍有分歧的问题。';
      assert.equal(
        await editor.textContent(),
        '请帮我 知识库整理优先整理产品设计，列出仍有分歧的问题。',
      );
      assert.equal(
        await editor.evaluate((node) => {
          const range = document.createRange();
          const firstText = [...node.childNodes].find(
            (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.includes('请帮我'),
          )!;
          range.selectNodeContents(firstText);
          const text = range.getBoundingClientRect();
          const token = node.querySelector('.knowledge-input-label')!.getBoundingClientRect();
          return text.right <= token.left + 5 && Math.abs(text.top - token.top) < 6;
        }),
        true,
        '文字与标签真实排在同一行',
      );
      await task.getByRole('button', { name: /产品资料/ }).click();
      await taskInfo.getByRole('button', { name: '切换知识库', exact: true }).click();
      const back = taskInfo.getByRole('button', { name: '返回任务信息', exact: true });
      await back.waitFor();
      assert.equal(await back.evaluate((node) => node === document.activeElement), true);
      await page.keyboard.press('Enter');
      await taskInfo.getByRole('button', { name: '切换知识库', exact: true }).click();
      await page
        .locator('.knowledge-input-picker')
        .getByRole('button', { name: /研究笔记/ })
        .click();
      assert.match((await task.getByRole('button').getAttribute('aria-label'))!, /研究笔记/);
      await composer.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: resolve('artifacts/knowledge-task-inline-dark.png'),
        clip: (await composer.boundingBox())!,
        animations: 'disabled',
      });
      const originalColor = await task
        .locator('.knowledge-input-icon')
        .evaluate((node) => getComputedStyle(node).color);
      await page.locator('.sidebar-settings').first().click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '外观', exact: true })
        .click();
      await page.getByRole('combobox', { name: '明暗主题' }).click();
      await page.getByRole('option', { name: '浅色', exact: true }).click();
      await page.getByRole('radio', { name: '玫瑰红', exact: true }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await page.locator('.settings-back:visible').click();
      assert.notEqual(
        await task
          .locator('.knowledge-input-icon')
          .evaluate((node) => getComputedStyle(node).color),
        originalColor,
      );
      await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(900, 820),
      );
      await page.waitForFunction(() => innerWidth <= 900);
      assert.equal(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
      await composer.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: resolve('artifacts/knowledge-task-inline-light.png'),
        clip: (await composer.boundingBox())!,
        animations: 'disabled',
      });
      await page.evaluate(
        async (baseId) =>
          window.limea.knowledgeRequest({ action: 'updateBase', baseId, enabled: false }),
        bases.second.baseId,
      );
      await composer.getByRole('button', { name: '发送', exact: true }).click();
      await workspace
        .getByText('知识库已停用或不存在。请选择其他知识库，输入内容已保留。', { exact: true })
        .waitFor();
      assert.equal((await editor.textContent())!.replace('知识库整理', ''), body);
      assert.match((await task.getByRole('button').getAttribute('aria-label'))!, /研究笔记/);
      assert.equal(requests.length, 0);
      await page.evaluate(
        async (baseId) =>
          window.limea.knowledgeRequest({ action: 'updateBase', baseId, enabled: true }),
        bases.second.baseId,
      );
      await composer.getByRole('button', { name: '发送', exact: true }).click();
      const message = workspace.locator('.chat-message-row[data-role="user"]');
      await message.locator('.knowledge-input-context').waitFor();
      await workspace
        .locator('.chat-message-row[data-role="assistant"]')
        .getByText('已收到整理要求', { exact: true })
        .waitFor();
      await message.locator('.knowledge-input-label').click();
      await taskInfo.waitFor();
      assert.match((await taskInfo.textContent())!, /研究笔记/);
      assert.equal(await taskInfo.getByRole('button').count(), 0, '已发送任务只读查看');
      await page.keyboard.press('Escape');
      assert.doesNotMatch((await message.textContent())!, /base_[a-f0-9]/);
      assert.equal(await composer.locator('textarea').inputValue(), '');
      assert.equal(await task.count(), 0);
      assert.equal(requests.length, 1);
      assert.ok(JSON.stringify(requests[0]).includes(bases.second.baseId));
      const sessions = await page.evaluate(() =>
        window.limea.listSessions({ conversationMode: 'work', limit: 10 }),
      );
      const sessionId = sessions.items[0]!.sessionId;
      await app!.close();
      app = undefined;
      page = await launch();
      await page.locator(`[data-session-id="${sessionId}"]`).first().click();
      const restored = page.locator('.workspace-root:visible .chat-message-row[data-role="user"]');
      await restored.locator('.knowledge-input-context').waitFor();
      await restored.locator('.knowledge-input-label').click();
      const restoredInfo = page.locator('.knowledge-input-popover');
      await restoredInfo.waitFor();
      assert.match((await restoredInfo.textContent())!, /研究笔记/);
      assert.ok((await restoredInfo.textContent())!.includes(sourcePath));
      assert.doesNotMatch((await restored.textContent())!, /base_[a-f0-9]/);
      const persisted = await page.evaluate(async (sessionId) => {
        const rows = await window.limea.listMessages({ sessionId, limit: 10 });
        return rows.items.find((row) => row.role === 'user');
      }, sessionId);
      assert.equal(persisted?.inputContext?.baseId, bases.second.baseId);
      assert.equal(persisted?.inputContext?.textOffset, 4);
      assert.equal(persisted?.content, body);
      assert.equal(
        await restored.locator('.chat-message-bubble').textContent(),
        '请帮我 知识库整理优先整理产品设计，列出仍有分歧的问题。',
      );
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error(error, stderr.join('').slice(-6000));
      if (app?.windows().length) {
        const page = app.windows()[0]!;
        await page.screenshot({ path: resolve('artifacts/knowledge-task-failure.png') });
        console.error((await page.locator('.workspace-root:visible').innerText()).slice(-2000));
      }
      throw error;
    } finally {
      await app?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const boundary = relative(tmpdir(), profile);
      assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
