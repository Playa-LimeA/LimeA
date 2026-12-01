import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

test('桌面用量、归档重试与预算耗尽的持久化和重启', { timeout: 180000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-compact-ui-'));
  const requests: string[] = [];
  const archiveRequests: string[] = [];
  let normalRequests = 0;
  let summaryFailures = 0;
  const releaseFirstResponse = Promise.withResolvers<void>();
  const releaseFirstChunk = Promise.withResolvers<void>();
  const releaseSecondResponse = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(body);
    const summary = body.includes('请将以下历史整理为本会话的私有归档');
    if (summary) archiveRequests.push(body);
    if (summary && summaryFailures++ === 0) {
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'temporary rate limit' } }));
      return;
    }
    const text = summary ? '保留的旧对话摘要' : `桌面回答${++normalRequests}`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const isStreamingTest = !summary && normalRequests === 2;
    const options = {
      chunks: [text],
      ...(isStreamingTest ? { reasoning: ['想'.repeat(50), '想'.repeat(1150)] } : {}),
    };
    const complete = protocolStream('chat-completions', options).replace(
      '"prompt_tokens":10,"completion_tokens":3,"total_tokens":13',
      isStreamingTest
        ? '"prompt_tokens":8500,"completion_tokens":100,"total_tokens":8600'
        : '"prompt_tokens":8000,"completion_tokens":200,"total_tokens":8200',
    );
    if (isStreamingTest) {
      const first = protocolStream('chat-completions', {
        chunks: [],
        reasoning: ['想'.repeat(50)],
        finish: false,
      });
      const partial = protocolStream('chat-completions', { ...options, finish: false });
      response.write(first);
      await releaseFirstChunk.promise;
      response.write(partial.slice(first.length));
      await releaseSecondResponse.promise;
      response.end(complete.slice(partial.length));
    } else {
      if (!summary && normalRequests === 1) await releaseFirstResponse.promise;
      response.end(complete);
    }
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    for (let attempt = 0; ; attempt++) {
      try {
        await page.evaluate(() => window.limea.listModelServices());
        break;
      } catch (error) {
        if (attempt >= 100) throw error;
        await page.waitForTimeout(100);
      }
    }
    await page.evaluate(async (baseURL) => {
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === 'deepseek');
      if (!channel?.models[0]) throw new Error('test model unavailable');
      const model = channel.models[0];
      const api = window.limea as unknown as DesktopApi;
      await api.saveModelPreferences({
        ...(await api.getModelPreferences()),
        contextCompactionMode: 'index',
      });
      await window.limea.saveModelSettings({
        providerId: channel.providerId,
        name: 'Context test',
        protocol: 'chat-completions',
        baseURL,
        apiKey: 'test-only',
        makeActive: true,
        defaultOfferingId: model.offeringId,
        models: [
          {
            offeringId: model.offeringId,
            settings: { maxOutputTokens: 128, temperature: 0.25 },
            metadata: { contextWindow: 10000 },
          },
        ],
      });
    }, `http://127.0.0.1:${port}/v1`);
    await page.reload();
    const input = page.locator('.cy-composer textarea');
    const unknown = page.getByRole('button', { name: /上次上下文 --/ });
    await input.waitFor();
    assert.equal(await page.locator('.cy-composer__context-usage').count(), 0);
    for (let index = 1; index <= 3; index++) {
      await input.fill(`桌面问题${index}`);
      await input.press('Enter');
      if (index === 1) {
        await unknown.waitFor();
        assert.equal(await unknown.getAttribute('data-context-state'), 'unknown');
        releaseFirstResponse.resolve();
      }
      if (index === 2) {
        const estimated = page.getByRole('button', { name: /估算上下文/ });
        await estimated.waitFor();
        const initialProgress = Number(
          await estimated.locator('[role="progressbar"]').getAttribute('aria-valuenow'),
        );
        releaseFirstChunk.resolve();
        await page.waitForFunction(() => {
          const button = document.querySelector('[data-context-state="estimated"]');
          const progress = button?.querySelector('[role="progressbar"]');
          return Number(progress?.getAttribute('aria-valuenow')) > 82;
        });
        assert.ok(
          Number(await estimated.locator('[role="progressbar"]').getAttribute('aria-valuenow')) >
            initialProgress,
        );
        assert.equal(await estimated.locator('svg').count(), 1);
        assert.equal((await estimated.textContent())?.trim(), '');
        await estimated.hover();
        await page.getByRole('tooltip').getByText('估算值', { exact: true }).first().waitFor();
        await page.waitForFunction(() => {
          const panel = document.querySelector('.cy-composer__context-panel');
          return panel && getComputedStyle(panel).opacity === '1';
        });
        const colors = await page.evaluate(() => {
          const root = document.documentElement;
          const previous = root.style.getPropertyValue('--primary');
          root.style.setProperty('--primary', '#e85999');
          const dot = document.querySelector('.cy-composer__context-breakdown-dot');
          const segment = document.querySelector('.cy-composer__context-bar > span');
          const result = [dot, segment].map((element) =>
            element ? getComputedStyle(element).backgroundColor : '',
          );
          if (previous) root.style.setProperty('--primary', previous);
          else root.style.removeProperty('--primary');
          return result;
        });
        assert.deepEqual(colors, ['rgb(232, 89, 153)', 'rgb(232, 89, 153)']);
        await page.screenshot({ path: resolve('artifacts/context-usage-live.png') });
        releaseSecondResponse.resolve();
      }
      await page.getByTestId('chat').getByText(`桌面回答${index}`, { exact: true }).waitFor();
      const measured = page.getByRole('button', {
        name: index === 2 ? /上次上下文.*86\.0%/ : /上次上下文.*82\.0%/,
      });
      await measured.waitFor();
      assert.equal(await measured.getAttribute('data-context-state'), 'measured');
      if (index === 3) {
        await measured.focus();
        await page
          .getByRole('tooltip')
          .locator('.cy-composer__context-breakdown-row')
          .first()
          .waitFor();
        assert.equal(await page.getByText('上次实际值', { exact: true }).count(), 0);
        // 两行说明已移除；该渠道不上报缓存用量，命中率行不显示。
        assert.equal(await page.getByText('各项占比为估算值', { exact: true }).count(), 0);
        assert.equal(await page.locator('.cy-composer__context-cache').count(), 0);
        assert.equal(
          await page.getByText('上次模型请求的输入与输出用量', { exact: false }).count(),
          0,
        );
        await page.keyboard.press('Escape');
      }
    }
    assert.equal(normalRequests, 3);
    assert.ok(archiveRequests.length >= 3, '归档包含失败重试、材料页与入口');
    assert.ok(archiveRequests.some((body) => body.includes('原始记录材料页')));
    assert.ok(archiveRequests.some((body) => body.includes('会话入口：')));
    for (const body of archiveRequests) {
      const summaryRequest = JSON.parse(body) as {
        max_tokens: number;
        tools?: unknown;
        temperature?: number;
        messages: Array<{ role: string }>;
      };
      assert.ok(summaryRequest.max_tokens > 128);
      assert.ok(summaryRequest.max_tokens <= 1500);
      assert.equal(summaryRequest.tools, undefined);
      assert.equal(summaryRequest.temperature, 0.25);
      assert.ok(summaryRequest.messages.every((message) => message.role !== 'system'));
    }
    assert.ok(requests.at(-1)!.includes('保留的旧对话摘要'));
    assert.ok(!requests.at(-1)!.includes('桌面问题1'));
    assert.ok(requests.at(-1)!.includes('桌面问题2'));
    const successfulRequests = requests.length - 1;
    let usage;
    for (let attempt = 0; attempt < 100; attempt++) {
      usage = await page.evaluate(() =>
        (window.limea as unknown as DesktopApi).getUsageStats({ range: 'all' }),
      );
      if (usage.summary.totalRequests === requests.length) break;
      await page.waitForTimeout(50);
    }
    assert.equal(usage?.summary.totalRequests, requests.length);
    assert.equal(usage?.summary.successRequests, successfulRequests);
    assert.equal(usage?.summary.inputTokens, successfulRequests * 8000 + 500);
    assert.equal(usage?.summary.outputTokens, successfulRequests * 200 - 100);
    await page.screenshot({ path: resolve('artifacts/context-usage.png') });
    await app.close();
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const reopened = await app.firstWindow();
    reopened.setDefaultTimeout(30000);
    await reopened.locator('.sidebar-session').filter({ hasText: '桌面问题1' }).click();
    await reopened.getByRole('button', { name: /上下文.*82\.0%/ }).waitFor();
    await reopened.getByRole('button', { name: /上下文.*82\.0%/ }).hover();
    await reopened
      .getByRole('tooltip')
      .locator('.cy-composer__context-breakdown-row')
      .first()
      .waitFor();
    await reopened.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      const settings = await api.getModelPreferences();
      await api.saveModelPreferences({ ...settings, contextCompactThresholdPercent: 100 });
    });
    const beforeResume = requests.length;
    await reopened.locator('.cy-composer textarea').fill('桌面问题4');
    await reopened.locator('.cy-composer textarea').press('Enter');
    await reopened.getByTestId('chat').getByText('桌面回答4', { exact: true }).waitFor();
    assert.equal(requests.length, beforeResume + 1);
    assert.ok(requests.at(-1)!.includes('保留的旧对话摘要'));
    assert.ok(!requests.at(-1)!.includes('桌面问题1'));
    assert.ok(requests.at(-1)!.includes('桌面问题2'));
    await reopened.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      const settings = await api.getModelPreferences();
      await api.saveModelPreferences({ ...settings, contextCompactThresholdPercent: 10 });
    });
    await app.close();
    app = undefined;
    const databasePath = join(directory, 'storage/limea.sqlite');
    const budgetSessionId = 'compaction_budget';
    const database = await openDatabase({
      databasePath,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      database.store.createSession({
        sessionId: budgetSessionId,
        title: '归档预算验证',
        conversationMode: 'work',
      });
      // 已完成的长历史才能压缩；当前活跃输入不属于可归档边界。
      for (let ordinal = 0; ordinal < 2; ordinal++) {
        const runId = `${budgetSessionId}_${ordinal}`;
        database.store.beginRun({
          sessionId: budgetSessionId,
          runId,
          requestKey: runId,
          inputMessageId: `${runId}_input`,
          outputMessageId: `${runId}_output`,
          content: ordinal === 0 ? '长'.repeat(300000) : '保留最近一轮',
          conversationMode: 'work',
        });
        database.store.finishRun({
          runId,
          revision: 1,
          content: '已保存的回答',
          status: 'completed',
        });
      }
    } finally {
      database.close();
    }
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    let limited = await app.firstWindow();
    limited.setDefaultTimeout(30000);
    await limited.locator('.sidebar-session').filter({ hasText: '归档预算验证' }).click();
    const beforeLimit = requests.length;
    const beforeArchive = archiveRequests.length;
    const beforeNormal = normalRequests;
    const resumedInput = limited.locator('.cy-composer textarea');
    await resumedInput.fill('请继续');
    await resumedInput.press('Enter');
    await limited.getByText(/压缩请求达到本轮上限/).waitFor();
    assert.equal(archiveRequests.length - beforeArchive, 64, '整理不得突破单轮请求预算');
    assert.equal(normalRequests, beforeNormal, '未发布归档时不得继续普通模型请求');
    assert.equal(requests.length, beforeLimit + 64);
    await app.close();
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    limited = await app.firstWindow();
    await limited.locator('.sidebar-session').filter({ hasText: '归档预算验证' }).click();
    await limited.getByText(/压缩请求达到本轮上限/).waitFor();
    assert.equal(requests.length, beforeLimit + 64, '重启并打开会话不得重放模型请求');
    await app.close();
    app = undefined;
    const saved = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        saved
          .prepare('SELECT count(*) n FROM context_archive_pages WHERE session_id=?')
          .get(budgetSessionId)!.n,
        64,
      );
      assert.equal(
        saved
          .prepare('SELECT count(*) n FROM context_archive_heads WHERE session_id=?')
          .get(budgetSessionId)!.n,
        0,
      );
    } finally {
      saved.close();
    }
  } finally {
    releaseFirstResponse.resolve();
    releaseFirstChunk.resolve();
    releaseSecondResponse.resolve();
    await app?.close();
    server.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
