import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

const sessions = [
  { key: 'SUCCESS', title: '整理成功验证' },
  { key: 'FAILURE', title: '整理失败验证' },
  { key: 'CANCEL', title: '整理取消验证' },
  { key: 'OTHER', title: '未整理会话' },
] as const;

test('真实桌面展示归档阶段与批次、终态回放，并隔离切换中的会话', { timeout: 180000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-compaction-progress-ui-'));
  const gates = {
    first: Promise.withResolvers<void>(),
    second: Promise.withResolvers<void>(),
    index: Promise.withResolvers<void>(),
    cancel: Promise.withResolvers<void>(),
  };
  const requests: Array<{ key: string; summary: boolean }> = [];
  const counts = new Map<string, number>();
  const logs: string[] = [];
  const errors: string[] = [];
  let app: ElectronApplication | undefined;
  let activeKey: (typeof sessions)[number]['key'] = 'SUCCESS';
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text) as { tools?: unknown };
    // 原文可以在标记后切成后续材料批次；本测试逐个启动会话，无并发模型任务。
    const key =
      sessions.find((session) => text.includes(`PROGRESS_${session.key}`))?.key ?? activeKey;
    const summary = text.includes('请将以下历史整理为本会话的私有归档');
    requests.push({ key, summary });
    if (summary) {
      assert.equal(body.tools, undefined, '整理模型请求不应携带可执行工具');
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (key === 'FAILURE') {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'fixture summary unavailable' } }));
        return;
      }
      if (key === 'CANCEL') await gates.cancel.promise;
      if (key === 'SUCCESS') {
        if (count === 1) await gates.first.promise;
        else if (count === 2) await gates.second.promise;
        if (text.includes('会话入口：') || text.includes('上层索引：')) await gates.index.promise;
      }
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      protocolStream('chat-completions', {
        chunks: [summary ? `PROGRESS_${key}，已保存的历史事实。` : `PROGRESS_DONE_${key}`],
      }),
    );
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const launch = async () => {
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
      env,
    });
    app.process().stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.evaluate(() => window.limea.getSkills());
    return page;
  };
  try {
    const storage = join(profile, 'storage');
    await mkdir(storage);
    const database = await openDatabase({
      databasePath: join(storage, 'limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      for (const { key, title } of sessions) {
        const sessionId = `progress_${key}`;
        database.store.createSession({ sessionId, title, conversationMode: 'work' });
        for (let ordinal = 0; ordinal < 2; ordinal++) {
          const runId = `${sessionId}_${ordinal}`;
          database.store.beginRun({
            sessionId,
            runId,
            requestKey: runId,
            inputMessageId: `${runId}_input`,
            outputMessageId: `${runId}_output`,
            content: `PROGRESS_${key} ${ordinal === 0 ? '原始材料。'.repeat(600) : '最近一轮'}`,
            conversationMode: 'work',
          });
          database.store.finishRun({
            runId,
            revision: 1,
            content: `PROGRESS_${key} 原先保存的回答。`,
            status: 'completed',
          });
        }
      }
    } finally {
      database.close();
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let page = await launch();
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((channel) => channel.providerId === 'deepseek');
        const model = channel?.models[0];
        if (!channel || !model) throw new Error('test model missing');
        await window.limea.saveModelSettings({
          providerId: channel.providerId,
          protocol: 'chat-completions',
          name: 'Compaction progress fixture',
          baseURL,
          apiKey: 'test-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [
            {
              offeringId: model.offeringId,
              metadata: { contextWindow: 8192 },
              settings: { maxOutputTokens: 128 },
            },
          ],
        });
        const settings = await window.limea.getModelPreferences();
        await window.limea.saveModelPreferences({
          ...settings,
          retryCount: 0,
          contextCompactThresholdPercent: 10,
          contextCompactionMode: 'index',
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await page.reload();
    const open = async (key: (typeof sessions)[number]['key']) => {
      const title = sessions.find((session) => session.key === key)!.title;
      await page.locator('.sidebar-session').filter({ hasText: title }).click();
      await page.locator('.cy-composer textarea').waitFor();
    };
    const send = async (key: (typeof sessions)[number]['key']) => {
      activeKey = key;
      await open(key);
      const composer = page.locator('.cy-composer textarea');
      await composer.fill(`PROGRESS_${key} 请继续`);
      await composer.press('Enter');
    };
    await send('SUCCESS');
    let notice = page.locator('.context-compaction-notice').last();
    await page
      .locator('.context-compaction-notice[data-status="running"][data-phase="material"]')
      .waitFor();
    assert.match(await notice.innerText(), /正在整理历史上下文/);
    assert.match(await notice.locator('.context-compaction-counts').innerText(), /已完成\s*0\s*批/);
    assert.equal(await page.getByText('正在生成…', { exact: true }).count(), 0);

    await open('OTHER');
    gates.first.resolve();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.context-compaction-notice').count(), 0);
    await open('SUCCESS');
    notice = page.locator('.context-compaction-notice').last();
    await notice
      .locator('.context-compaction-counts')
      .filter({ hasText: /已完成\s*1\s*批/ })
      .waitFor();
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/context-compaction-progress-material.png') });
    gates.second.resolve();
    await page
      .locator('.context-compaction-notice[data-status="running"][data-phase="index"]')
      .waitFor();
    assert.match(await notice.innerText(), /汇总|索引/);
    await page.screenshot({ path: resolve('artifacts/context-compaction-progress-index.png') });
    gates.index.resolve();
    await page.locator('.context-compaction-notice[data-status="completed"]').waitFor();
    await page.getByTestId('chat').getByText('PROGRESS_DONE_SUCCESS', { exact: true }).waitFor();
    const completedText = await notice.innerText();
    assert.match(completedText, /整理完成/);
    assert.ok((counts.get('SUCCESS') ?? 0) > 2);
    assert.match(
      await notice.locator('.context-compaction-counts').innerText(),
      new RegExp(`已完成\\s*${counts.get('SUCCESS')}\\s*批`),
    );
    await page.screenshot({ path: resolve('artifacts/context-compaction-progress-completed.png') });
    await page.reload();
    await open('SUCCESS');
    await page.locator('.context-compaction-notice[data-status="completed"]').waitFor();
    assert.equal(
      await page.locator('.context-compaction-notice').last().innerText(),
      completedText,
    );

    await send('FAILURE');
    await page.locator('.context-compaction-notice[data-status="failed"]').waitFor();
    assert.match(await page.locator('.context-compaction-notice').last().innerText(), /整理失败/);
    assert.equal(counts.get('FAILURE'), 1, 'retryCount=0 不应重复摘要请求');
    assert.equal(
      requests.filter((request) => request.key === 'FAILURE' && !request.summary).length,
      0,
    );
    await page.screenshot({ path: resolve('artifacts/context-compaction-progress-failed.png') });

    await send('CANCEL');
    await page
      .locator('.context-compaction-notice[data-status="running"][data-phase="material"]')
      .waitFor();
    await page.evaluate(async () => {
      const messages = await window.limea.listMessages({ sessionId: 'progress_CANCEL' });
      const runId = messages.items.at(-1)?.runId;
      if (!runId) throw new Error('active run missing');
      await window.limea.cancelRun(runId);
    });
    await page.locator('.context-compaction-notice[data-status="cancelled"]').waitFor();
    assert.match(await page.locator('.context-compaction-notice').last().innerText(), /停止|取消/);
    gates.cancel.resolve();
    await page.screenshot({ path: resolve('artifacts/context-compaction-progress-cancelled.png') });

    const beforeRestart = requests.length;
    await app!.close();
    app = undefined;
    page = await launch();
    for (const [key, status] of [
      ['SUCCESS', 'completed'],
      ['FAILURE', 'failed'],
      ['CANCEL', 'cancelled'],
    ] as const) {
      await open(key);
      await page.locator(`.context-compaction-notice[data-status="${status}"]`).waitFor();
      assert.equal(
        await page.locator('.context-compaction-notice[data-status="running"]').count(),
        0,
      );
    }
    await open('OTHER');
    assert.equal(await page.locator('.context-compaction-notice').count(), 0);
    assert.equal(requests.length, beforeRestart, '重启回放不能重发整理请求');
    assert.deepEqual(errors, []);
  } catch (error) {
    const page = app?.windows()[0];
    if (page)
      t.diagnostic(
        await page
          .locator('body')
          .innerText()
          .catch(() => 'window closed'),
      );
    t.diagnostic(logs.join(''));
    t.diagnostic(JSON.stringify({ requests, counts: [...counts], errors }));
    throw error;
  } finally {
    for (const gate of Object.values(gates)) gate.resolve();
    await app?.close();
    server.closeAllConnections();
    server.close();
    assert.ok(
      resolve(profile).startsWith(resolve(join(tmpdir(), 'limea-compaction-progress-ui-'))),
    );
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
