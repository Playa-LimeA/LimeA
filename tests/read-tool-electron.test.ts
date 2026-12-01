import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { useDetailedProcess } from './fixtures/process-density.ts';

// electron 默认导出在类型上是跨进程导出对象，运行时才是可执行文件路径。
const electronExecutable: string = electronPath as unknown as string;

// 页面侧桥接面只声明测试用到的属性：复制结果回传与恶意脚本探针（脚本若执行才会写入）。
declare global {
  interface Window {
    copiedMessage: string | null;
    readUnsafe?: boolean;
  }
}

const project = resolve('.');

test(
  '桌面三协议执行过程、最终正文复制和完成时间、刷新及重启读取已保存结果',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-read-ui-'));
    await useDetailedProcess(directory);
    const root = join(directory, 'workspace');
    await mkdir(root);
    await mkdir(join(root, 'src'));
    await writeFile(
      join(root, 'src/notes.txt'),
      '第1行：桌面读取\n<script>window.readUnsafe=true</script>\n第3行😀\n',
    );
    const requests = [];
    const replyGates = [];
    let continuationMode = 'normal';
    let requestedFile = 'src/notes.txt';
    const diagnosticOutput = [];
    let application;
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_MODEL_HTTP_DEBUG: '1',
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    const server = createServer(async (request, response) => {
      let text = '';
      for await (const data of request) text += data;
      const body = JSON.parse(text);
      const protocol = request.url.endsWith('/messages')
        ? 'anthropic'
        : request.url.endsWith('/responses')
          ? 'responses'
          : 'chat-completions';
      requests.push({ protocol, body });
      const result =
        protocol === 'responses'
          ? body.input.some((item) => item.type === 'function_call_output')
          : body.messages.some(
              (item) =>
                item.role === 'tool' ||
                (Array.isArray(item.content) &&
                  item.content.some((part) => part.type === 'tool_result')),
            );
      if (result) {
        const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'), { readOnly: true });
        try {
          const execution = db
            .prepare(
              'SELECT status,error_code,error_message FROM tool_executions ORDER BY created_at DESC LIMIT 1',
            )
            .get();
          assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
        } finally {
          db.close();
        }
      }
      if (result && continuationMode === 'failed') {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'test continuation failure' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (result) {
        const options = { chunks: continuationMode === 'normal' ? ['读取桌面文件完成😀'] : [] };
        if (continuationMode === 'empty') {
          response.end(protocolStream(protocol, options));
          return;
        }
        const partial = protocolStream(protocol, { ...options, finish: false });
        const gate = Promise.withResolvers();
        replyGates.push(gate);
        response.write(partial);
        await gate.promise;
        response.end(protocolStream(protocol, options).slice(partial.length));
      } else {
        // 在真实兼容协议里先发中间正文，再发工具请求，验证两者会一起收进过程。
        const preamble =
          protocol === 'chat-completions'
            ? `data: ${JSON.stringify({
                id: 'read-response',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'test',
                choices: [
                  { index: 0, delta: { content: '我先读取这个文件。' }, finish_reason: null },
                ],
              })}\n\n`
            : '';
        response.end(preamble + readProtocolStream(protocol, { file_path: requestedFile }));
      }
    });
    const ready = async (page) => {
      page.setDefaultTimeout(8_000);
      await page.evaluate(async () => {
        // 标注 void 让 resolve() 可以无参调用。
        const ready = Promise.withResolvers<void>();
        const accept = (state) => {
          if (state.phase === 'shell-ready') ready.resolve();
          else if (state.phase === 'failed' || state.phase === 'quitting')
            ready.reject(new Error('宿主未能就绪'));
        };
        const unsubscribe = window.limea.onStartupStateChanged(accept);
        const timer = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15_000);
        try {
          accept(await window.limea.getStartupState());
          await ready.promise;
        } finally {
          clearTimeout(timer);
          unsubscribe();
        }
      });
      await page.waitForSelector('.cy-composer textarea');
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env: environment,
      });
      application.process().stderr.on('data', (chunk) => diagnosticOutput.push(chunk.toString()));
      let page = await application.firstWindow();
      await ready(page);
      const profiles = await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'minimax-cn');
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3');
          const values = [];
          for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
            const saved = await window.limea.saveModelSettings({
              name: `Read ${protocol}`,
              providerId: channel.providerId,
              protocol,
              baseURL,
              makeActive: false,
              apiKey: 'read-ui-test-only',
              defaultOfferingId: model.offeringId,
              models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
            });
            values.push(saved.profiles.find((item) => item.name === `Read ${protocol}`).profileId);
          }
          return values;
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      let lastSession;
      let lastCompletedAt;
      for (const [index, profile] of profiles.entries()) {
        await page.evaluate((profileId) => window.limea.selectModelProfile(profileId), profile);
        await page.reload();
        await ready(page);
        await application.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, root);
        const previousSessions = await page.evaluate(
          async () => (await window.limea.listSessions()).items.length,
        );
        await page.getByRole('button', { name: /^选择目录:/ }).click();
        await createProjectFromOpenMenu(page);
        await page.waitForFunction(
          (path) =>
            document.querySelector('.chat-workspace-button')?.getAttribute('title') === path,
          root,
        );
        assert.equal(
          await page.evaluate(async () => (await window.limea.listSessions()).items.length),
          previousSessions,
          '目录选择不能提前创建会话',
        );
        const projectRow = page.locator('.sidebar-project-row').first();
        const projectButton = projectRow.locator('.sidebar-project-open');
        const projectFolderToggle = projectRow.locator('.sidebar-project-folder-toggle');
        assert.equal(await projectButton.locator('.sidebar-project-name').innerText(), 'workspace');
        assert.equal(
          await projectRow.evaluate((element) => {
            const icon = element
              .querySelector('.sidebar-project-folder-toggle svg')
              .getBoundingClientRect();
            const name = element.querySelector('.sidebar-project-name').getBoundingClientRect();
            return Math.abs(icon.y + icon.height / 2 - name.y - name.height / 2) < 2;
          }),
          true,
          '项目图标和名称应位于同一行',
        );
        assert.equal(await projectFolderToggle.getAttribute('aria-expanded'), 'true');
        assert.equal(
          await projectFolderToggle
            .locator('svg')
            .evaluate((icon) => icon.classList.contains('lucide-folder-open')),
          true,
          '展开项目时显示打开的文件夹图标',
        );
        await projectFolderToggle.click();
        assert.equal(await projectFolderToggle.getAttribute('aria-expanded'), 'false');
        assert.equal(
          await projectFolderToggle
            .locator('svg')
            .evaluate((icon) => icon.classList.contains('lucide-folder')),
          true,
          '收起项目时显示闭合的文件夹图标',
        );
        await projectFolderToggle.click();
        assert.equal(await projectFolderToggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await projectButton.getAttribute('aria-expanded'), 'true');
        await projectButton.click();
        assert.equal(await projectButton.getAttribute('aria-expanded'), 'false');
        assert.equal(await projectFolderToggle.getAttribute('aria-expanded'), 'false');
        assert.equal(await projectRow.locator('.sidebar-project-session').count(), 0);
        await projectButton.click();
        assert.equal(await projectButton.getAttribute('aria-expanded'), 'true');
        assert.equal(await projectFolderToggle.getAttribute('aria-expanded'), 'true');
        await page.locator('.cy-composer textarea').fill(`读文件 ${index}`);
        await page.locator('.cy-composer textarea').press('Enter');
        const process = page.locator('.chat-process');
        const processTrigger = process.locator('.chat-process-trigger');
        await page.waitForSelector('.chat-process .chat-tool[data-status="succeeded"]');
        lastSession = await page.evaluate(
          async () => (await window.limea.listSessions()).items[0].sessionId,
        );
        assert.equal(
          await page.getByRole('button', { name: /^选择目录:/ }).count(),
          0,
          '首条输入接纳后隐藏目录入口',
        );
        await page.waitForFunction(() =>
          document
            .querySelector(
              '.chat-message-row[data-role="assistant"] .chat-message-body > .chat-assistant-content',
            )
            ?.textContent.includes('读取桌面文件完成😀'),
        );
        assert.ok(
          await page
            .locator('.sidebar-project-session')
            .first()
            .evaluate((element) => {
              const { height } = element.getBoundingClientRect();
              return height <= 36;
            }),
          '项目内单行会话应使用紧凑高度，不留多余行高',
        );
        if (index === 0) {
          const duplicateSessionRows = page
            .locator('.sidebar-session-item')
            .filter({ hasText: `读文件 ${index}` });
          assert.equal(await duplicateSessionRows.count(), 2, '项目与最近会话中显示同一会话');
          assert.equal(await duplicateSessionRows.locator('.sidebar-menu-trigger').count(), 0);
          await duplicateSessionRows.first().locator('.sidebar-session').click({ button: 'right' });
          await page.getByRole('menuitem', { name: '置顶会话', exact: true }).waitFor();
          assert.equal(
            await page.locator('.sidebar-menu-content:visible').count(),
            1,
            '右键重复会话只显示当前行的菜单',
          );
          await page.keyboard.press('Escape');
        }
        // 工具早已结束，正文也已到达，但整轮结束帧尚未到达，过程必须仍然展开。
        assert.equal(await processTrigger.getAttribute('aria-expanded'), 'true');
        const actions = page.locator(
          '.chat-message-row[data-role="assistant"] .chat-message-actions',
        );
        assert.equal(await actions.count(), 0);
        assert.equal(
          await page.locator('.chat-message-row[data-role="user"] .chat-message-actions').count(),
          1,
        );
        if (index === 0) {
          assert.match(
            await process.locator('.chat-process-content').innerText(),
            /我先读取这个文件/,
          );
          await process.locator('.chat-tool-trigger').focus();
        }
        if (index === 1) {
          await processTrigger.focus();
          await page.keyboard.press('Enter');
          assert.equal(await processTrigger.getAttribute('aria-expanded'), 'false');
          await page.keyboard.press('Space');
          assert.equal(await processTrigger.getAttribute('aria-expanded'), 'true');
        }
        replyGates[index].resolve();
        const saved = await page.evaluate(async (sessionId) => {
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const message = (await window.limea.listMessages({ sessionId })).items.find(
              (item) => item.role === 'assistant' && item.status === 'complete',
            );
            if (message) return message;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error('读取续答未完成');
        }, lastSession);
        await page.waitForFunction(
          (expectedOpen) =>
            document.querySelector('.chat-process-trigger')?.getAttribute('aria-expanded') ===
            expectedOpen,
          index === 1 ? 'true' : 'false',
        );
        assert.equal(await process.locator('.chat-tool').count(), index === 1 ? 1 : 0);
        if (index === 0)
          assert.equal(
            await processTrigger.evaluate((element) => document.activeElement === element),
            true,
          );
        assert.equal(
          await page
            .locator(
              '.chat-message-row[data-role="assistant"] .chat-message-body > .chat-assistant-content',
            )
            .isVisible(),
          true,
        );
        await actions.waitFor({ state: 'visible' });
        const final = saved.parts.findLast((item) => item.kind === 'text' && item.text.trim());
        assert.equal(final.state, 'complete');
        assert.equal(typeof final.endedAt, 'number');
        lastCompletedAt = new Date(final.endedAt).toISOString();
        assert.equal(await actions.locator('time').getAttribute('datetime'), lastCompletedAt);
        await page.evaluate(() => {
          window.copiedMessage = null;
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText: async (content) => {
                window.copiedMessage = content;
              },
            },
          });
        });
        const copy = actions.getByRole('button', { name: '复制消息', exact: true });
        if (index === 0) {
          const userActions = page.locator(
            '.chat-message-row[data-role="user"] .chat-message-actions',
          );
          const footers = [userActions, actions];
          const opacity = () =>
            Promise.all(
              footers.map((footer) => footer.evaluate((node) => getComputedStyle(node).opacity)),
            );
          await page.mouse.move(0, 0);
          assert.deepEqual(await opacity(), ['0', '0']);
          const heights = await Promise.all(
            footers.map((footer) => footer.evaluate((node) => node.getBoundingClientRect().height)),
          );
          await userActions.hover();
          assert.deepEqual(await opacity(), ['1', '0']);
          await actions.hover();
          assert.deepEqual(await opacity(), ['0', '1']);
          assert.deepEqual(
            await Promise.all(
              footers.map((footer) =>
                footer.evaluate((node) => node.getBoundingClientRect().height),
              ),
            ),
            heights,
          );
          await page.screenshot({ path: resolve('artifacts/message-actions-hover.png') });
          await page.mouse.move(0, 0);
          assert.deepEqual(await opacity(), ['0', '0']);
          await processTrigger.focus();
          await page.keyboard.press('Tab');
          assert.equal(await copy.evaluate((node) => node === document.activeElement), true);
          assert.deepEqual(await opacity(), ['0', '1']);
        }
        await copy.click();
        assert.equal(await page.evaluate(() => window.copiedMessage), '读取桌面文件完成😀');
        if (index === 2)
          await page.screenshot({ path: resolve('artifacts/read-process-collapsed.png') });
        if (index !== 1) {
          await processTrigger.focus();
          await page.keyboard.press('Enter');
        }
        await page.waitForSelector('.chat-tool[data-status="succeeded"]');
        assert.equal(requests.length, (index + 1) * 2);
        const tool = page.locator('.chat-tool[data-renderer="read"]');
        const trigger = tool.locator('.chat-tool-trigger');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(await tool.locator('.chat-tool-details').count(), 0);
        assert.equal(await tool.locator('.chat-tool-name').innerText(), 'notes.txt');
        assert.equal(await tool.locator('.chat-tool-directory').innerText(), 'src/');
        assert.equal(
          await tool.evaluate((element) => {
            const style = getComputedStyle(element);
            return style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
          }),
          true,
        );
        await tool.evaluate((element) => {
          element.style.width = '280px';
        });
        assert.equal(await tool.locator('.chat-tool-secondary').isVisible(), false);
        assert.equal(
          await trigger.evaluate((element) => element.scrollWidth <= element.clientWidth),
          true,
        );
        await tool.evaluate((element) => {
          element.style.width = '';
        });
        if (index === 2)
          await page.screenshot({ path: resolve('artifacts/read-tool-compact.png') });
        await trigger.focus();
        await page.keyboard.press('Enter');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        await page.waitForFunction(() =>
          document
            .querySelector('.chat-tool-details pre[aria-label="读取结果"]')
            ?.textContent.includes('第1行：桌面读取'),
        );
        assert.match(await page.locator('.chat-tool-details').innerText(), /<script>/);
        assert.equal(await page.evaluate(() => window.readUnsafe), undefined);
        await page.keyboard.press('Space');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(await tool.locator('.chat-tool-details').count(), 0);
        await page.keyboard.press('Enter');
        await page.waitForSelector('.chat-tool-details pre[aria-label="读取结果"]');
        assert.equal(saved.parts.find((item) => item.kind === 'tool').tool.status, 'succeeded');
        assert.equal(saved.content, `${index === 0 ? '我先读取这个文件。' : ''}读取桌面文件完成😀`);
        assert.equal(
          'content' in saved.parts.find((item) => item.kind === 'tool').tool.result,
          false,
        );
        if (index === 2) {
          await page.locator('.chat-assistant-content').first().click();
          await page.screenshot({ path: resolve('artifacts/read-tool-expanded.png') });
        }
        await page.reload();
        await ready(page);
        await page.locator('.sidebar-session').first().click();
        await page.waitForSelector('.chat-process-trigger[aria-expanded="false"]');
        await actions.waitFor({ state: 'visible' });
        assert.equal(await actions.locator('time').getAttribute('datetime'), lastCompletedAt);
        assert.equal(await page.locator('.chat-tool').count(), 0);
        await page.locator('.chat-process-trigger').click();
        await page.waitForSelector('.chat-tool[data-status="succeeded"]');
        assert.equal(requests.length, (index + 1) * 2);
      }
      const oldCount = requests.length;
      const exiting = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      assert.equal((await exiting)[0], 0);
      await application.close();
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env: environment,
      });
      application.process().stderr.on('data', (chunk) => diagnosticOutput.push(chunk.toString()));
      page = await application.firstWindow();
      await ready(page);
      await page.locator('.sidebar-session').first().click();
      await page.waitForSelector('.chat-process-trigger[aria-expanded="false"]');
      const restoredActions = page.locator(
        '.chat-message-row[data-role="assistant"] .chat-message-actions',
      );
      await restoredActions.waitFor({ state: 'visible' });
      assert.equal(await restoredActions.locator('time').getAttribute('datetime'), lastCompletedAt);
      await page.locator('.chat-process-trigger').click();
      await page.waitForSelector('.chat-tool[data-status="succeeded"]');
      assert.equal(
        await page.evaluate(
          async (sessionId) =>
            (await window.limea.listSessions()).items.find((item) => item.sessionId === sessionId)
              .workspaceRoot,
          lastSession,
        ),
        root,
      );
      await page.locator('.chat-tool-trigger').click();
      await page.waitForFunction(() =>
        document
          .querySelector('.chat-tool-details pre[aria-label="读取结果"]')
          ?.textContent.includes('第3行😀'),
      );
      assert.equal(requests.length, oldCount);
      await assert.rejects(page.evaluate(() => window.limea.chooseWorkspace({ path: 'C:\\' })));
      for (const mode of ['empty', 'cancelled', 'failed']) {
        continuationMode = mode;
        await page.getByRole('button', { name: /^新建会话/ }).click();
        await application.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, root);
        await page.getByRole('button', { name: /^选择目录:/ }).click();
        await createProjectFromOpenMenu(page);
        await page.waitForFunction(
          (path) =>
            document.querySelector('.chat-workspace-button')?.getAttribute('title') === path,
          root,
        );
        await page.locator('.cy-composer textarea').fill(`过程边界 ${mode}`);
        await page.locator('.cy-composer textarea').press('Enter');
        await page.waitForSelector('.chat-process .chat-tool[data-status="succeeded"]');
        const sessionId = await page.evaluate(
          async () => (await window.limea.listSessions()).items[0].sessionId,
        );
        if (mode === 'cancelled')
          await page.getByRole('button', { name: '停止', exact: true }).click();
        await page.evaluate(
          async ({ sessionId, status }) => {
            const deadline = Date.now() + 15_000;
            while (Date.now() < deadline) {
              const message = (await window.limea.listMessages({ sessionId })).items.find(
                (item) => item.role === 'assistant',
              );
              if (message?.status === status) return;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            throw new Error('读取边界场景未完成');
          },
          { sessionId, status: 'interrupted' },
        );
        if (mode === 'empty')
          await page
            .getByText(/模型本次没有返回正文或工具调用/)
            .first()
            .waitFor();
        assert.equal(
          await page.locator('.chat-process-trigger').getAttribute('aria-expanded'),
          'true',
        );
        assert.equal(await page.locator('.chat-process .chat-tool').isVisible(), true);
        assert.equal(
          await page
            .locator(
              '.chat-message-row[data-role="assistant"] .chat-message-body > .chat-assistant-content',
            )
            .count(),
          0,
        );
        assert.equal(
          await page
            .locator('.chat-message-row[data-role="assistant"] .chat-message-actions')
            .count(),
          0,
        );
        for (const gate of replyGates) gate.resolve();
      }
      continuationMode = 'normal';
      requestedFile = join(directory, 'outside.txt');
      await writeFile(requestedFile, 'outside-authorized\n');
      for (const mode of ['request', 'full']) {
        await page.getByRole('button', { name: /^新建会话/ }).click();
        await page.getByRole('button', { name: /^选择目录:/ }).click();
        await createProjectFromOpenMenu(page);
        await page.waitForFunction(
          (path) =>
            document.querySelector('.chat-workspace-button')?.getAttribute('title') === path,
          root,
        );
        const permission = page.getByRole('combobox', { name: /^权限:/ });
        await permission.click();
        await page
          .getByRole('option', { name: mode === 'request' ? /^请求审批/ : /^完全访问/ })
          .click();
        await page.locator('.cy-composer textarea').fill(`outside ${mode}`);
        await page.locator('.cy-composer textarea').press('Enter');
        if (mode === 'request') {
          const prompt = page.getByRole('region', { name: '待审批请求' });
          await prompt.waitFor();
          assert.equal(await permission.isDisabled(), false);
          const waiting = await page.evaluate(async () => {
            const session = (await window.limea.listSessions()).items[0];
            return { session, approval: (await window.limea.listApprovals(session.sessionId))[0] };
          });
          assert.equal(waiting.session.permissionMode, 'request');
          assert.equal(waiting.approval.status, 'pending');
          await page.evaluate(
            (sessionId) => window.limea.setPermission({ sessionId, mode: 'full' }),
            waiting.session.sessionId,
          );
          assert.equal(
            (
              await page.evaluate((id) => window.limea.listApprovals(id), waiting.session.sessionId)
            )[0].status,
            'pending',
            '已接纳的读取仍等待原审批，新档位不追溯批准它',
          );
          await page.screenshot({ path: join(project, 'artifacts/workspace-approval.png') });
          await page.getByRole('button', { name: '允许本次运行', exact: true }).click();
        }
        await page.waitForSelector('.chat-process .chat-tool[data-status="succeeded"]');
        const record = await page.evaluate(async () => {
          const session = (await window.limea.listSessions()).items[0];
          const message = (
            await window.limea.listMessages({ sessionId: session.sessionId })
          ).items.find((item) => item.role === 'assistant');
          return { session, tool: message.parts.find((part) => part.kind === 'tool').tool };
        });
        assert.equal(record.session.permissionMode, 'full');
        const policyDb = new DatabaseSync(join(directory, 'storage/limea.sqlite'), {
          readOnly: true,
        });
        try {
          assert.equal(
            policyDb
              .prepare('SELECT permission_mode FROM tool_execution_policies WHERE execution_id=?')
              .get(record.tool.executionId).permission_mode,
            mode,
            '已接纳工具保留原档位，会话切换只影响后续工具',
          );
        } finally {
          policyDb.close();
        }
        assert.equal(
          (
            await page.evaluate((execution) => window.limea.getToolResult(execution), {
              sessionId: record.session.sessionId,
              executionId: record.tool.executionId,
            })
          ).content,
          '1\toutside-authorized',
        );
        assert.equal(await page.getByRole('region', { name: '待审批请求' }).count(), 0);
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.chat-assistant-content')].some((element) =>
            element.textContent.includes('读取桌面文件完成😀'),
          ),
        );
        for (const gate of replyGates) gate.resolve();
        await page.waitForFunction(
          async (id) =>
            (await window.limea.listMessages({ sessionId: id })).items.some(
              (message) => message.role === 'assistant' && message.status === 'complete',
            ),
          record.session.sessionId,
        );
        await page.reload();
        await ready(page);
        await page.locator('.sidebar-session-list .sidebar-session').first().click();
        await page.waitForFunction(
          (expected) =>
            document.querySelector('[aria-label^="权限:"]')?.textContent.includes(expected),
          '完全访问',
        );
      }
      const lateProject = join(directory, 'late-project');
      await mkdir(lateProject);
      await page.getByRole('button', { name: /^新建会话/ }).click();
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = () =>
          new Promise((resolve) => {
            globalThis.resolveWorkspacePicker = resolve;
          });
      });
      await page.getByRole('button', { name: /^选择目录:/ }).click();
      await page.getByRole('menuitem', { name: '创建项目', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '创建本地项目', exact: true });
      await editor.getByRole('button', { name: '添加文件夹', exact: true }).click();
      await editor.getByRole('button', { name: '关闭', exact: true }).click();
      await page.getByRole('button', { name: /^新建会话/ }).click();
      await application.evaluate(
        (_electron, path) =>
          globalThis.resolveWorkspacePicker({ canceled: false, filePaths: [path] }),
        lateProject,
      );
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled,
      );
      // 新草稿应恢复上次实际选择的项目，关闭的目录选择器不能覆盖它。
      await page.getByRole('button', { name: '选择目录: workspace', exact: true }).waitFor();
      const diagnostics = diagnosticOutput.join('');
      assert.match(diagnostics, /HTTP 500/);
      assert.match(diagnostics, /test continuation failure/);
      assert.match(diagnostics, /失败 · api-error/);
      assert.ok(!diagnostics.includes('read-ui-test-only'), '终端诊断不能泄漏认证密钥');
    } finally {
      for (const gate of replyGates) gate.resolve();
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-read-ui-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
