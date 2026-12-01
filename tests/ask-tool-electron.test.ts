import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream, stripRuntimeNotices } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';
import type { DesktopApi } from '../src/shared/contracts/app';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

const input = {
  questions: [
    {
      id: 'env',
      question: '选择部署环境',
      type: 'single',
      options: [{ label: '开发（推荐）', description: '先在开发环境验证' }, { label: '生产' }],
    },
    {
      id: 'features',
      question: '选择观测能力',
      type: 'multi',
      options: [{ label: '日志' }, { label: '指标' }],
    },
    { id: 'constructor', question: '补充实施说明', type: 'text', options: [] },
  ],
};

test(
  '真实桌面入驻询问：邀请后显示卡片，输入框自填作答并在同轮结束',
  { timeout: 90000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-onboarding-desktop-'));
    const requests: {
      tools?: { function: { name: string } }[];
      messages: { role: string; content: string }[];
    }[] = [];
    const errors: unknown[] = [];
    const questions = {
      questions: [
        {
          id: 'help',
          question: '希望我先帮你做什么？',
          type: 'single',
          options: [{ label: '规划' }, { label: '学习' }, { label: '开发' }],
        },
      ],
    };
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requests.push(body);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (requests.length === 1) {
          assert.deepEqual(
            body.tools.map((tool: { function: { name: string } }) => tool.function.name),
            ['Ask'],
          );
          assert.ok(!body.tool_choice || body.tool_choice === 'auto');
          const repeated = {
            questions: [{ ...questions.questions[0]!, question: '这道重复的题不应显示' }],
          };
          response.end(
            readProtocolStream('chat-completions', questions, {
              name: 'Ask',
              callId: 'onboarding',
              finish: false,
            }) +
              readProtocolStream('chat-completions', repeated, {
                name: 'Ask',
                callId: 'onboarding-repeated',
                chatToolIndex: 1,
              }),
          );
        } else {
          assert.equal(body.tools?.length ?? 0, 0);
          const results = body.messages.filter((m: { role: string }) => m.role === 'tool');
          assert.equal(results.length, 2);
          assert.deepEqual(JSON.parse(results[0].content).answers, [
            { id: 'help', selected: [], custom: '先帮我整理下周计划' },
          ]);
          assert.match(results[1].content, /ask-onboarding-already-issued/u);
          response.end(protocolStream('chat-completions', { chunks: ['好的，请提供下周安排。'] }));
        }
      } catch (error) {
        errors.push(error);
        response.writeHead(500);
        response.end('fixture failed');
      }
    });
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
        undefined,
        { timeout: 30000 },
      );
      const characterId = await page.evaluate(
        async (baseURL) => {
          const api = window.limea as unknown as DesktopApi;
          localStorage.setItem('limea.language', 'zh-CN');
          const channel = (await window.limea.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'minimax-cn')!;
          const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'onboarding-local',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            makeActive: true,
            apiKey: 'local-only',
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 256 } }],
          });
          await api.saveAskSettings({ askAnswerTimeoutMs: 30000 });
          return (await api.characterLibrary({ type: 'create', name: '入驻伙伴' })).characterId;
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      const root = page.locator('.workspace-root:visible');
      await root.getByRole('button', { name: '用户菜单' }).waitFor();
      await root.locator('.cy-mode-switch').getByText('Team', { exact: true }).click();
      await root.getByRole('textbox', { name: '公司名称' }).fill('入驻测试');
      await root.getByRole('button', { name: '创建公司' }).click();
      const invite = page.getByRole('dialog', { name: '邀请成员' });
      await invite.getByRole('checkbox', { name: '入驻伙伴', exact: true }).check();
      await invite.getByRole('button', { name: '确认邀请' }).click();
      const member = root
        .getByRole('navigation', { name: '团队会话' })
        .getByRole('button', { name: '入驻伙伴', exact: true });
      await member.click();
      await root.locator('.team-ask').waitFor();
      await page.evaluate(async (id) => {
        const api = window.limea as unknown as DesktopApi;
        const character = await api.characterLibrary({ type: 'get', characterId: id });
        await api.characterLibrary({
          type: 'save',
          characterId: id,
          expectedRevision: character.revision,
          name: character.name,
          description: '等待入驻作答时保存的新修订',
          texts: character.texts,
        });
      }, characterId);
      const modes = root.locator('.cy-mode-switch');
      await modes.getByText('Work', { exact: true }).click();
      await modes.getByText('Team', { exact: true }).click();
      await member.click();
      await root.locator('.team-ask').waitFor();
      const upgrade = root.getByRole('button', { name: '升级至修订 2' });
      await upgrade.waitFor();
      assert.equal(await upgrade.isDisabled(), true);
      const composer = root.getByPlaceholder('也可以直接输入回答');
      assert.equal(await composer.isDisabled(), false);
      await composer.fill('先帮我整理下周计划');
      await composer.press('Enter');
      await root.getByRole('log').getByText('好的，请提供下周安排。', { exact: true }).waitFor();
      await t.waitFor(async () => assert.equal(await root.locator('.team-ask').count(), 0));
      await t.waitFor(async () => assert.equal(await upgrade.isEnabled(), true));
      const settled = root.locator('.team-ask-settled');
      assert.equal(await settled.count(), 1);
      await settled.getByText('希望我先帮你做什么？', { exact: true }).waitFor();
      await settled.getByText('先帮我整理下周计划', { exact: true }).waitFor();
      const messages = await page.evaluate(async () => {
        const api = window.limea as unknown as DesktopApi;
        const room = (await api.listTeamDirectChats()).find(
          (c) => c.characterId !== 'builtin:blank',
        )!;
        return (await api.listMessages({ sessionId: room.sessionId, limit: 20 })).items;
      });
      assert.equal(new Set(messages.map((m) => m.runId)).size, 1);
      assert.equal(messages.filter((m) => m.role === 'user').length, 1);
      assert.equal(requests.length, 2);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test(
  '真实桌面 Ask 后台待答、重载、Esc 回退、整批提交、设置失败、倒计时、停止与超时回显',
  { timeout: 120000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-ask-desktop-'));
    await seedProcessDensity(directory, 'compact');
    const releaseFirstQuestion = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    const errors: Error[] = [];
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requests.push(body);
        assert.ok(body.tools.some((tool) => tool.function?.name === 'Ask'));
        const messages = stripRuntimeNotices(body.messages);
        if (messages.at(-1)?.role !== 'tool') {
          if (requests.length === 1) await releaseFirstQuestion.promise;
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(
            readProtocolStream('chat-completions', input, {
              name: 'Ask',
              callId: `ask-${requests.length}`,
            }),
          );
          return;
        }
        const tool = messages.findLast((item) => item.role === 'tool');
        assert.ok(tool && typeof tool.content === 'string');
        const result = JSON.parse(tool.content);
        assert.deepEqual(
          result,
          result.source === 'timeout'
            ? { type: 'ask-answer', source: 'timeout', answers: [] }
            : {
                type: 'ask-answer',
                source: 'user',
                answers: [
                  { id: 'env', selected: ['开发'], note: '仅在开发环境验证' },
                  { id: 'features', selected: ['日志'], custom: '其他观测' },
                  { id: 'constructor', selected: [], custom: '修复优先' },
                ],
              },
        );
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          protocolStream('chat-completions', {
            chunks: [
              result.source === 'timeout' ? '回答超时，继续任务' : '已收到完整答案，继续任务',
            ],
          }),
        );
      } catch (error) {
        errors.push(error as Error);
        response.writeHead(500);
        response.end('fixture error');
      }
    });
    let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
    const launch = async () => {
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
      };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env: environment,
      });
      application.process().stdout?.on('data', (chunk) => process.stdout.write(chunk));
      application.process().stderr?.on('data', (chunk) => process.stderr.write(chunk));
      const page = await application.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
        undefined,
        { timeout: 30000 },
      );
      await page.evaluate(() => (window.limea as unknown as DesktopApi).getSkills());
      return page;
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let page = await launch();
      await application!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1360, 960),
      );
      await page.evaluate(
        async (url) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'minimax-cn')!;
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'Ask local test',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL: url,
            makeActive: true,
            apiKey: 'ask-local-test-only',
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await page.waitForFunction(() => {
        const field = document.querySelector<HTMLTextAreaElement>('.cy-composer textarea');
        return field && !field.disabled && !field.readOnly;
      });
      assert.deepEqual(
        await page.evaluate(() => (window.limea as unknown as DesktopApi).getAskSettings()),
        {
          askAnswerTimeoutMs: null,
        },
      );
      const invalidSettings = await page.evaluate(async () => {
        try {
          await (window.limea as unknown as DesktopApi).saveAskSettings({
            askAnswerTimeoutMs: 1,
          } as unknown as Parameters<DesktopApi['saveAskSettings']>[0]);
          return 'unexpected-success';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      assert.match(invalidSettings, /询问设置字段无效/);
      await page.locator('.cy-composer textarea').fill('桌面询问测试');
      await page.locator('.cy-composer textarea').press('Enter');
      const sessionRow = () => page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' });
      const waitingForAnswer = () =>
        sessionRow()
          .locator('.sidebar-session-attention')
          .filter({ hasText: /^待回答$/ });
      await sessionRow().and(page.locator('[data-selected="true"]')).waitFor();
      await page.locator('.sidebar-action-primary').click();
      await sessionRow().and(page.locator('[data-selected="false"]')).waitFor();
      releaseFirstQuestion.resolve();
      await waitingForAnswer().waitFor();
      assert.equal(await page.locator('.ask-card').isVisible(), false);

      await page.reload();
      await waitingForAnswer().waitFor();
      await sessionRow().click();
      let card = page.locator('.ask-card');
      await card.waitFor();
      const questionId = await card.getAttribute('data-question-id');
      assert.ok(questionId);
      const invalid = await page.evaluate(async (id) => {
        try {
          await (window.limea as unknown as DesktopApi).answerQuestion({
            questionId: id,
            answers: [
              { id: 'env', selected: ['不存在的选项'] },
              { id: 'features', selected: [] },
              { id: 'constructor', selected: [] },
            ],
          });
          return 'unexpected-success';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      }, questionId);
      assert.match(invalid, /ask-answer-invalid/);
      assert.equal(
        await page.locator('.cy-composer textarea').isVisible(),
        false,
        '询问卡出现时输入框收起',
      );
      const note = card.locator(`.ask-body > textarea[id="ask-custom-${questionId}"]`);
      const otherAnswer = card.locator('.ask-other-option textarea');
      assert.equal(await note.count(), 0, '未选择选项时不显示补充说明');
      assert.equal(await otherAnswer.isEditable(), true, '其他默认可直接输入');
      await card.getByRole('radio', { name: /开发/ }).check();
      await note.fill('收起前的草稿');
      assert.equal(
        await card
          .getByRole('button', {
            name: /^(清除本题答案|Clear this answer|停止本轮|Stop this run)$/,
          })
          .count(),
        0,
      );
      await card.locator('.ask-collapse').click();
      await card.waitFor({ state: 'hidden' });
      await page.locator('.ask-resume').waitFor();
      await waitingForAnswer().waitFor();
      assert.equal(
        await page.locator('.cy-composer textarea').isVisible(),
        false,
        '收起询问卡后输入框保持隐藏',
      );
      await page.locator('.ask-resume').click();
      await card.waitFor();
      assert.equal(await card.getAttribute('data-question-id'), questionId);
      assert.equal(await note.inputValue(), '收起前的草稿', '收起不丢失草稿');
      await note.fill('Esc 不取消首题草稿');
      await note.press('Escape');
      await writeFile(join(directory, 'settings', 'ask.json'), '{broken');
      await page.reload();
      await page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' }).click();
      card = page.locator('.ask-card');
      await card.waitFor();
      assert.equal(await card.getAttribute('data-question-id'), questionId);
      assert.equal(await note.count(), 0, '重载后恢复为未选择的状态');
      assert.equal(await otherAnswer.inputValue(), '');
      const state = new DatabaseSync(join(directory, 'storage', 'limea.sqlite'), {
        readOnly: true,
      });
      try {
        const saved = state
          .prepare(
            'SELECT q.status AS question_status,r.status AS run_status FROM tool_questions q JOIN runs r ON r.run_id=q.run_id WHERE q.question_id=?',
          )
          .get(questionId);
        assert.equal(saved.question_status, 'pending', '首题 Esc 后问题仍可回答');
        assert.equal(saved.run_status, 'running', '首题 Esc 不能停止整轮');
      } finally {
        state.close();
      }
      assert.equal(requests.length, 1, '重载不能重新请求模型或重复提问');
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0].sessionId,
      );
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: /^(偏好设置|Preferences)$/ }).click();
      const timeout = page.getByRole('combobox', { name: /询问回答时限|Question answer timeout/ });
      await page
        .getByRole('alert')
        .filter({ hasText: /无法读取或保存询问设置|Could not load or save question settings/ })
        .waitFor();
      assert.equal(await timeout.isDisabled(), true);
      assert.match(await timeout.innerText(), /不限时|No timeout/);
      await writeFile(
        join(directory, 'settings', 'ask.json'),
        JSON.stringify({ askAnswerTimeoutMs: null }),
      );
      await page
        .locator('.settings-page:visible')
        .getByRole('button', { name: /^(重试|Retry)$/ })
        .click();
      await timeout.click();
      await page.getByRole('option', { name: /^30 (秒|seconds)$/ }).click();
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getAskSettings()).askAnswerTimeoutMs ===
          30000,
      );
      const pending = await page.evaluate(
        (id) => (window.limea as unknown as DesktopApi).listQuestions(id),
        sessionId,
      );
      assert.equal(pending[0].timeoutMs, null, '修改设置不得追溯正在等待的问题');
      await page.locator('.settings-back').click();
      card = page.locator('.ask-card');
      await card.waitFor();
      await card.locator('.ask-pager button').last().click();
      await card.locator('.ask-pager button').last().click();
      await card.locator('textarea').fill('备注');
      await card.locator('textarea').press('Enter');
      await card.locator('.ask-question').filter({ hasText: '选择部署环境' }).waitFor();
      assert.equal(requests.length, 1, '最后一题 Enter 不能绕过未完成题目');
      assert.equal(await card.locator('.ask-option').count(), 3);
      await card.getByRole('radio', { name: /开发/ }).check();
      assert.equal(await note.isVisible(), true, '选中的普通选项在列表下方显示补充说明');
      await note.fill('旧选项的说明');
      const production = card.getByRole('radio', { name: /生产/ });
      await production.check();
      assert.equal(await note.inputValue(), '', '单选改选时不沿用上一项的补充说明');
      await otherAnswer.focus();
      assert.equal(await production.isChecked(), true, '聚焦其他的输入框不改变选择');
      await otherAnswer.fill('自填环境');
      assert.equal(await card.locator('.ask-other-option input').isChecked(), true);
      assert.equal(await production.isChecked(), false, '直接输入其他时替换单选答案');
      assert.equal(await note.count(), 0, '选中其他时隐藏补充说明');
      await card.locator('.ask-option').filter({ hasText: '开发' }).click();
      await card.locator('.ask-question').filter({ hasText: '选择部署环境' }).waitFor();
      assert.equal(await otherAnswer.inputValue(), '', '单选切回普通选项后清空自填答案');
      assert.equal(await note.inputValue(), '');
      await note.fill('仅在开发环境验证');
      await note.press('Enter');
      await card.locator('.ask-question').filter({ hasText: '选择观测能力' }).waitFor();
      await card.getByRole('checkbox', { name: '日志' }).check();
      await note.fill('保留七天');
      const metrics = card.getByRole('checkbox', { name: '指标' });
      await metrics.check();
      assert.equal(await note.inputValue(), '保留七天', '多选题共用同一个说明框');
      await metrics.uncheck();
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/ask-tool-pending.png') });
      const other = card.locator('.ask-other-option input');
      await otherAnswer.fill('其他观测');
      assert.equal(await other.isChecked(), true, '直接输入其他时自动勾选');
      assert.equal(await note.count(), 0, '多选勾上其他时也隐藏补充说明');
      await other.uncheck();
      assert.equal(await note.inputValue(), '保留七天', '取消其他后恢复补充说明草稿');
      await otherAnswer.fill('其他观测');
      await otherAnswer.press('Enter');
      await card.locator('textarea').fill('修复优先');
      await card.locator('textarea').press('Escape');
      await card.locator('.ask-question').filter({ hasText: '选择观测能力' }).waitFor();
      assert.equal(requests.length, 1, '末题 Esc 回退，不取消或提交');
      await otherAnswer.press('Enter');
      assert.equal(await card.locator('textarea').inputValue(), '修复优先');
      await card.locator('textarea').press('Enter');
      await waitingForAnswer().waitFor({ state: 'hidden' });
      await card.waitFor({ state: 'hidden' });
      await page.locator('.cy-composer textarea').waitFor({ state: 'visible' });
      await page
        .getByTestId('chat')
        .getByText('已收到完整答案，继续任务', { exact: true })
        .waitFor();
      await page.locator('.chat-process-trigger[aria-expanded="false"]').click();
      await page.locator('.chat-summary[aria-expanded="false"]').click();
      await page.locator('.chat-tool[data-renderer="ask"] .chat-tool-trigger').click();
      await page.locator('.ask-history').getByText('仅在开发环境验证', { exact: false }).waitFor();
      await page.locator('.ask-history').getByText('其他观测', { exact: false }).waitFor();
      await page.reload();
      await page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' }).click();
      await page.locator('.chat-process-trigger[aria-expanded="false"]').click();
      await page.locator('.chat-summary[aria-expanded="false"]').click();
      await page.locator('.chat-tool[data-renderer="ask"][data-status="succeeded"]').waitFor();
      await page.locator('.chat-tool[data-renderer="ask"] .chat-tool-trigger').click();
      await page.locator('.ask-history').getByText('修复优先', { exact: false }).waitFor();
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.readOnly,
      );
      await page.locator('.cy-composer textarea').fill('取消询问测试');
      await page.locator('.cy-composer textarea').press('Enter');
      card = page.locator('.ask-card');
      await card.waitFor();
      await waitingForAnswer().waitFor();
      const secondId = await card.getAttribute('data-question-id');
      assert.notEqual(secondId, questionId);
      const second = await page.evaluate(
        (id) => (window.limea as unknown as DesktopApi).listQuestions(id),
        sessionId,
      );
      assert.equal(second[0].timeoutMs, 30000);
      const initialSeconds = Number.parseInt(await card.locator('.ask-countdown').innerText());
      await page.evaluate(() => {
        const label = document.querySelector('.ask-countdown')!;
        const values = [Number.parseInt(label.textContent!)];
        const observer = new MutationObserver(() =>
          values.push(Number.parseInt(label.textContent!)),
        );
        observer.observe(label, { childList: true, characterData: true, subtree: true });
        Reflect.set(window, 'limeaAskCountdownReview', { observer, values });
      });
      await application!.evaluate(
        ({ ipcMain }, { channel, question }) => {
          Reflect.set(process, 'limeaAskReviewPolls', 0);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => {
            Reflect.set(
              process,
              'limeaAskReviewPolls',
              Reflect.get(process, 'limeaAskReviewPolls') + 1,
            );
            // 模拟轮询校正后的剩余值增大，同批卡片的本地倒计时不得重新起算。
            return [{ ...question, remainingMs: 300000 }];
          });
        },
        { channel: DESKTOP_IPC.listQuestions, question: second[0] },
      );
      await page.waitForFunction(
        (initial) =>
          Number.parseInt(document.querySelector('.ask-countdown')?.textContent ?? '') <=
          initial - 3,
        initialSeconds,
      );
      const countdown = await page.evaluate(() => {
        const sample = Reflect.get(window, 'limeaAskCountdownReview');
        sample.observer.disconnect();
        Reflect.deleteProperty(window, 'limeaAskCountdownReview');
        return sample.values as number[];
      });
      assert.ok(countdown.length >= 3);
      assert.ok(
        countdown.every((value, index) => index === 0 || value < countdown[index - 1]),
        '轮询不重置或回跳倒计时',
      );
      assert.ok(
        (await application!.evaluate(() => Reflect.get(process, 'limeaAskReviewPolls'))) >= 3,
      );

      await page.evaluate(
        (runId) => (window.limea as unknown as DesktopApi).cancelRun(runId),
        second[0].runId,
      );
      await card.waitFor({ state: 'hidden' });
      await waitingForAnswer().waitFor({ state: 'hidden' });
      await page.waitForFunction(
        async (id) =>
          (await (window.limea as unknown as DesktopApi).listMessages({ sessionId: id })).items
            .filter((item) => item.role === 'assistant')
            .at(-1)?.status === 'interrupted',
        sessionId,
      );
      assert.equal(requests.length, 3, '取消不请求下一步模型');
      const db = new DatabaseSync(join(directory, 'storage', 'limea.sqlite'), { readOnly: true });
      try {
        assert.equal(
          db.prepare('SELECT status FROM tool_questions WHERE question_id=?').get(secondId).status,
          'cancelled',
        );
        const tool = db
          .prepare('SELECT status,result_json FROM tool_executions WHERE execution_id=?')
          .get(secondId);
        assert.equal(tool.status, 'cancelled');
        assert.equal(tool.result_json, null);
      } finally {
        db.close();
      }
      await application!.close();
      application = undefined;
      page = await launch();
      assert.deepEqual(
        await page.evaluate(() => (window.limea as unknown as DesktopApi).getAskSettings()),
        {
          askAnswerTimeoutMs: 30000,
        },
      );
      assert.equal(requests.length, 3, '冷启动不重放旧问题');
      await sessionRow().waitFor();
      assert.equal(await waitingForAnswer().isVisible(), false);
      await page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' }).click();
      await page.waitForFunction(() => {
        const field = document.querySelector<HTMLTextAreaElement>('.cy-composer textarea');
        return field && !field.disabled && !field.readOnly;
      });
      await page.locator('.cy-composer textarea').fill('等待询问超时');
      await page.locator('.cy-composer textarea').press('Enter');
      card = page.locator('.ask-card');
      await card.waitFor();
      assert.notEqual(await card.getAttribute('data-question-id'), secondId);
      assert.ok(
        Number.parseInt(await card.locator('.ask-countdown').innerText()) <= 30,
        '新批次重建倒计时',
      );
      await waitingForAnswer().waitFor();
      await card.waitFor({ state: 'hidden', timeout: 45000 });
      await waitingForAnswer().waitFor({ state: 'hidden' });
      await page.getByTestId('chat').getByText('回答超时，继续任务', { exact: true }).waitFor();
      await page.locator('.chat-process-trigger[aria-expanded="false"]').last().click();
      await page.locator('.chat-summary[aria-expanded="false"]').last().click();
      await page
        .locator('.chat-tool[data-renderer="ask"][data-status="succeeded"]')
        .last()
        .locator('.chat-tool-trigger')
        .click();
      const history = page.locator('.ask-history').last();
      assert.equal(
        await history
          .getByText(/^(用户未在时限内提交回答|No answer was submitted before the deadline)$/)
          .count(),
        1,
      );
      assert.equal(await history.getByText(/^(未回答|Unanswered)$/).count(), 3);
      assert.equal(requests.length, 5, '超时返回空答案后继续模型，不重复提问');

      await page.locator('.cy-composer textarea').fill('冷启动前待答');
      await page.locator('.cy-composer textarea').press('Enter');
      await waitingForAnswer().waitFor();
      await application!.close();
      application = undefined;
      page = await launch();
      await sessionRow().waitFor();
      assert.deepEqual(
        await page.evaluate(() =>
          (window.limea as unknown as DesktopApi).listWorkSessionAttention(),
        ),
        [],
      );
      assert.equal(await waitingForAnswer().isVisible(), false);
      assert.equal(requests.length, 6, '后台重启结束遗留等待且不重放问题');
      assert.deepEqual(errors, []);
    } finally {
      releaseFirstQuestion.resolve();
      await application?.close();
      server.closeAllConnections();
      await new Promise<void>((accept) => server.close(() => accept()));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
