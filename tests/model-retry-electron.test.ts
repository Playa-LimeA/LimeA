import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

test('真实桌面重试、工作区内错误详情、复制脱敏与重启记录恢复', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-retry-ui-'));
  let application;
  const diagnostics = [];
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const chunk of request) {
      void chunk;
      /* 消费测试请求；不记录认证头或用户请求副本。 */
    }
    requests++;
    response.writeHead(503, {
      'content-type': 'application/json',
      'x-request-id': `retry-test-${requests}`,
    });
    response.end(
      JSON.stringify({
        error: {
          code: 'service_unavailable_error',
          message: 'retry-ui-private-key 重试界面验证 busy',
        },
      }),
    );
  });
  // 进程内注入键在字面量推断里丢掉索引签名，显式标注环境变量表以便 delete。
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const launch = async () => {
    application = await electron.launch({
      // electron 的默认导出类型是跨进程导出对象，运行时在普通 Node 下解析为二进制路径字符串。
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    application.process().stderr.on('data', (chunk) => diagnostics.push(chunk.toString()));
    application.process().stdout.on('data', (chunk) => diagnostics.push(chunk.toString()));
    const page = await application.firstWindow();
    page.setDefaultTimeout(10000);
    await page.waitForFunction(() => Boolean(window.limea));
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.limea.getStartupState());
      if (state.phase === 'shell-ready') return page;
      if (state.phase === 'failed') throw new Error('桌面宿主启动失败');
      await page.waitForTimeout(50);
    }
    throw new Error('桌面宿主启动超时');
  };
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    // 已在 listening 后取址，实际类型是 AddressInfo。
    const port = (server.address() as AddressInfo).port;
    let page = await launch();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
    );
    await page.evaluate(async (baseURL) => {
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === 'deepseek');
      const model = channel.models[0];
      await window.limea.saveModelSettings({
        providerId: channel.providerId,
        name: 'Retry test',
        protocol: 'chat-completions',
        baseURL,
        apiKey: 'retry-ui-private-key',
        makeActive: true,
        defaultOfferingId: model.offeringId,
        models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
      });
    }, `http://127.0.0.1:${port}/v1`);
    await page.reload();
    const input = page.locator('.cy-composer textarea');
    await input.fill('重试界面验证');
    await input.press('Enter');
    const notice = page.locator('.model-request-notice');
    await notice.waitFor();
    assert.match(await notice.innerText(), /正在重试/);
    await notice.getByRole('button', { name: '查看详情', exact: true }).click();
    const details = page.locator('.model-request-dialog');
    await details.waitFor();
    await details.locator('pre').waitFor();
    assert.equal(await page.locator('.workspace-details[aria-hidden="true"]').count(), 0);
    assert.notEqual(await page.evaluate(() => document.body.style.pointerEvents), 'none');
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/model-retry-details.png') });
    await page
      .locator('.workspace-details')
      .getByRole('button', { name: '浏览器', exact: true })
      .click();
    await details.waitFor({ state: 'hidden' });
    await page.locator('.model-request-notice[data-state="failed"]').waitFor();
    assert.equal(requests, 3);
    const identity = await page.evaluate(async () => {
      const session = (await window.limea.listSessions()).items[0];
      const message = (await window.limea.listMessages({ sessionId: session.sessionId })).items.at(
        -1,
      );
      return { sessionId: session.sessionId, runId: message.runId };
    });
    const attempts = await page.evaluate(
      (input) => window.limea.listModelAttempts(input),
      identity,
    );
    assert.equal(attempts.length, 3);
    assert.deepEqual(
      attempts.map((item) => item.response.statusCode),
      [503, 503, 503],
    );
    assert.ok(!JSON.stringify(attempts).includes('response_body'));
    await notice.getByRole('button', { name: '查看详情', exact: true }).click();
    await details.locator('pre').waitFor();
    await details
      .locator('.model-request-dialog-footer')
      .getByRole('button', { name: '复制诊断', exact: true })
      .click();
    await details.getByRole('button', { name: '已复制', exact: true }).waitFor();
    const copied = await application.evaluate(({ clipboard }) => clipboard.readText());
    assert.match(copied, /http=503/);
    assert.match(copied, /attempt=3\/3/);
    assert.doesNotMatch(copied, /retry-ui-private-key|重试界面验证/);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(900, 800),
    );
    await page.waitForTimeout(100);
    const chatBounds = await page.locator('.workspace-chat').boundingBox();
    const detailBounds = await details.boundingBox();
    assert.ok(
      detailBounds.x >= chatBounds.x + 14 &&
        detailBounds.x + detailBounds.width <= chatBounds.x + chatBounds.width - 14,
    );
    assert.ok(
      detailBounds.y >= chatBounds.y + 14 &&
        detailBounds.y + detailBounds.height <= chatBounds.y + chatBounds.height - 14,
    );
    await page.screenshot({ path: resolve('artifacts/model-retry-details-narrow.png') });
    await application.close();
    application = undefined;
    page = await launch();
    await page.locator('.sidebar-session-list .sidebar-session').first().click();
    await page.locator('.model-request-history').first().click();
    await page.locator('.model-request-dialog pre').waitFor();
    assert.equal(requests, 3, '重启只读诊断记录，不能自动重发模型请求');
    assert.equal(
      (await page.evaluate((input) => window.limea.listModelAttempts(input), identity)).length,
      3,
    );
  } catch (error) {
    throw new Error('桌面重试验收失败\n' + diagnostics.join('').slice(-6000), { cause: error });
  } finally {
    await application?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-retry-ui-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
