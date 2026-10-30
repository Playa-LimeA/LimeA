import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

test('桌面展示真实用量并在阈值触发后保存摘要', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-compact-ui-'));
  const requests: string[] = [];
  let normalRequests = 0;
  let summaryFailures = 0;
  const releaseFirstResponse = Promise.withResolvers<void>();
  const releaseFirstChunk = Promise.withResolvers<void>();
  const releaseSecondResponse = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push(body);
    const summary = body.includes('请将以下历史压缩成供后续对话继续使用的准确摘要');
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
          .getByText('各项占比为估算值', { exact: true })
          .first()
          .waitFor();
        assert.equal(await page.getByText('上次实际值', { exact: true }).count(), 0);
        assert.ok((await page.locator('.cy-composer__context-breakdown-row').count()) > 0);
        assert.equal(
          await page.getByText('上次模型请求的输入与输出用量', { exact: false }).count(),
          0,
        );
        await page.keyboard.press('Escape');
      }
    }
    assert.equal(requests.length, 5);
    assert.ok(requests[2]!.includes('请将以下历史压缩成供后续对话继续使用的准确摘要'));
    assert.ok(requests[3]!.includes('请将以下历史压缩成供后续对话继续使用的准确摘要'));
    const summaryRequest = JSON.parse(requests[2]!) as {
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
    assert.ok(requests[4]!.includes('保留的旧对话摘要'));
    assert.ok(!requests[4]!.includes('桌面问题1'));
    assert.ok(requests[4]!.includes('桌面问题2'));
    let usage;
    for (let attempt = 0; attempt < 100; attempt++) {
      usage = await page.evaluate(() =>
        (window.limea as unknown as DesktopApi).getUsageStats({ range: 'all' }),
      );
      if (usage.summary.totalRequests === 5) break;
      await page.waitForTimeout(50);
    }
    assert.equal(usage?.summary.totalRequests, 5);
    assert.equal(usage?.summary.successRequests, 4);
    assert.equal(usage?.summary.inputTokens, 32500);
    assert.equal(usage?.summary.outputTokens, 700);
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
      .getByText('各项占比为估算值', { exact: true })
      .first()
      .waitFor();
    await reopened.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      const settings = await api.getModelPreferences();
      await api.saveModelPreferences({ ...settings, contextCompactThresholdPercent: 100 });
    });
    await reopened.locator('.cy-composer textarea').fill('桌面问题4');
    await reopened.locator('.cy-composer textarea').press('Enter');
    await reopened.getByTestId('chat').getByText('桌面回答4', { exact: true }).waitFor();
    assert.equal(requests.length, 6);
    assert.ok(requests[5]!.includes('保留的旧对话摘要'));
    assert.ok(!requests[5]!.includes('桌面问题1'));
    assert.ok(requests[5]!.includes('桌面问题2'));

    // 先形成较长的已完成历史，再降低阈值，验证桌面直接提示且不发摘要请求。
    const resumedInput = reopened.locator('.cy-composer textarea');
    await resumedInput.fill('a'.repeat(300000));
    await resumedInput.press('Enter');
    await reopened.getByTestId('chat').getByText('桌面回答5', { exact: true }).waitFor();
    await resumedInput.fill('形成完整的近期一轮');
    await resumedInput.press('Enter');
    await reopened.getByTestId('chat').getByText('桌面回答6', { exact: true }).waitFor();
    await reopened.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      const settings = await api.getModelPreferences();
      await api.saveModelPreferences({ ...settings, contextCompactThresholdPercent: 10 });
    });
    const beforeLimit = requests.length;
    await resumedInput.fill('请继续');
    await resumedInput.press('Enter');
    await reopened.getByText(/历史需要过多摘要请求/).waitFor();
    assert.equal(requests.length, beforeLimit, '预检超限不得发送模型请求');
    await reopened.reload();
    await reopened.locator('.sidebar-session').filter({ hasText: '桌面问题1' }).click();
    await reopened.getByText(/历史需要过多摘要请求/).waitFor();
    assert.equal(requests.length, beforeLimit, '重新打开会话不得重放模型请求');
  } finally {
    releaseFirstResponse.resolve();
    releaseFirstChunk.resolve();
    releaseSecondResponse.resolve();
    await app?.close();
    server.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
