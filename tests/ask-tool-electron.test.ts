import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import type { DesktopApi } from '../src/shared/contracts/app';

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
  '真实桌面 Ask 卡片重载、键盘完整性、整批提交、设置快照及停止',
  { timeout: 120000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-ask-desktop-'));
    const requests: unknown[] = [];
    const errors: Error[] = [];
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requests.push(body);
        assert.ok(body.tools.some((tool) => tool.function?.name === 'Ask'));
        if (requests.length % 2 === 1) {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(
            readProtocolStream('chat-completions', input, {
              name: 'Ask',
              callId: `ask-${requests.length}`,
            }),
          );
          return;
        }
        const tool = body.messages.findLast((item) => item.role === 'tool');
        assert.deepEqual(JSON.parse(tool.content), {
          type: 'ask-answer',
          source: 'user',
          answers: [
            { id: 'env', selected: ['开发'] },
            { id: 'features', selected: ['日志'], custom: '保留七天' },
            { id: 'constructor', selected: [], custom: '修复优先' },
          ],
        });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(protocolStream('chat-completions', { chunks: ['已收到完整答案，继续任务'] }));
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
      await page.locator('.cy-composer textarea').fill('桌面询问测试');
      await page.locator('.cy-composer textarea').press('Enter');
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
        await page
          .locator('.cy-composer textarea')
          .evaluate((field: HTMLTextAreaElement) => field.readOnly),
        true,
      );
      await page.reload();
      await page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' }).click();
      card = page.locator('.ask-card');
      await card.waitFor();
      assert.equal(await card.getAttribute('data-question-id'), questionId);
      assert.equal(requests.length, 1, '重载不能重新请求模型或重复提问');
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0].sessionId,
      );
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: /^(常规|General)$/ }).click();
      const timeout = page.getByRole('combobox', { name: /询问回答时限|Question answer timeout/ });
      await timeout.click();
      await page.getByRole('option', { name: /^1 (分钟|minutes|min)$/ }).click();
      await page.waitForFunction(
        async () =>
          (await (window.limea as unknown as DesktopApi).getAskSettings()).askAnswerTimeoutMs ===
          60000,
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
      await card.locator('.ask-option').filter({ hasText: '开发' }).click();
      await card.locator('.ask-question').filter({ hasText: '选择观测能力' }).waitFor();
      await card.locator('.ask-option').filter({ hasText: '日志' }).click();
      await card.locator('textarea').fill('保留七天');
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/ask-tool-pending.png') });
      await card.locator('textarea').press('Enter');
      await card.locator('textarea').fill('修复优先');
      await card.locator('textarea').press('Enter');
      await card.waitFor({ state: 'hidden' });
      await page
        .getByTestId('chat')
        .getByText('已收到完整答案，继续任务', { exact: true })
        .waitFor();
      await page.locator('.chat-process-trigger[aria-expanded="false"]').click();
      await page.locator('.chat-tool[data-renderer="ask"] .chat-tool-trigger').click();
      await page.locator('.ask-history').getByText('保留七天', { exact: false }).waitFor();
      await page.reload();
      await page.locator('.sidebar-session').filter({ hasText: '桌面询问测试' }).click();
      await page.locator('.chat-process-trigger[aria-expanded="false"]').click();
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
      const secondId = await card.getAttribute('data-question-id');
      assert.notEqual(secondId, questionId);
      const second = await page.evaluate(
        (id) => (window.limea as unknown as DesktopApi).listQuestions(id),
        sessionId,
      );
      assert.equal(second[0].timeoutMs, 60000);
      await card.getByRole('button', { name: /停止本轮|Stop this run/ }).click();
      await card.waitFor({ state: 'hidden' });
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
          askAnswerTimeoutMs: 60000,
        },
      );
      assert.equal(requests.length, 3, '冷启动不重放旧问题');
      assert.deepEqual(errors, []);
    } finally {
      await application?.close();
      server.closeAllConnections();
      await new Promise<void>((accept) => server.close(() => accept()));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
