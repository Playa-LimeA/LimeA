import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type Locator } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';
import { openWorkspaceLauncher } from './fixtures/workspace-launcher.ts';

test('真实桌面模型经代理重试、流式恢复并拒绝重定向', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-retry-ui-'));
  await seedProcessDensity(directory, 'compact');
  let application;
  const diagnostics = [];
  let requests = 0;
  let reasoningRequests = 0;
  let reasoningMode = false;
  let interruptedMode = false;
  let redirectMode = false;
  let stopMode = false;
  const baseURL = 'http://limea-model.invalid/v1';
  const redirectTarget = 'http://limea-redirect.invalid/v1/responses';
  const proxyRequests: { url: string; authenticated: boolean }[] = [];
  const releaseRetryAttempt = Promise.withResolvers<void>();
  const releaseReasoning = Promise.withResolvers<void>();
  const releaseAnswer = Promise.withResolvers<void>();
  const releaseStoppedResponse = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    const url = request.url ?? '';
    if (!url.startsWith(baseURL + '/') && url !== redirectTarget) {
      response.writeHead(502).end();
      return;
    }
    for await (const chunk of request) {
      void chunk;
      /* 消费测试请求；不记录认证头或用户请求副本。 */
    }
    proxyRequests.push({
      url,
      authenticated: request.headers.authorization === 'Bearer retry-ui-private-key',
    });
    requests++;
    if (redirectMode) {
      if (url === redirectTarget) response.writeHead(400).end();
      else response.writeHead(307, { location: redirectTarget }).end();
      return;
    }
    if (stopMode) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(protocolStream('responses', { chunks: ['停止前的部分回答'], finish: false }));
      await releaseStoppedResponse.promise;
      response.end();
      return;
    }
    if (interruptedMode) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream('responses', { chunks: ['中断前的部分回答'], finish: false }));
      return;
    }
    if (reasoningMode) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (++reasoningRequests === 1) {
        response.write(
          protocolStream('chat-completions', {
            chunks: [],
            reasoning: '恢复前的思考',
            finish: false,
          }),
        );
        await releaseReasoning.promise;
        response.end('data: {"error":{"type":"overloaded_error","message":"busy"}}\n\n');
      } else {
        response.write(
          protocolStream('chat-completions', {
            reasoning: '恢复后的思考',
            chunks: [],
            finish: false,
          }),
        );
        await releaseAnswer.promise;
        response.end(protocolStream('chat-completions', { chunks: ['恢复回答'] }));
      }
      return;
    }
    if (requests === 2) await releaseRetryAttempt.promise;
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
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let proxyPort: number;
  const launch = async () => {
    application = await electron.launch({
      // electron 的默认导出类型是跨进程导出对象，运行时在普通 Node 下解析为二进制路径字符串。
      executablePath: electronPath as unknown as string,
      args: [resolve('.'), `--proxy-server=http://127.0.0.1:${proxyPort}`],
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
    proxyPort = (server.address() as AddressInfo).port;
    let page = await launch();
    const turnFor = async (prompt: string) => {
      const user = page.locator('.chat-message-row[data-role="user"]').filter({
        has: page.getByText(prompt, { exact: true }),
      });
      await user.waitFor();
      const runId = await user.getAttribute('data-run-id');
      assert.ok(runId);
      return page.locator(`.chat-message-row[data-role="assistant"][data-run-id="${runId}"]`);
    };
    const openInterruptedNotice = async (turn: Locator) => {
      const process = turn.locator('.chat-process[data-interrupted]');
      const trigger = process.locator('.chat-process-trigger[aria-expanded="false"]');
      await trigger.getByText('已中断', { exact: true }).waitFor();
      assert.equal(await process.count(), 1);
      assert.equal(
        await turn.locator('.chat-message-interrupted, .model-request-history').count(),
        0,
      );
      await page.locator('.model-request-notice').waitFor({ state: 'hidden' });
      const feedback = process.locator('.interrupted-request-notice');
      assert.equal(await feedback.isVisible(), false, '终态原因与请求详情默认收起');
      await trigger.click();
      await feedback.getByRole('button', { name: '查看详情', exact: true }).waitFor();
      assert.equal(await feedback.count(), 1);
      return feedback;
    };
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
    }, baseURL);
    await page.reload();
    const launcher = await openWorkspaceLauncher(page);
    const input = page.locator('.cy-composer textarea');
    await input.fill('重试界面验证');
    await input.press('Enter');
    const firstTurn = await turnFor('重试界面验证');
    const notice = page.locator('.model-request-notice');
    await notice.waitFor();
    assert.match(await notice.innerText(), /正在重试/);
    await notice.getByRole('button', { name: '查看详情', exact: true }).click();
    const details = page.locator('.model-request-dialog');
    await details.waitFor();
    await details.locator('pre').waitFor();
    const files = launcher.getByRole('button', { name: '文件', exact: true });
    assert.equal(await files.isVisible(), true);
    assert.notEqual(await page.evaluate(() => document.body.style.pointerEvents), 'none');
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/model-retry-details.png') });
    await files.click();
    await details.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '文件', exact: true, selected: true }).waitFor();
    await page.locator('.model-request-notice[data-state="requesting"]').waitFor();
    assert.equal(await firstTurn.locator('.model-request-history').count(), 0);
    releaseRetryAttempt.resolve();
    const failedNotice = await openInterruptedNotice(firstTurn);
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
    await failedNotice.getByRole('button', { name: '查看详情', exact: true }).click();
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
    const savedFailure = await openInterruptedNotice(await turnFor('重试界面验证'));
    await savedFailure.getByRole('button', { name: '查看详情', exact: true }).click();
    await page.locator('.model-request-dialog pre').waitFor();
    assert.equal(requests, 3, '重启只读诊断记录，不能自动重发模型请求');
    assert.equal(
      (await page.evaluate((input) => window.limea.listModelAttempts(input), identity)).length,
      3,
    );
    reasoningMode = true;
    await page.reload();
    await page.locator('.cy-composer textarea').fill('思考恢复验证');
    await page.locator('.cy-composer textarea').press('Enter');
    await page.locator('.chat-process-trigger.chat-activity[aria-expanded="false"]').click();
    const oldReasoning = page.locator('.chat-reasoning').first();
    await oldReasoning.waitFor();
    await oldReasoning.locator('button').click();
    await oldReasoning.getByText('恢复前的思考', { exact: true }).waitFor();
    releaseReasoning.resolve();
    await page.locator('.chat-reasoning').nth(1).waitFor();
    assert.equal(reasoningRequests, 2);
    assert.equal(await oldReasoning.getAttribute('data-recovery-excluded'), 'true');
    assert.match(await oldReasoning.innerText(), /已安排重试/);
    assert.equal(await oldReasoning.locator('button').getAttribute('aria-expanded'), 'true');
    assert.equal(
      await oldReasoning
        .locator('button')
        .evaluate((element) => document.activeElement === element),
      true,
    );
    assert.equal(await page.locator('.chat-reasoning').count(), 2);
    releaseAnswer.resolve();
    const recoveredTurn = page.locator('.chat-message-row[data-role="assistant"]').filter({
      has: page.getByText('恢复回答', { exact: true }),
    });
    const worked = recoveredTurn.getByRole('button', { name: /^已工作/ });
    await worked.waitFor();
    assert.equal(await worked.getAttribute('aria-expanded'), 'true', '完成后保留过程展开状态');
    await page.locator('.model-request-notice').waitFor({ state: 'hidden' });
    assert.equal(await recoveredTurn.locator('.chat-process[data-interrupted]').count(), 0);
    assert.equal(await recoveredTurn.locator('.model-request-history').count(), 1);
    assert.equal(
      await recoveredTurn
        .locator('.chat-reasoning')
        .first()
        .locator('button')
        .getAttribute('aria-expanded'),
      'true',
    );
    await page.screenshot({ path: resolve('artifacts/model-reasoning-recovered.png') });
    await page.reload();
    await page.locator('.sidebar-session-list .sidebar-session').first().click();
    await worked.and(page.locator('[aria-expanded="false"]')).click();
    await recoveredTurn.locator('.chat-reasoning[data-recovery-excluded="true"]').waitFor();
    assert.equal(await recoveredTurn.locator('.chat-reasoning').count(), 2);
    assert.equal(
      await recoveredTurn
        .locator('.chat-reasoning')
        .first()
        .locator('button')
        .getAttribute('aria-expanded'),
      'false',
    );
    assert.equal(requests, 5);
    interruptedMode = true;
    await page.evaluate(async (baseURL) => {
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === 'deepseek');
      await window.limea.saveModelSettings({
        providerId: channel.providerId,
        name: 'Interrupted test',
        protocol: 'responses',
        baseURL,
        apiKey: 'retry-ui-private-key',
        makeActive: true,
        defaultOfferingId: channel.models[0].offeringId,
        models: [{ offeringId: channel.models[0].offeringId, settings: { maxOutputTokens: 128 } }],
      });
    }, baseURL);
    await page.reload();
    await page.locator('.cy-composer textarea').fill('断流恢复验证');
    await page.locator('.cy-composer textarea').press('Enter');
    const interruptedTurn = await turnFor('断流恢复验证');
    await interruptedTurn.getByText('中断前的部分回答', { exact: true }).waitFor();
    await openInterruptedNotice(interruptedTurn);
    const interruptedIdentity = await page.evaluate(async () => {
      const session = (await window.limea.listSessions()).items[0];
      const message = (await window.limea.listMessages({ sessionId: session.sessionId })).items.at(
        -1,
      );
      return { sessionId: session.sessionId, runId: message.runId };
    });
    const interruptedAttempts = await page.evaluate(
      (input) => window.limea.listModelAttempts(input),
      interruptedIdentity,
    );
    assert.equal(interruptedAttempts.length, 1);
    assert.equal(interruptedAttempts[0].status, 'failed');
    assert.equal(interruptedAttempts[0].finishReason, 'interrupted');
    assert.equal(interruptedAttempts[0].failure.retryable, false);
    assert.equal(requests, 6);
    await application.close();
    application = undefined;
    page = await launch();
    await page.locator('.sidebar-session-list .sidebar-session').first().click();
    const savedInterruption = await turnFor('断流恢复验证');
    await savedInterruption.getByText('中断前的部分回答', { exact: true }).waitFor();
    await openInterruptedNotice(savedInterruption);
    assert.deepEqual(
      await page.evaluate((input) => window.limea.listModelAttempts(input), interruptedIdentity),
      interruptedAttempts,
    );
    assert.equal(requests, 6, '重启保留 interrupted 失败事实，不自动重发');
    redirectMode = true;
    await page.reload();
    await page.locator('.cy-composer textarea').fill('重定向阻断验证');
    await page.locator('.cy-composer textarea').press('Enter');
    await openInterruptedNotice(await turnFor('重定向阻断验证'));
    assert.deepEqual(
      proxyRequests.map((request) => request.url),
      [
        ...Array<string>(5).fill(`${baseURL}/chat/completions`),
        `${baseURL}/responses`,
        `${baseURL}/responses`,
      ],
      '模型请求必须经过代理，且不请求重定向目标',
    );
    assert.ok(proxyRequests.every((request) => request.authenticated));

    redirectMode = false;
    stopMode = true;
    await page.locator('.cy-composer textarea').fill('用户停止验证');
    await page.locator('.cy-composer textarea').press('Enter');
    const stoppedTurn = await turnFor('用户停止验证');
    await stoppedTurn.getByText('停止前的部分回答', { exact: true }).waitFor();
    await stoppedTurn
      .locator('.chat-activity-text')
      .filter({ hasText: /^正在回复$/ })
      .waitFor();
    await page.getByRole('button', { name: '停止', exact: true }).click();
    await openInterruptedNotice(stoppedTurn);
    await stoppedTurn.getByText('停止前的部分回答', { exact: true }).waitFor();
    assert.equal(requests, 8, '用户停止不重新发起模型请求');
  } catch (error) {
    throw new Error('桌面重试验收失败\n' + diagnostics.join('').slice(-6000), { cause: error });
  } finally {
    releaseRetryAttempt.resolve();
    releaseReasoning.resolve();
    releaseAnswer.resolve();
    releaseStoppedResponse.resolve();
    await application?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-retry-ui-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
