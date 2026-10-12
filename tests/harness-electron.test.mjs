import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

function frame(delta, finish = null) {
  return `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'local-test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

async function waitForReady(page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers();
    const accept = (state) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (state.phase === 'failed' || state.phase === 'quitting')
        ready.reject(new Error('宿主未能就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timer = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  });
}

test(
  '真实界面经受限桥接和模型 SDK 流式完成、请求去重、取消及重启读取',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-electron-'));
    const requests = [];
    const cancelledConnection = Promise.withResolvers();
    const server = createServer(async (request, response) => {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
      requests.push({ path: request.url, body });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(frame({ role: 'assistant' }));
      if (body.messages.at(-1).content === '取消演示') {
        response.write(frame({ content: '取消前片段' }));
        response.on('close', () => cancelledConnection.resolve());
      } else {
        response.end(frame({ content: '第一轮回答' }) + frame({}, 'stop') + 'data: [DONE]\n\n');
      }
    });
    let application;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const environment = { ...process.env, LIMEA_USER_DATA_DIR: directory };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      assert.equal(
        (await page.evaluate(() => window.limea.getStartupState())).phase,
        'shell-ready',
      );
      await page.evaluate(async (baseURL) => {
        const channels = (await window.limea.listModelServices()).flatMap(
          (vendor) => vendor.channels,
        );
        const channel = channels.find((value) => value.providerId === 'deepseek');
        const offeringId = channel.defaultOfferingId;
        await window.limea.saveModelSettings({
          name: '内核离线测试',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'local-test-only',
          baseURL,
        });
      }, `http://127.0.0.1:${server.address().port}`);
      await page.reload();
      await page.waitForFunction(
        () => document.querySelector('.cy-composer textarea')?.disabled === false,
      );
      await page.evaluate(() => {
        window.__harnessEvents = [];
        window.limea.onChatEvent((event) => window.__harnessEvents.push(event));
      });
      const input = page.locator('.cy-composer textarea');
      await input.fill('第一问');
      await input.press('Enter');
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'run-finished' && event.status === 'completed',
        ),
      );
      await page.waitForFunction(
        () =>
          document.querySelector('.chat-assistant-content')?.textContent?.trim() === '第一轮回答',
      );
      assert.equal(
        (await page.locator('.chat-assistant-content').textContent()).trim(),
        '第一轮回答',
      );
      assert.equal(requests.length, 1);
      assert.equal(requests[0].path, '/chat/completions');
      assert.equal(requests[0].body.max_tokens, 128);
      assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: '第一问' }]);
      const completed = await page.evaluate(() =>
        window.__harnessEvents.find((event) => event.type === 'run-finished'),
      );
      const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'), { readOnly: true });
      let requestKey;
      try {
        requestKey = db
          .prepare('SELECT request_key FROM runs WHERE run_id = ?')
          .get(completed.runId).request_key;
      } finally {
        db.close();
      }
      const repeated = await page.evaluate(
        ({ sessionId, requestKey }) =>
          window.limea.startRun({ sessionId, requestKey, content: '第一问' }),
        { sessionId: completed.sessionId, requestKey },
      );
      assert.equal(repeated.run.status, 'completed');
      assert.equal(repeated.run.runId, completed.runId);
      assert.equal(requests.length, 1);
      await input.fill('取消演示');
      await input.press('Enter');
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'output-delta' && event.delta === '取消前片段',
        ),
      );
      await page.getByRole('button', { name: /^(停止|Stop)$/ }).click();
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'run-finished' && event.status === 'cancelled',
        ),
      );
      await cancelledConnection.promise;
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].body.messages, [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一轮回答' },
        { role: 'user', content: '取消演示' },
      ]);
      const results = await page.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        completed.sessionId,
      );
      assert.deepEqual(
        results
          .filter((message) => message.role === 'assistant')
          .map((message) => [message.content, message.status]),
        [
          ['第一轮回答', 'complete'],
          ['取消前片段', 'interrupted'],
        ],
      );
      const processExit = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      const [code] = await processExit;
      assert.equal(code, 0);
      await application.close();
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const reopened = await application.firstWindow();
      await waitForReady(reopened);
      const persisted = await reopened.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        completed.sessionId,
      );
      assert.deepEqual(
        persisted.map((message) => [message.messageId, message.content, message.status]),
        results.map((message) => [message.messageId, message.content, message.status]),
      );
      assert.equal(requests.length, 2);
    } finally {
      server.closeAllConnections();
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-electron-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
