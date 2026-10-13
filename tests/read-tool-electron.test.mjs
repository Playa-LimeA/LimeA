import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.mjs';
import { readProtocolStream } from './fixtures/read-protocol-stream.mjs';

test(
  '桌面工作区原生选择、三协议紧凑工具行与详情、刷新及重启只读已保存结果',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-read-ui-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    await mkdir(join(root, 'src'));
    await writeFile(
      join(root, 'src/notes.txt'),
      '第1行：桌面读取\n<script>window.readUnsafe=true</script>\n第3行😀\n',
    );
    const requests = [];
    let application;
    const environment = { ...process.env, LIMEA_USER_DATA_DIR: directory };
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
          assert.equal(
            db.prepare('SELECT status FROM tool_executions ORDER BY created_at DESC LIMIT 1').get()
              .status,
            'succeeded',
          );
        } finally {
          db.close();
        }
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        result
          ? protocolStream(protocol, { chunks: ['读取桌面文件完成😀'] })
          : readProtocolStream(protocol, { file_path: 'src/notes.txt' }),
      );
    });
    const ready = async (page) => {
      await page.evaluate(async () => {
        const ready = Promise.withResolvers();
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
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      let page = await application.firstWindow();
      await ready(page);
      const profiles = await page.evaluate(async (baseURL) => {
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
      }, `http://127.0.0.1:${server.address().port}/v1`);
      let lastSession;
      for (const [index, profile] of profiles.entries()) {
        await page.evaluate((profileId) => window.limea.selectModelProfile(profileId), profile);
        await page.reload();
        await ready(page);
        await application.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, root);
        await page.getByRole('button', { name: '工作区', exact: true }).click();
        await page.waitForFunction(
          (path) =>
            document.querySelector('.chat-workspace-button')?.getAttribute('title') === path,
          root,
        );
        lastSession = await page.evaluate(
          async () => (await window.limea.listSessions()).items[0].sessionId,
        );
        await page.locator('.cy-composer textarea').fill(`读文件 ${index}`);
        await page.locator('.cy-composer textarea').press('Enter');
        await page.evaluate(async (sessionId) => {
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            if (
              (await window.limea.listMessages({ sessionId })).items.some(
                (item) => item.role === 'assistant' && item.status === 'complete',
              )
            )
              return;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error('读取续答未完成');
        }, lastSession);
        await page.waitForSelector('.chat-tool[data-status="succeeded"]');
        await page.waitForFunction(() =>
          document
            .querySelector('.chat-assistant-content')
            ?.textContent.includes('读取桌面文件完成😀'),
        );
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
        const saved = await page.evaluate(
          async (sessionId) =>
            (await window.limea.listMessages({ sessionId })).items.find(
              (item) => item.role === 'assistant',
            ),
          lastSession,
        );
        assert.equal(saved.parts.find((item) => item.kind === 'tool').tool.status, 'succeeded');
        assert.equal(saved.content, '读取桌面文件完成😀');
        assert.equal(
          'content' in saved.parts.find((item) => item.kind === 'tool').tool.result,
          false,
        );
        if (index === 2) {
          await page.locator('.chat-message-meta').click();
          await page.screenshot({ path: resolve('artifacts/read-tool-expanded.png') });
        }
        await page.reload();
        await ready(page);
        await page.locator('.sidebar-session').first().click();
        await page.waitForSelector('.chat-tool[data-status="succeeded"]');
        assert.equal(requests.length, (index + 1) * 2);
      }
      const oldCount = requests.length;
      const exiting = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      assert.equal((await exiting)[0], 0);
      await application.close();
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      page = await application.firstWindow();
      await ready(page);
      await page.locator('.sidebar-session').first().click();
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
    } finally {
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-read-ui-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
