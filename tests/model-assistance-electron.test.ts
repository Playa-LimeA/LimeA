import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test('常规设置选用独立模型，辅助标题异步更新真实会话', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-'));
  const releaseTitle = Promise.withResolvers<void>();
  const titleRequest = Promise.withResolvers<Record<string, unknown>>();
  const cancellableTitleStarted = Promise.withResolvers<void>();
  const cancellableTitleClosed = Promise.withResolvers<void>();
  const titleRequests: Record<string, unknown>[] = [];
  const originalTitle = '切换会话之后列表总是跳回顶部，怎么保留位置？';
  const generatedTitle = '保留会话列表滚动位置';
  const cancelledTitle = '关掉标题功能之后再打开';
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const auxiliary = request.url?.startsWith('/auxiliary/') ?? false;
    if (auxiliary) {
      const data = JSON.parse(body) as Record<string, unknown>;
      titleRequests.push(data);
      if (JSON.stringify(data.messages).includes(cancelledTitle)) {
        response.once('close', () => cancellableTitleClosed.resolve());
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        cancellableTitleStarted.resolve();
        return;
      }
      titleRequest.resolve(data);
      await releaseTitle.promise;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      protocolStream('chat-completions', {
        chunks: [auxiliary ? generatedTitle : '主模型回复已完成'],
      }),
    );
  });
  let app: ElectronApplication | undefined;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    const selection = await page.evaluate(
      async (port) => {
        const api = window.limea;
        const provider = (await api.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((channel) => channel.providerId === 'deepseek')!;
        const mainOfferingId = provider.defaultOfferingId;
        const offeringId = provider.models.find(
          (model) => model.offeringId !== mainOfferingId,
        )!.offeringId;
        const base = {
          providerId: provider.providerId,
          protocol: 'chat-completions' as const,
          apiKey: 'local-only',
        };
        await api.saveModelSettings({
          ...base,
          name: '主聊天模型档案',
          baseURL: `http://127.0.0.1:${port}/main/v1`,
          makeActive: true,
          defaultOfferingId: mainOfferingId,
          models: [{ offeringId: mainOfferingId, settings: { maxOutputTokens: 1024 } }],
        });
        const view = await api.saveModelSettings({
          ...base,
          name: '测试辅助模型档案',
          baseURL: `http://127.0.0.1:${port}/auxiliary/v1`,
          makeActive: false,
          defaultOfferingId: offeringId,
          models: [
            { offeringId, settings: { maxOutputTokens: 16 }, metadata: { contextWindow: 1536 } },
          ],
        });
        const profileId = view.profiles.find(
          (profile) => profile.name === '测试辅助模型档案',
        )!.profileId;
        return { profileId, offeringId };
      },
      (server.address() as AddressInfo).port,
    );
    assert.deepEqual(await page.evaluate(() => window.limea.getModelAssistanceSettings()), {
      enabled: false,
      selection: null,
      autoTitle: false,
      nextMessageSuggestions: false,
    });
    const defaultSessionId = await page.evaluate(async () => {
      const started = await window.limea.startRun({
        sessionId: null,
        conversationMode: 'work',
        requestKey: crypto.randomUUID(),
        content: '默认关闭时保持本地标题',
      });
      return started.session.sessionId;
    });
    await page.waitForFunction(async (sessionId) => {
      const messages = await window.limea.listMessages({ sessionId });
      return messages.items.some((message) => message.content === '主模型回复已完成');
    }, defaultSessionId);
    await page.reload();

    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '常规', exact: true }).click();
    const enabled = page.getByRole('switch', { name: '启用模型辅助', exact: true });
    const model = page.getByRole('combobox', { name: '辅助模型', exact: true });
    await enabled.waitFor();
    assert.equal(await enabled.isChecked(), false);
    assert.equal(await model.isVisible(), false);
    await enabled.click();
    await model.click();
    await page.getByRole('option', { name: /^测试辅助模型档案 · / }).click();
    const autoTitle = page.getByRole('switch', { name: '自动生成会话标题', exact: true });
    await autoTitle.waitFor();
    assert.equal(await autoTitle.isChecked(), false);
    await autoTitle.click();
    await page.waitForFunction(async (selection) => {
      const current = await window.limea.getModelAssistanceSettings();
      return (
        current.enabled &&
        current.autoTitle &&
        current.selection?.profileId === selection.profileId &&
        current.selection.offeringId === selection.offeringId
      );
    }, selection);
    await page.reload();

    const workspace = page.locator('.workspace-root:visible');
    const composer = workspace.locator('.cy-composer:visible');
    await composer.locator('textarea').fill(originalTitle);
    await composer.getByRole('button', { name: '发送', exact: true }).click();
    const sidebar = workspace.locator('.sidebar-session');
    await sidebar.getByText(originalTitle, { exact: true }).waitFor();
    const body = await titleRequest.promise;
    assert.match(JSON.stringify(body.messages), new RegExp(originalTitle.slice(0, -1)));
    assert.doesNotMatch(JSON.stringify(body.messages), /主模型回复|默认关闭时/);
    assert.equal(Object.hasOwn(body, 'tools'), false);
    assert.equal(Object.hasOwn(body, 'tool_choice'), false);
    assert.equal(body['max_tokens'], 16);
    await workspace.getByText('主模型回复已完成', { exact: true }).last().waitFor();
    assert.equal(await sidebar.getByText(generatedTitle, { exact: true }).count(), 0);

    releaseTitle.resolve();
    await sidebar.getByText(generatedTitle, { exact: true }).waitFor();
    await workspace
      .locator('.chat-header-title')
      .getByText(generatedTitle, { exact: true })
      .waitFor();
    assert.equal(titleRequests.length, 1);
    assert.equal(
      await page.evaluate(async (sessionId) => {
        const view = await window.limea.listSessions({ conversationMode: 'work' });
        return view.items.find((session) => session.sessionId === sessionId)?.title;
      }, defaultSessionId),
      '默认关闭时保持本地标题',
    );

    const cancelledSessionId = await page.evaluate(async (content) => {
      const started = await window.limea.startRun({
        sessionId: null,
        conversationMode: 'work',
        requestKey: crypto.randomUUID(),
        content,
      });
      return started.session.sessionId;
    }, cancelledTitle);
    await cancellableTitleStarted.promise;
    await page.evaluate(async () => {
      const current = await window.limea.getModelAssistanceSettings();
      await window.limea.saveModelAssistanceSettings({ ...current, enabled: false });
      await window.limea.saveModelAssistanceSettings(current);
    });
    await cancellableTitleClosed.promise;
    assert.equal(
      await page.evaluate(async (sessionId) => {
        const view = await window.limea.listSessions({ conversationMode: 'work' });
        return view.items.find((session) => session.sessionId === sessionId)?.title;
      }, cancelledSessionId),
      cancelledTitle,
    );
    assert.equal(titleRequests.length, 2);
  } finally {
    releaseTitle.resolve();
    server.closeAllConnections();
    server.close();
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
