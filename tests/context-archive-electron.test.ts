import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import type { ContextArchiveStore } from '../src/application/ports/context-archive-store.ts';
import type { KnowledgeStore } from '../src/application/ports/knowledge-store.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { ContextArchivePage } from '../src/shared/contracts/context-archive.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';

declare const window: Window & {
  limea: DesktopApi;
  archiveRendererProbe: {
    show(sessionId: string): void;
    pending(): string[];
    resolve(sessionId: string, content: string): void;
  };
};

async function seedArchive(database: Awaited<ReturnType<typeof openDatabase>>, suffix: 'A' | 'B') {
  const sessionId = `archive_session_${suffix}`;
  const title = suffix === 'A' ? '归档隔离甲' : '归档隔离乙';
  const secret = `ORIGINAL_PRIVATE_${suffix}_desktop`;
  const store = database.store as unknown as ContextArchiveStore;
  database.store.createSession({ sessionId, title, conversationMode: 'work' });
  database.store.beginRun({
    sessionId,
    runId: `source_run_${suffix}`,
    requestKey: `source_request_${suffix}`,
    inputMessageId: `source_user_${suffix}`,
    outputMessageId: `source_assistant_${suffix}`,
    content: secret,
    conversationMode: 'work',
  });
  database.store.finishRun({
    runId: `source_run_${suffix}`,
    revision: 1,
    content: `会话 ${suffix} 的已完成结果`,
    status: 'completed',
  });
  const owner = database.store.beginRun({
    sessionId,
    runId: `archive_owner_${suffix}`,
    requestKey: `archive_owner_request_${suffix}`,
    inputMessageId: `archive_owner_user_${suffix}`,
    outputMessageId: `archive_owner_assistant_${suffix}`,
    content: '保存历史归档',
    conversationMode: 'work',
  });
  let job = await store.prepareContextArchive({
    runId: owner.runId,
    throughSequence: 2,
    expectedThroughSequence: 0,
    ruleVersion: 'context-archive-electron-fixture',
  });
  const lease = { runId: owner.runId, jobId: job.jobId, generation: job.generation };
  while (job.status === 'freezing') job = await store.freezeContextArchive(lease);
  const chunks = [];
  let afterOrdinal: number | undefined;
  do {
    const page = await store.listContextArchiveChunks({
      ...lease,
      ...(afterOrdinal === undefined ? {} : { afterOrdinal }),
      limit: 20,
    });
    chunks.push(...page.items);
    afterOrdinal = page.nextOrdinal ?? undefined;
  } while (afterOrdinal !== undefined);
  const materials: ContextArchivePage[] = [];
  for (const chunk of chunks) {
    const attemptId = `material_attempt_${suffix}_${chunk.ordinal}`;
    await store.beginContextArchiveAttempt({
      ...lease,
      attemptId,
      modelId: 'desktop-fixture-model',
      pageId: `material_page_${suffix}_${chunk.ordinal}`,
      title: `私有材料 ${suffix} ${chunk.ordinal}`,
      level: 0,
      inputs: [
        { kind: 'chunk', id: chunk.chunkId, hash: chunk.hash, start: 0, end: chunk.text.length },
      ],
    });
    materials.push(
      await store.saveContextArchivePage({
        ...lease,
        attemptId,
        content: `MATERIAL_PRIVATE_${suffix}，来源记录 ${chunk.ordinal}`,
      }),
    );
  }
  const rootId = `root_page_${suffix}`;
  const attemptId = `root_attempt_${suffix}`;
  await store.beginContextArchiveAttempt({
    ...lease,
    attemptId,
    modelId: 'desktop-fixture-model',
    pageId: rootId,
    title: `私有归档入口 ${suffix}`,
    level: 1,
    inputs: materials.map((material) => ({
      kind: 'page',
      id: material.pageId,
      hash: material.hash,
      start: 0,
      end: material.content.length,
    })),
  });
  await store.saveContextArchivePage({
    ...lease,
    attemptId,
    content: `ROOT_PRIVATE_${suffix}_desktop。原始事实可通过本会话归档回查。`,
  });
  await store.publishContextArchive({ ...lease, rootPageId: rootId });
  database.store.finishRun({
    runId: owner.runId,
    revision: 1,
    content: '历史已整理',
    status: 'completed',
  });
  const source = chunks.find((chunk) => chunk.text.includes(secret));
  assert.ok(source);
  return { sessionId, title, secret, sourceId: source.chunkId };
}

