import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

test(
  '输入框组字不误发，运行中入队和引导，编辑队首阻止派发，停止保留草稿并显式继续',
  { timeout: 120000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-message-queue-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const received: string[] = [];
    const gates: PromiseWithResolvers<void>[] = [];
    const gate = () => {
      const value = Promise.withResolvers<void>();
      gates.push(value);
      return value;
    };
    const first = gate();
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push(body);
      const index = received.length;
      // 按最后一条真人消息回答（跳过每步追加的运行时提示）；第 1 次请求等待测试放行。
      const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] })
        .messages;
      const last =
        messages
          .filter((m) => m.role === 'user')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .filter(
            (text) => !text.startsWith('Runtime notice') && !text.startsWith('[LimeA runtime'),
          )
          .at(-1) ?? '';
      if (index === 1) await first.promise;
      if (last.includes('长任务')) await gates.at(-1)!.promise;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        protocolStream('chat-completions', {
          chunks: [
            index === 1
              ? '看似最终的回复'
              : last.includes('之后再做')
                ? '继续后的回复'
                : last.includes('排队二')
                  ? '第三轮完成'
                  : last.includes('排队一')
                    ? '第二轮完成'
                    : last.includes('顺便检查')
                      ? '已按调整完成'
                      : '好的',
          ],
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(directory, 'profile'),
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const waitFor = async (predicate: (arg: string) => unknown, arg = '') => {
        for (let i = 0; i < 200; i++) {
          if (await page.evaluate(predicate, arg)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out: ' + predicate.toString());
      };
      const until = async (check: () => boolean) => {
        for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(check());
      };
      const composer = page.getByPlaceholder(
        /配置模型后即可开始对话|向 LimeA 提问|模型运行中，消息会排队/,
      );
      await composer.waitFor();
      await waitFor(async () => {
        try {
          return (await window.limea.listModelServices()).length > 0;
        } catch {
          return false;
        }
      });
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Queue fixture',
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
      await composer.waitFor();
      const chooseDirectory = async () => {
        await page.getByRole('button', { name: /^选择目录:/ }).click();
        await page.getByRole('menuitem', { name: '添加', exact: true }).click();
      };
      await t.test('无效目录提示紧贴输入框，可关闭并保留草稿', async () => {
        await app!.evaluate(
          ({ dialog }, missing) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [missing] });
          },
          join(directory, 'missing'),
        );
        await composer.fill('错误出现时保留的草稿');
        await chooseDirectory();
        const notice = page
          .getByRole('alert')
          .filter({ hasText: '所选工作区不可用，请重新选择目录' });
        await notice.waitFor();
        const noticeBox = await notice.boundingBox();
        const inputBox = await page.locator('.cy-composer-shell:visible').boundingBox();
        const itemSlot = await notice.getAttribute('data-slot');
        await notice.getByRole('button', { name: '关闭错误提示', exact: true }).click();
        await notice.waitFor({ state: 'hidden' });
        assert.equal(await composer.inputValue(), '错误出现时保留的草稿');
        assert.equal(itemSlot, 'item');
        assert.ok(noticeBox && inputBox);
        const gap = inputBox.y - (noticeBox.y + noticeBox.height);
        assert.ok(gap >= -1 && gap <= 24, `提示与输入框的间距为 ${gap}px`);
        await chooseDirectory();
        await notice.waitFor();
        await notice.getByRole('button', { name: '关闭错误提示', exact: true }).press('Enter');
        await notice.waitFor({ state: 'hidden' });
      });
      await t.test('项目菜单按文件夹名搜索，仅露出四行且底部操作可用', async () => {
        const names = ['Atlas', '中文项目', 'Cedar', 'Delta', 'Ember', 'Fjord'];
        for (const name of names) {
          const project = join(directory, name);
          await mkdir(project);
          await app!.evaluate(({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
          }, project);
          await page.evaluate(() => window.limea.chooseWorkspace(crypto.randomUUID(), 'work'));
        }

        const selector = page.getByRole('button', { name: /^选择目录:/ });
        await selector.click();
        const menu = page.getByRole('menu', { name: '项目列表', exact: true });
        const search = page.getByRole('textbox', { name: '搜索项目', exact: true });
        const noProject = menu.getByRole('menuitem', { name: '不在项目中工作', exact: true });
        const add = menu.getByRole('menuitem', { name: '添加', exact: true });
        const projects = menu.locator('.workspace-choice-projects');
        const rows = projects.getByRole('menuitem');
        await rows.nth(names.length - 1).waitFor({ state: 'attached' });
        assert.equal(await rows.count(), names.length);
        await search.and(page.locator(':focus')).waitFor();
        const footerStyles = await menu
          .locator('.workspace-choice-actions [role="menuitem"]')
          .evaluateAll((items) =>
            items.map((item) => {
              const icon = item.querySelector('svg')!.getBoundingClientRect();
              const label = item.querySelector('span')!.getBoundingClientRect();
              return {
                color: getComputedStyle(item).color,
                iconWidth: icon.width,
                labelLeft: label.left,
              };
            }),
          );
        assert.deepEqual(footerStyles[0], footerStyles[1]);
        const dimensions = await projects.evaluate((list) => ({
          visibleHeight: list.clientHeight,
          scrollHeight: list.scrollHeight,
          rowHeight: list.firstElementChild!.getBoundingClientRect().height,
        }));
        assert.equal(dimensions.visibleHeight, 4 * dimensions.rowHeight);
        assert.ok(dimensions.scrollHeight > dimensions.visibleHeight);
        await projects.hover();
        const footerOffset = () =>
          add.evaluate(
            (item) =>
              item.getBoundingClientRect().top -
              item.closest('[role="dialog"]')!.getBoundingClientRect().top,
          );
        const footerBeforeScroll = await footerOffset();
        await page.mouse.wheel(0, 240);
        await page.waitForFunction(
          () => (document.querySelector('.workspace-choice-projects')?.scrollTop ?? 0) > 0,
        );
        assert.equal(await footerOffset(), footerBeforeScroll);

        await search.fill('cEd');
        const cedar = projects.getByRole('menuitem', { name: 'Cedar', exact: true });
        await cedar.waitFor();
        assert.deepEqual(await rows.allTextContents(), ['Cedar']);
        await search.dispatchEvent('compositionstart');
        await search.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' });
        assert.equal(await menu.isVisible(), true);
        await search.dispatchEvent('compositionend');
        await search.press('Enter');
        await menu.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '选择目录: Cedar', exact: true }).click();
        assert.equal(await search.inputValue(), '');
        assert.equal(await cedar.getAttribute('aria-current'), 'true');

        await search.fill('没有这个项目');
        await menu.getByText('没有匹配的项目', { exact: true }).waitFor();
        await search.press('Enter');
        assert.equal(await menu.isVisible(), true);
        await search.press('ArrowDown');
        await noProject.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Shift+Tab');
        await search.and(page.locator(':focus')).waitFor();
        await search.press('Tab');
        await noProject.and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Enter');
        await menu.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '选择目录: 打开项目', exact: true }).waitFor();
      });
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      }, root);
      await chooseDirectory();
      const permission = page.getByRole('combobox', { name: /^权限:/ });
      await permission.click();
      await page.getByRole('option', { name: /^请求审批/ }).click();

      await composer.fill('第一条');
      await composer.press('Shift+Enter');
      await page.keyboard.insertText('下一行');
      const firstDraft = '第一条\n下一行';
      assert.equal(await composer.inputValue(), firstDraft);
      const send = page.getByRole('button', { name: '发送', exact: true });
      assert.equal(await send.isEnabled(), true);
      await composer.dispatchEvent('compositionstart');
      // 即使这一按键没有原生 isComposing 标记，仍在组字的编辑器也不能发送。
      await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter' });
      assert.deepEqual(
        await page.evaluate(() => window.limea.listSessions().then((r) => r.items)),
        [],
      );
      assert.equal(await composer.inputValue(), firstDraft);
      assert.equal(received.length, 0);
      assert.equal(await send.isEnabled(), true, '组字回车没有进入发送状态');
      await composer.dispatchEvent('compositionend');
      await composer.press('Enter');
      await until(() => received.length === 1);
      const session = await page.evaluate(async () => (await window.limea.listSessions()).items[0]);
      assert.ok(session?.workspaceRoot);
      assert.equal(await realpath(session.workspaceRoot), await realpath(root));
      assert.equal(session.permissionMode, 'request');
      const { sessionId } = session;
      // 运行中发送进入队列：持久入队成功才清空草稿，不影响当前运行。
      await composer.fill('排队一');
      await composer.press('Enter');
      const queue = page.getByLabel('排队消息', { exact: true });
      await queue.getByText('排队一').waitFor();
      const queueToggle = queue.getByRole('button', { name: /^排队消息/ });
      await queueToggle.click();
      assert.equal(await queueToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await queue.getByRole('listitem').count(), 0);
      await queueToggle.click();
      await queue.getByRole('listitem').filter({ hasText: '排队一' }).waitFor();
      assert.equal(await composer.inputValue(), '');
      await composer.fill('顺便检查');
      await composer.press('Enter');
      const steerItem = queue.getByRole('listitem').filter({ hasText: '顺便检查' });
      await steerItem.waitFor();
      await steerItem.getByRole('button', { name: '引导' }).click();
      await steerItem.getByText('等待引导').waitFor();
      await steerItem.getByRole('button', { name: '撤回引导', exact: true }).click();
      await steerItem.getByText('排队', { exact: true }).waitFor();
      await steerItem.getByRole('button', { name: '引导', exact: true }).click();
      await steerItem.getByText('等待引导').waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-panel.png' });

      const userMessages = () =>
        page.evaluate(
          async (sessionId) =>
            (await window.limea.listMessages({ sessionId, limit: 20 })).items
              .filter((message) => message.role === 'user')
              .map((message) => message.content),
          sessionId,
        );

      await composer.fill('排队二');
      await composer.press('Enter');
      await queue.getByText('排队二', { exact: true }).waitFor();
      await composer.fill('待删除的排队消息');
      await composer.press('Enter');
      const deletedItem = queue.getByRole('listitem').filter({ hasText: '待删除的排队消息' });
      await deletedItem.getByRole('button', { name: '删除', exact: true }).click();
      await deletedItem.waitFor({ state: 'hidden' });
      await composer.fill('独立草稿');
      const editHead = queue
        .getByRole('listitem')
        .filter({ hasText: '排队一' })
        .getByRole('button', { name: '撤回修改', exact: true });
      const queueEditor = queue.getByRole('textbox', { name: '修改排队消息', exact: true });
      await editHead.click();
      assert.equal(await queueEditor.inputValue(), '排队一');
      await queueEditor.fill('取消后应丢弃');
      await queue.getByRole('button', { name: '取消', exact: true }).click();
      await queueEditor.waitFor({ state: 'hidden' });
      await editHead.click();
      assert.equal(await queueEditor.inputValue(), '排队一');
      await queueEditor.fill('排队一（已修改）');
      assert.equal(await composer.inputValue(), '独立草稿');

      // 放行当前轮。引导仍进同一轮，编辑中的队首和后续普通消息留在队列里。
      first.resolve();
      await until(() => received.some((body) => body.includes('顺便检查')));
      await page.locator('.chat-assistant-content', { hasText: '已按调整完成' }).first().waitFor();
      await waitFor(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return (
          queue.activeRunId === null &&
          queue.items.map((item) => item.state).join(',') === 'editing,queued'
        );
      }, sessionId);
      assert.deepEqual(await userMessages(), [firstDraft]);
      assert.equal(await queueEditor.inputValue(), '排队一（已修改）');
      await queue.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByText('第三轮完成', { exact: true }).first().waitFor();
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      assert.deepEqual(
        await userMessages(),
        [firstDraft, '排队一（已修改）', '排队二'],
        '引导不新增轮次，保存后按原顺序派发队列',
      );
      assert.equal(await composer.inputValue(), '独立草稿');
      // 第一轮已完成：过程区收起，摘要注明收到的调整，最终回复留在折叠区外。
      const firstProcess = page.locator('.chat-process').first();
      assert.match(await firstProcess.innerText(), /收到 1 条调整/);
      await page.locator('.chat-assistant-content', { hasText: '已按调整完成' }).first().waitFor();
      await firstProcess.locator('.chat-process-trigger').click();
      await page.locator('.chat-steer', { hasText: '顺便检查' }).waitFor();
      await page.screenshot({ path: 'artifacts/message-queue-steer.png' });

      // 停止是会话级：暂停队列并取消运行，显式继续后才派发。
      const longTask = gate();
      await composer.fill('长任务');
      await composer.press('Enter');
      await until(() => received.some((body) => body.includes('长任务')));
      const stoppedRunId = await page.evaluate(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return queue.activeRunId;
      }, sessionId);
      assert.ok(stoppedRunId);
      await composer.fill('之后再做');
      await composer.press('Enter');
      await queue.getByText('之后再做').waitFor();
      await composer.fill('停止时保留的草稿');
      assert.equal(
        await page.getByRole('button', { name: '加入队列', exact: true }).isEnabled(),
        true,
      );
      await page.getByRole('button', { name: '停止', exact: true }).click();
      assert.equal(await composer.inputValue(), '停止时保留的草稿');
      await queue.getByText('已停止，排队消息暂停发送').waitFor();
      // 模型响应仍被测试夹具阻塞，暂停队列本身无法让本轮结束。
      await waitFor(async (sessionId) => {
        const { queue } = await window.limea.sessionInput({ action: 'snapshot', sessionId });
        return queue.activeRunId === null && queue.paused && queue.pauseReason === 'stopped';
      }, sessionId);
      const database = new DatabaseSync(join(directory, 'profile/storage/limea.sqlite'), {
        readOnly: true,
      });
      try {
        assert.equal(
          database.prepare('SELECT status FROM runs WHERE run_id = ?').get(stoppedRunId)?.status,
          'cancelled',
        );
      } finally {
        database.close();
      }
      longTask.resolve();
      assert.ok(!received.some((body) => body.includes('之后再做')), '暂停期间不派发');
      await page.screenshot({ path: 'artifacts/message-queue-paused.png' });
      await queue.getByRole('button', { name: '继续发送' }).click();
      await page.locator('.chat-assistant-content', { hasText: '继续后的回复' }).first().waitFor();
      await waitFor(
        async (sessionId) =>
          (await window.limea.sessionInput({ action: 'snapshot', sessionId })).queue.items
            .length === 0,
        sessionId,
      );
      assert.equal(await composer.inputValue(), '停止时保留的草稿');
    } finally {
      for (const value of gates) value.resolve();
      await app?.close();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
