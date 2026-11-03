import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { AgentSnapshot, SubagentSettings } from '../src/shared/contracts/subagents.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

async function waitFor(
  page: Page,
  predicate: (value: string) => Promise<boolean> | boolean,
  value = '',
) {
  const deadline = Date.now() + 20000;
  while (!(await page.evaluate(predicate, value))) {
    assert.ok(Date.now() < deadline, 'wait timed out');
    await page.waitForTimeout(50);
  }
}

test(
  '桌面子代理：真实桥接、独立模型请求、等待追加、任务详情、设置与重启回放',
  { timeout: 90000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-subagents-ui-'));
    const pending: ServerResponse[] = [];
    let rootRequests = 0;
    let childRequests = 0;
    const budgets: unknown[] = [];
    let sawSteer = false;
    let followupAgentId = '';
    let sawChildHistory = false;
    let rootFollowupHistory: { role: string; content: unknown }[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const input = JSON.parse(body) as {
        messages: { role: string; content: unknown }[];
        tools?: { function: { name: string } }[];
        max_tokens?: number;
      };
      budgets.push(input.max_tokens);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (
        input.messages.some(
          (m) =>
            m.role === 'user' &&
            typeof m.content === 'string' &&
            m.content.startsWith('[Delegated task;'),
        )
      ) {
        childRequests++;
        assert.equal(
          input.tools?.some((t) => t.function.name === 'SpawnAgent'),
          false,
        );
        if (childRequests > 1) {
          sawChildHistory = body.includes('证据已核对，支持流式渲染。');
          response.end(protocolStream('chat-completions', { chunks: ['后续任务已完成。'] }));
          return;
        }
        response.flushHeaders();
        pending.push(response);
        return;
      }
      rootRequests++;
      if (rootRequests === 5) rootFollowupHistory = input.messages;
      sawSteer ||= body.includes('同时检查取消行为');
      response.end(
        rootRequests === 1
          ? readProtocolStream(
              'chat-completions',
              { title: '检查流式渲染', task: '调查现有实现并报告证据', presetId: 'explore' },
              { name: 'SpawnAgent' },
            )
          : rootRequests === 5 && followupAgentId
            ? readProtocolStream(
                'chat-completions',
                { agentId: followupAgentId, message: '沿原上下文再核对一次' },
                { name: 'SendAgent' },
              )
            : protocolStream('chat-completions', {
                chunks: [
                  rootRequests < 4
                    ? '调查已交给子代理，我在等待结果。'
                    : '已核对结果：流式渲染可用。',
                ],
              }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    const errors: string[] = [];
    const logs: string[] = [];
    const launch = async () => {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
      app.process().stdout?.on('data', (chunk) => logs.push(String(chunk)));
      app.process().stderr?.on('data', (chunk) => logs.push(String(chunk)));
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.evaluate(async () => {
        const ready = Promise.withResolvers<void>();
        const accept = (state: { phase: string }) => {
          if (state.phase === 'shell-ready') ready.resolve();
          else if (state.phase === 'failed' || state.phase === 'quitting')
            ready.reject(new Error('host not ready'));
        };
        const off = window.limea.onStartupStateChanged(accept);
        try {
          accept(await window.limea.getStartupState());
          await ready.promise;
        } finally {
          off();
        }
      });
      await page.locator('.workspace-root:visible .chat-composer-model-trigger').waitFor();
      await waitFor(page, async () => {
        try {
          await window.limea.listModelServices();
          return true;
        } catch {
          return false;
        }
      });
      return page;
    };
    try {
      let page = await launch();
      await page.evaluate(
        async (baseURL) => {
          await window.limea.saveModelPreferences({
            ...(await window.limea.getModelPreferences()),
            maxOutputTokens: 6144,
          });
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'deepseek')!;
          await window.limea.saveModelSettings({
            name: '子代理测试',
            providerId: 'deepseek',
            protocol: 'chat-completions',
            defaultOfferingId: channel.defaultOfferingId,
            models: [
              { offeringId: channel.defaultOfferingId, settings: { maxOutputTokens: 8192 } },
            ],
            apiKey: 'local-test',
            baseURL,
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await page.reload();
      await page
        .locator('.workspace-root:visible .cy-composer textarea')
        .fill('请委派任务检查渲染');
      await page.locator('.workspace-root:visible .cy-composer textarea').press('Enter');
      await waitFor(page, async () => {
        const session = (await window.limea.listSessions({ conversationMode: 'work' })).items[0];
        if (!session) return false;
        return (
          (await window.limea.subagentRequest({
            action: 'list',
            sessionId: session.sessionId,
          })) as AgentSnapshot
        ).waiting;
      });
      assert.equal(rootRequests, 2);
      assert.equal(childRequests, 1);
      assert.deepEqual(budgets, [6144, 6144, 6144]);
      const sessionId = await page.evaluate(
        async () =>
          (await window.limea.listSessions({ conversationMode: 'work' })).items[0]!.sessionId,
      );
      const visible = page.locator('.workspace-root:visible');
      const panel = visible.locator('.subagent-panel');
      await visible.getByRole('button', { name: '子代理', exact: true }).click();
      await panel.getByRole('button', { name: /检查流式渲染/ }).click();
      await panel.getByRole('heading', { name: '检查流式渲染', exact: true }).waitFor();
      await panel.getByRole('textbox', { name: '追加要求', exact: true }).fill('保留子任务草稿');
      await panel.getByRole('button', { name: '返回任务列表', exact: true }).click();
      await panel.getByRole('button', { name: /检查流式渲染/ }).click();
      assert.equal(
        await panel.getByRole('textbox', { name: '追加要求', exact: true }).inputValue(),
        '保留子任务草稿',
      );
      const frame = (delta: object) =>
        `data: ${JSON.stringify({ id: 'live-child', object: 'chat.completion.chunk', model: 'local-test', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
      pending[0]!.write(
        frame({ role: 'assistant', reasoning_content: '先核对消息投影，再检查运行状态。' }),
      );
      pending[0]!.write(
        frame({
          content:
            '正在检查流式输出。\n\n' +
            Array.from(
              { length: 24 },
              (_, i) => `第 ${i + 1} 项：核对消息顺序与显示状态。\n\n`,
            ).join(''),
        }),
      );
      await panel.getByText('第 24 项：核对消息顺序与显示状态。', { exact: true }).waitFor();
      assert.equal(
        await page.getByRole('dialog').count(),
        0,
        'activity opens alongside the main chat',
      );
      const scroller = panel.locator('.chat-scroll');
      await scroller.hover();
      await page.mouse.wheel(0, -700);
      await panel.getByRole('button', { name: /回到最新|返回最新/ }).waitFor();
      const beforeNewContent = await scroller.evaluate((node) => node.scrollTop);
      pending[0]!.write(frame({ content: '新增记录：用户翻看历史时保留阅读位置。\n\n' }));
      await panel.getByRole('button', { name: /新内容/ }).waitFor();
      assert.ok(
        Math.abs((await scroller.evaluate((node) => node.scrollTop)) - beforeNewContent) < 10,
        'new child output must not steal the reading position',
      );
      await panel.getByRole('button', { name: /新内容/ }).click();
      await panel.getByText('新增记录：用户翻看历史时保留阅读位置。', { exact: true }).waitFor();
      await visible.locator('.cy-sidebar-toggle[data-side=right]').click();
      pending[0]!.write(frame({ content: '重新打开后可以补齐后台输出。\n\n' }));
      await visible.locator('.cy-sidebar-toggle[data-side=right]').click();
      await panel.getByText('重新打开后可以补齐后台输出。', { exact: true }).waitFor();
      await page.screenshot({
        path: join(tmpdir(), 'limea-subagents-live-panel.png'),
        animations: 'disabled',
        timeout: 30000,
      });
      await page
        .locator('.workspace-root:visible .cy-composer textarea[placeholder*="追加要求"]')
        .fill('同时检查取消行为');
      await page.locator('.workspace-root:visible .cy-composer textarea').press('Enter');
      await waitFor(
        page,
        async (id) => {
          const messages = await window.limea.listMessages({ sessionId: id });
          return messages.items.filter((m) => m.role === 'user').length === 1;
        },
        sessionId,
      );
      for (let n = 0; n < 100 && !sawSteer; n++) await page.waitForTimeout(30);
      assert.equal(sawSteer, true);
      assert.equal(rootRequests, 3);
      for (const response of pending.splice(0))
        response.end(
          protocolStream('chat-completions', { chunks: ['证据已核对，支持流式渲染。'] }),
        );
      await waitFor(
        page,
        async (id) =>
          (await window.limea.listMessages({ sessionId: id })).items.some(
            (m) => m.role === 'assistant' && m.status === 'complete',
          ),
        sessionId,
      );
      assert.equal(rootRequests, 4);
      await visible.locator('.cy-sidebar-toggle[data-side=right]').click();
      await visible.locator('.workspace-chat .chat-process-trigger').click();
      await visible.locator('[data-renderer="subagents"] .chat-tool-trigger').first().click();
      const detailsButton = visible.getByRole('button', { name: '查看详情', exact: true });
      await detailsButton.first().click();
      await page
        .locator('.subagent-panel')
        .getByRole('heading', { name: '检查流式渲染', exact: true })
        .waitFor();
      await page
        .locator('.subagent-panel')
        .getByText('证据已核对，支持流式渲染。', { exact: true })
        .waitFor();
      await page.screenshot({
        path: join(tmpdir(), 'limea-subagents-detail.png'),
        animations: 'disabled',
      });
      await panel.getByRole('button', { name: '返回任务列表', exact: true }).click();
      await panel.getByRole('heading', { name: /历史记录/ }).waitFor();
      await page.screenshot({
        path: join(tmpdir(), 'limea-subagents-task-list.png'),
        animations: 'disabled',
        timeout: 30000,
      });
      await panel.getByRole('button', { name: /检查流式渲染/ }).click();
      await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(1200, 850),
      );
      await panel.getByRole('heading', { name: '检查流式渲染', exact: true }).waitFor();
      assert.equal(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
        true,
        'narrow panel must not overflow horizontally',
      );
      await page.screenshot({
        path: join(tmpdir(), 'limea-subagents-narrow-panel.png'),
        animations: 'disabled',
        timeout: 30000,
      });
      await app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(2000, 1200),
      );
      await visible.locator('.sidebar-action-primary').click();
      await visible.getByRole('button', { name: '子代理', exact: true }).click();
      await panel.getByRole('heading', { name: '还没有子任务', exact: true }).waitFor();
      await visible.locator('.sidebar-session').first().click();
      const previous = (await page.evaluate(
        async (id) => window.limea.subagentRequest({ action: 'list', sessionId: id }),
        sessionId,
      )) as AgentSnapshot;
      followupAgentId = previous.tasks[0]!.agentId;
      await page.evaluate(async (id) => {
        await window.limea.setPermission({ sessionId: id, mode: 'request' });
        await window.limea.startRun({
          sessionId: id,
          requestKey: 'followup-after-permission-change',
          content: '沿原上下文继续核对',
          conversationMode: 'work',
        });
      }, sessionId);
      await waitFor(
        page,
        async (id) => {
          const snapshot = (await window.limea.subagentRequest({
            action: 'list',
            sessionId: id,
          })) as AgentSnapshot;
          const messages = await window.limea.listMessages({ sessionId: id });
          return (
            snapshot.tasks.length === 2 &&
            snapshot.tasks.every((t) => t.status === 'completed') &&
            messages.items.filter((m) => m.role === 'assistant' && m.status === 'complete')
              .length === 2
          );
        },
        sessionId,
      );
      assert.equal(childRequests, 2);
      const replayTexts = rootFollowupHistory.map((m) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      );
      const waitingReplies = replayTexts.flatMap((s, i) =>
        s.includes('调查已交给子代理，我在等待结果。') ? [i] : [],
      );
      const steerIndex = replayTexts.findIndex((s) => s.includes('同时检查取消行为'));
      assert.equal(waitingReplies.length, 2);
      assert.ok(
        waitingReplies[0]! < steerIndex && steerIndex < waitingReplies[1]!,
        JSON.stringify(replayTexts),
      );
      assert.equal(
        sawChildHistory,
        true,
        'followup must retain the child history after permission changes',
      );
      await visible.locator('.sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '子代理', exact: true })
        .click();
      await page
        .locator('.settings-page:visible')
        .getByText('全局并发数', { exact: true })
        .waitFor();
      await page.screenshot({ path: join(tmpdir(), 'limea-subagents-settings.png') });
      await page.locator('#agents-enabled').click();
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await page.getByText('子代理设置已保存', { exact: true }).waitFor();
      await app.close();
      app = undefined;
      page = await launch();
      const state = await page.evaluate(
        async (id) => ({
          snapshot: (await window.limea.subagentRequest({
            action: 'list',
            sessionId: id,
          })) as AgentSnapshot,
          settings: (await window.limea.subagentRequest({
            action: 'settings',
          })) as SubagentSettings,
          sessions: await window.limea.listSessions({ conversationMode: 'work' }),
        }),
        sessionId,
      );
      assert.equal(state.settings.enabled, false);
      assert.equal(state.snapshot.tasks[0]?.status, 'completed');
      assert.equal(state.sessions.items.length, 1);
      assert.equal(state.snapshot.waiting, false);
      await page.locator('.workspace-root:visible .sidebar-session').first().click();
      await page
        .locator('.workspace-root:visible')
        .getByRole('button', { name: '子代理', exact: true })
        .click();
      await page.locator('.subagent-task-row').first().click();
      await page
        .locator('.subagent-panel')
        .getByText('后续任务已完成。', { exact: true })
        .waitFor();
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error(logs.join('\n'));
      throw error;
    } finally {
      for (const response of pending) response.destroy();
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await rm(profile, { recursive: true, force: true });
    }
  },
);