test('会话归档真实桌面工具、公共库隔离与异步详情不串台', { timeout: 180000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-context-archive-ui-'));
  await seedProcessDensity(profile, 'compact');
  let app: ElectronApplication | undefined;
  const requests: Array<{ key: string; text: string }> = [];
  const seen = new Map<string, number>();
  const errors: string[] = [];
  const logs: string[] = [];
  const seeded: Awaited<ReturnType<typeof seedArchive>>[] = [];
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    const key = text.includes('QUERY_B_FOREIGN')
      ? 'B_FOREIGN'
      : text.includes('QUERY_B_CURRENT')
        ? 'B'
        : 'A';
    requests.push({ key, text });
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (count === 0) {
      assert.ok(
        body.tools.some(
          (tool: { function?: { name?: string } }) => tool.function?.name === 'ContextArchive',
        ),
      );
      const target = key === 'B' ? seeded[1]! : seeded[0]!;
      response.end(
        readProtocolStream(
          'chat-completions',
          {
            action: 'read',
            target: 'source',
            id: target.sourceId,
          },
          { name: 'ContextArchive', callId: `archive_call_${key}` },
        ),
      );
    } else response.end(protocolStream('chat-completions', { chunks: [`ARCHIVE_DONE_${key}`] }));
  });
  try {
    const storage = join(profile, 'storage');
    await mkdir(storage);
    const database = await openDatabase({
      databasePath: join(storage, 'limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      seeded.push(await seedArchive(database, 'A'), await seedArchive(database, 'B'));
      const knowledge = database.store as unknown as KnowledgeStore;
      const now = Date.now();
      await knowledge.saveKnowledgeBase({
        base: {
          baseId: 'public_library',
          name: '普通资料库',
          purpose: '',
          language: 'zh-CN',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        expectedRevision: null,
      });
    } finally {
      database.close();
    }
    const rendererDirectory = join(profile, 'renderer-probe');
    await build({
      configFile: false,
      plugins: [react()],
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      logLevel: 'error',
      build: {
        outDir: rendererDirectory,
        emptyOutDir: true,
        lib: {
          entry: resolve('tests/fixtures/context-archive-renderer.tsx'),
          formats: ['es'],
          fileName: () => 'probe.js',
        },
      },
    });
    await writeFile(
      join(rendererDirectory, 'index.html'),
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="./probe.js"></script>',
    );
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
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((channel) => channel.providerId === 'deepseek');
        const model = channel?.models[0];
        if (!channel || !model) throw new Error('test model missing');
        await window.limea.saveModelPreferences({
          ...(await window.limea.getModelPreferences()),
          contextCompactionMode: 'index',
        });
        await window.limea.saveModelSettings({
          providerId: channel.providerId,
          protocol: 'chat-completions',
          name: 'Archive desktop fixture',
          baseURL,
          apiKey: 'test-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [
            {
              offeringId: model.offeringId,
              metadata: { contextWindow: 131072 },
              settings: { maxOutputTokens: 128 },
            },
          ],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await page.reload();
    for (const [index, seed] of seeded.entries()) {
      const key = index === 0 ? 'A' : 'B';
      await page.locator('.sidebar-session').filter({ hasText: seed.title }).click();
      const input = page.locator('.cy-composer textarea');
      await input.fill(`QUERY_${key}_CURRENT`);
      await input.press('Enter');
      await page.getByTestId('chat').getByText(`ARCHIVE_DONE_${key}`, { exact: true }).waitFor();
      await page
        .getByRole('button', { name: /^已工作/ })
        .last()
        .click();
      await page.locator('button.chat-summary[aria-expanded="false"]').last().click();
      const card = page.locator('[data-renderer="context-archive"]').last();
      await card.locator('.chat-tool-trigger').click();
      await card.getByText(seed.secret, { exact: false }).waitFor();
      assert.equal((await card.innerText()).includes(seeded[1 - index]!.secret), false);
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({
        path: resolve(`artifacts/context-archive-${key.toLowerCase()}.png`),
      });
      const messages = await page.evaluate(
        (sessionId) => window.limea.listMessages({ sessionId }),
        seed.sessionId,
      );
      const tool = messages.items
        .flatMap((message) => message.parts)
        .findLast((part) => part.kind === 'tool' && part.tool)!.tool!;
      assert.equal(await card.getAttribute('data-status'), 'succeeded');
      await assert.rejects(
        page.evaluate(
          ({ sessionId, executionId }) => window.limea.getToolResult({ sessionId, executionId }),
          { sessionId: seeded[1 - index]!.sessionId, executionId: tool.executionId },
        ),
      );
    }
    await page.locator('.cy-composer textarea').fill('QUERY_B_FOREIGN');
    await page.locator('.cy-composer textarea').press('Enter');
    await page.getByTestId('chat').getByText('ARCHIVE_DONE_B_FOREIGN', { exact: true }).waitFor();
    await page
      .getByRole('button', { name: /^已工作/ })
      .last()
      .click();
    await page.locator('button.chat-summary[aria-expanded="false"]').last().click();
    const denied = page.locator('[data-renderer="context-archive"]').last();
    assert.equal(await denied.getAttribute('data-status'), 'failed');
    for (const request of requests) {
      const foreign = request.key === 'A' ? 'B' : 'A';
      assert.equal(request.text.includes(`ROOT_PRIVATE_${foreign}_desktop`), false);
      assert.equal(request.text.includes(`ORIGINAL_PRIVATE_${foreign}_desktop`), false);
    }
    for (const key of ['A', 'B'] as const) {
      const own = requests.filter((request) => request.key === key);
      assert.equal(own.length, 2);
      assert.ok(own[0]!.text.includes(`ROOT_PRIVATE_${key}_desktop`));
      assert.equal(own[0]!.text.includes(`ORIGINAL_PRIVATE_${key}_desktop`), false);
      assert.ok(own[1]!.text.includes(`ORIGINAL_PRIVATE_${key}_desktop`));
    }
    const bases = await page.evaluate(() =>
      window.limea.knowledgeRequest({ action: 'listBases', limit: 20 }),
    );
    assert.deepEqual(
      bases.bases!.items.map((base) => base.name),
      ['普通资料库'],
    );
    await page.locator('.sidebar-settings').first().click();
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    const settings = page.locator('.knowledge-settings-page');
    await settings.getByText('普通资料库', { exact: true }).waitFor();
    assert.equal(/PRIVATE_|私有归档入口|私有材料/.test(await settings.innerText()), false);
    await page.screenshot({ path: resolve('artifacts/context-archive-public-library.png') });

    const probeWindow = app.waitForEvent('window');
    await app.evaluate(
      async ({ BrowserWindow }, htmlPath) => {
        const window = new BrowserWindow({
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        });
        await window.loadFile(htmlPath);
      },
      join(rendererDirectory, 'index.html'),
    );
    const probe = await probeWindow;
    probe.on('pageerror', (error) => errors.push(error.message));
    await probe.waitForFunction(() =>
      window.archiveRendererProbe?.pending().includes('A/execution_A'),
    );
    await probe.evaluate(() => window.archiveRendererProbe.show('B'));
    await probe.waitForFunction(() =>
      window.archiveRendererProbe.pending().includes('B/execution_B'),
    );
    await probe.evaluate(() => window.archiveRendererProbe.resolve('A', 'LATE_PRIVATE_A'));
    await probe.getByText('正在读取已保存的归档结果…', { exact: true }).waitFor();
    assert.equal((await probe.locator('body').innerText()).includes('LATE_PRIVATE_A'), false);
    await probe.evaluate(() => window.archiveRendererProbe.resolve('B', 'VISIBLE_PRIVATE_B'));
    await probe.getByText('VISIBLE_PRIVATE_B', { exact: false }).waitFor();
    await probe.evaluate(() => window.archiveRendererProbe.show('A'));
    await probe.getByText('正在读取已保存的归档结果…', { exact: true }).waitFor();
    assert.equal((await probe.locator('body').innerText()).includes('VISIBLE_PRIVATE_B'), false);
    await probe.waitForFunction(() =>
      window.archiveRendererProbe.pending().includes('A/execution_A'),
    );
    await probe.evaluate(() => window.archiveRendererProbe.resolve('A', 'VISIBLE_PRIVATE_A'));
    await probe.getByText('VISIBLE_PRIVATE_A', { exact: false }).waitFor();
    assert.equal((await probe.locator('body').innerText()).includes('VISIBLE_PRIVATE_B'), false);
    assert.deepEqual(errors, []);
  } catch (error) {
    if (app) {
      const page = app.windows()[0];
      if (page) {
        t.diagnostic(await page.locator('body').innerText());
      }
    }
    t.diagnostic(logs.join(''));
    t.diagnostic(
      JSON.stringify({
        requests: requests.map(({ key, text }) => ({ key, bytes: text.length })),
        errors,
      }),
    );
    throw error;
  } finally {
    await app?.close();
    server.close();
    assert.ok(resolve(profile).startsWith(resolve(join(tmpdir(), 'limea-context-archive-ui-'))));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
