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
import { seedProcessDensity } from './fixtures/process-density.ts';
import { openWorkspaceLauncher } from './fixtures/workspace-launcher.ts';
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
  async (t) => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-subagents-ui-'));
    await seedProcessDensity(profile, 'compact');
    const pending: ServerResponse[] = [];
    let rootRequests = 0;
    let childRequests = 0;
    const budgets: unknown[] = [];
    let sawSteer = false;
    let followupAgentId = '';
    let sawChildHistory = false;
    let customPresetId = '';
    let sawPresetCatalog = false;
    let sawCustomInstructions = false;
    let leakedInstructions = false;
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
        sawCustomInstructions ||= body.includes('CUSTOM_SUBAGENT_INSTRUCTIONS');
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
      sawPresetCatalog ||= body.includes(customPresetId) && body.includes('检查文案中的拼写与表达');
      leakedInstructions ||= body.includes('CUSTOM_SUBAGENT_INSTRUCTIONS');
      if (rootRequests === 5) rootFollowupHistory = input.messages;
      sawSteer ||= body.includes('同时检查取消行为');
      response.end(
        rootRequests === 1
          ? readProtocolStream(
              'chat-completions',
              { title: '检查流式渲染', task: '调查现有实现并报告证据', presetId: customPresetId },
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
      LIMEA_SKIP_FIRST_LAUNCH: '1',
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
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '子代理', exact: true })
        .click();
      const createPage = page.locator('.settings-page:visible');
      await createPage.getByRole('button', { name: '新建子代理', exact: true }).click();
      await createPage.getByRole('textbox', { name: '名称', exact: true }).fill('文案校对');
      await createPage
        .getByRole('textbox', { name: '简短描述', exact: true })
        .fill('检查文案中的拼写与表达');
      await createPage
        .getByRole('textbox', { name: '任务指导', exact: true })
        .fill('CUSTOM_SUBAGENT_INSTRUCTIONS：报告证据、改动和验证结果。');
      await createPage.getByRole('combobox', { name: '模型', exact: true }).click();
      await page.getByRole('option').nth(1).click();
      await createPage.locator('summary').filter({ hasText: '文件' }).click();
      await createPage.getByRole('switch', { name: '写入文件', exact: true }).click();
      await createPage.getByRole('button', { name: '保存设置', exact: true }).click();
      await createPage.getByRole('button', { name: '编辑文案校对', exact: true }).waitFor();
      const custom = await page.evaluate(async () =>
        (
          (await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings
        ).presets.find((preset) => preset.name === '文案校对')!,
      );
      customPresetId = custom.id;
      assert.ok(custom.modelId);
      assert.ok(custom.tools.includes('Write'));
      await page.locator('.settings-back:visible').click();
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
      // 父任务进入等待时，子任务可能还在排队，尚未发出模型请求。
      await t.waitFor(
        () => assert.equal(pending.length, 1, '首个子代理请求应到达模拟服务并保持挂起'),
        { timeout: 5000 },
      );
      assert.equal(rootRequests, 2);
      assert.equal(childRequests, 1);
      assert.deepEqual(budgets, [6144, 6144, 6144]);
      const sessionId = await page.evaluate(
        async () =>
          (await window.limea.listSessions({ conversationMode: 'work' })).items[0]!.sessionId,
      );
      const visible = page.locator('.workspace-root:visible');
      const panel = visible.locator('.subagent-panel');
      const launcher = await openWorkspaceLauncher(page);
      await launcher.getByRole('button', { name: '子代理', exact: true }).click();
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
      // 运行中发送进入会话队列，点“引导”在下一次模型请求中纳入，不打断等待子代理。
      await page.locator('.workspace-root:visible .cy-composer textarea').fill('同时检查取消行为');
      await page.locator('.workspace-root:visible .cy-composer textarea').press('Enter');
      await page
        .locator('.workspace-root:visible .cy-input-queue__item', { hasText: '同时检查取消行为' })
        .getByRole('button', { name: '引导' })
        .click();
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
      await visible.locator('.workspace-chat button.chat-summary[aria-expanded="false"]').click();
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
      const settingsPage = page.locator('.settings-page:visible');
      assert.equal(await settingsPage.locator('.subagent-settings-preset').count(), 4);
      const initialSettings = await page.evaluate(
        async () =>
          (await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings,
      );
      const initialPreset = initialSettings.presets.find((preset) => preset.id === 'explore')!;
      await settingsPage.locator('[data-preset="explore"]').click();
      await settingsPage.locator('summary').filter({ hasText: '文件' }).click();
      await settingsPage.getByRole('textbox', { name: '名称', exact: true }).fill('未保存的探索');
      await settingsPage.getByRole('switch', { name: '写入文件', exact: true }).click();
      await settingsPage.getByRole('button', { name: '返回子代理', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: '继续编辑' }).click();
      assert.equal(
        await settingsPage.getByRole('textbox', { name: '名称', exact: true }).inputValue(),
        '未保存的探索',
      );
      await settingsPage.getByRole('button', { name: '取消', exact: true }).click();
      const afterCancel = await page.evaluate(
        async () =>
          (await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings,
      );
      assert.deepEqual(afterCancel, initialSettings, 'cancel must not persist draft permissions');
      await settingsPage.locator('[data-preset="explore"]').click();
      await settingsPage.locator('summary').filter({ hasText: '文件' }).click();
      assert.equal(
        await settingsPage.getByRole('textbox', { name: '名称', exact: true }).inputValue(),
        initialPreset.name,
      );
      assert.equal(
        await settingsPage.getByRole('switch', { name: '写入文件', exact: true }).isChecked(),
        initialPreset.tools.includes('Write'),
      );
      await settingsPage.getByRole('textbox', { name: '名称', exact: true }).fill('探索测试');
      await settingsPage
        .getByRole('textbox', { name: '任务指导', exact: true })
        .fill('验证设置草稿、工具权限与重启恢复。');
      await settingsPage.getByRole('switch', { name: '写入文件', exact: true }).click();
      await settingsPage.getByRole('combobox', { name: '模型', exact: true }).click();
      await page.getByRole('option').nth(1).click();
      await settingsPage.getByRole('button', { name: '保存设置', exact: true }).click();
      await settingsPage.locator('[data-preset="explore"]').waitFor();
      const savedSettings = await page.evaluate(
        async () =>
          (await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings,
      );
      const savedPreset = savedSettings.presets.find((preset) => preset.id === 'explore')!;
      assert.equal(savedPreset.name, '探索测试');
      assert.ok(savedPreset.modelId);
      assert.equal(savedPreset.reasoningLevel, null);
      assert.equal(savedPreset.tools.includes('Write'), !initialPreset.tools.includes('Write'));
      assert.deepEqual(
        savedSettings.presets.filter((preset) => preset.id !== 'explore'),
        initialSettings.presets.filter((preset) => preset.id !== 'explore'),
      );
      await settingsPage
        .getByRole('button', { name: '复制General assistant为新子代理', exact: true })
        .click();
      assert.equal(
        await settingsPage.getByRole('textbox', { name: '任务指导', exact: true }).inputValue(),
        savedSettings.presets.find((preset) => preset.id === 'execute')!.instructions,
      );
      await settingsPage.getByRole('textbox', { name: '名称', exact: true }).fill('文案校对');
      await settingsPage.getByRole('alert').filter({ hasText: '名称已存在' }).waitFor();
      assert.equal(
        await settingsPage.getByRole('button', { name: '保存设置', exact: true }).isEnabled(),
        false,
      );
      await settingsPage.getByRole('textbox', { name: '名称', exact: true }).fill('通用副本');
      await settingsPage.getByRole('button', { name: '保存设置', exact: true }).click();
      await settingsPage.getByRole('button', { name: '编辑通用副本', exact: true }).waitFor();
      const copy = await page.evaluate(async () =>
        (
          (await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings
        ).presets.find((preset) => preset.name === '通用副本')!,
      );
      assert.notEqual(copy.id, 'execute');
      assert.deepEqual(
        copy.tools,
        savedSettings.presets.find((preset) => preset.id === 'execute')!.tools,
      );
      await settingsPage.getByRole('button', { name: '编辑通用副本', exact: true }).click();
      await settingsPage
        .getByRole('textbox', { name: '简短描述', exact: true })
        .fill('处理综合任务的自定义副本');
      await settingsPage.getByRole('button', { name: '保存设置', exact: true }).click();
      await settingsPage.getByRole('button', { name: '编辑通用副本', exact: true }).waitFor();
      await settingsPage.getByRole('button', { name: '删除文案校对', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      await settingsPage.getByRole('button', { name: '删除文案校对', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: '删除子代理', exact: true })
        .click();
      await settingsPage
        .getByRole('button', { name: '编辑文案校对', exact: true })
        .waitFor({ state: 'hidden' });
      assert.equal(sawPresetCatalog, true);
      assert.equal(sawCustomInstructions, true);
      assert.equal(leakedInstructions, false);
      await settingsPage.getByRole('combobox', { name: '全局并发数', exact: true }).click();
      await page.getByRole('option', { name: '4', exact: true }).click();
      await waitFor(
        page,
        async () =>
          ((await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings)
            .concurrency === 4,
      );
      await settingsPage.locator('#agents-enabled').click();
      await waitFor(
        page,
        async () =>
          !((await window.limea.subagentRequest({ action: 'settings' })) as SubagentSettings)
            .enabled,
      );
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
      assert.equal(state.settings.concurrency, 4);
      assert.equal(
        state.settings.presets.some((preset) => preset.id === customPresetId),
        false,
      );
      assert.equal(
        state.settings.presets.find((preset) => preset.id === copy.id)?.description,
        '处理综合任务的自定义副本',
      );
      assert.deepEqual(
        state.settings.presets.find((preset) => preset.id === 'explore'),
        savedPreset,
      );
      assert.equal(state.snapshot.tasks[0]?.status, 'completed');
      assert.equal(state.snapshot.tasks[0]?.preset.id, customPresetId);
      assert.equal(state.snapshot.tasks[0]?.preset.instructions, custom.instructions);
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
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '子代理', exact: true })
        .click();
      const failurePage = page.locator('.settings-page:visible');
      await failurePage.getByRole('button', { name: '编辑通用副本', exact: true }).waitFor();
      await app.evaluate(({ ipcMain }, saved) => {
        ipcMain.removeHandler('limea:subagents:request');
        ipcMain.handle('limea:subagents:request', (_event, input) => {
          if (input.action === 'settings') return saved;
          throw new Error('custom-subagent-save-failed');
        });
      }, state.settings);
      await failurePage.getByRole('button', { name: '新建子代理', exact: true }).click();
      await failurePage.getByRole('textbox', { name: '名称', exact: true }).fill('保存失败草稿');
      await failurePage
        .getByRole('textbox', { name: '简短描述', exact: true })
        .fill('失败时不丢失输入');
      await failurePage.getByRole('button', { name: '保存设置', exact: true }).click();
      await failurePage.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
      assert.equal(
        await failurePage.getByRole('textbox', { name: '名称', exact: true }).inputValue(),
        '保存失败草稿',
      );
      await failurePage.getByRole('button', { name: '取消', exact: true }).click();
      await failurePage.getByRole('button', { name: '删除通用副本', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: '删除子代理', exact: true })
        .click();
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      await failurePage.getByRole('button', { name: '编辑通用副本', exact: true }).waitFor();
      assert.equal(
        await failurePage.getByRole('button', { name: '编辑通用副本', exact: true }).count(),
        1,
      );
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
