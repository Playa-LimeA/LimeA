import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { writeCharacterArchive } from '../src/infrastructure/filesystem/character-card.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

test('桌面导入多文件角色卡，编辑固定提示词并按会话触发世界书', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-character-prompts-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(protocolStream('chat-completions', { chunks: ['完成'] }));
  });
  const cardPath = join(directory, 'multi.limea');
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.multi',
    version: '1.0.0',
    name: '多文件角色',
    prompts: {
      fixed: ['prompts/identity.md', 'prompts/personality.md'],
      worldbooks: ['world/a.md', 'world/b.md'],
    },
  };
  await writeFile(
    cardPath,
    await writeCharacterArchive(
      new Map([
        ['character.json', Buffer.from(JSON.stringify(manifest))],
        ['prompts/identity.md', Buffer.from('固定身份')],
        ['prompts/personality.md', Buffer.from('固定性格')],
        ['world/a.md', Buffer.from('## A\n- id: a\n- 触发词: 星穹\n- 内容: 世界 A')],
        ['world/b.md', Buffer.from('## B\n- id: b\n- 触发词: 记忆\n- 内容: 世界 B')],
      ]),
    ),
  );
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => Boolean(window.limea));
    await page.evaluate(async () => {
      const ready = Promise.withResolvers<void>();
      const accept = (state: { phase: string }) => {
        if (state.phase === 'shell-ready') ready.resolve();
        if (state.phase === 'failed') ready.reject(new Error('startup failed'));
      };
      const unsubscribe = window.limea.onStartupStateChanged(accept);
      try {
        accept(await window.limea.getStartupState());
        await ready.promise;
      } finally {
        unsubscribe();
      }
    });
    await page.evaluate(
      async (baseURL) => {
        const api = window.limea as unknown as DesktopApi;
        const channel = (await api.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((item) => item.providerId === 'deepseek')!;
        const model = channel.models[0]!;
        await api.saveModelSettings({
          providerId: channel.providerId,
          name: '多文件测试',
          protocol: 'chat-completions',
          baseURL,
          apiKey: 'test-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, cardPath);
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '角色管理', exact: true }).click();
    await page.getByRole('button', { name: '导入角色卡', exact: true }).click();
    await page.getByRole('heading', { name: '多文件角色', exact: true }).waitFor();
    const selector = page.getByLabel('角色卡文件', { exact: true });
    await selector.focus();
    await selector.press('ArrowDown');
    assert.deepEqual(await page.getByRole('option').allTextContents(), [
      'prompts/identity.md · 固定提示词',
      'prompts/personality.md · 固定提示词',
      'world/a.md · 世界书',
      'world/b.md · 世界书',
    ]);
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.screenshot({ path: resolve('artifacts/character-file-select.png') });
    await page
      .getByRole('option', { name: 'prompts/personality.md · 固定提示词', exact: true })
      .click();
    await page.getByLabel('角色卡文件内容', { exact: true }).fill('更新的固定性格');
    await selector.click();
    await page
      .getByRole('option', { name: 'prompts/identity.md · 固定提示词', exact: true })
      .click();
    assert.equal(await page.getByLabel('角色卡文件内容', { exact: true }).inputValue(), '固定身份');
    await selector.click();
    await page
      .getByRole('option', { name: 'prompts/personality.md · 固定提示词', exact: true })
      .click();
    assert.equal(
      await page.getByLabel('角色卡文件内容', { exact: true }).inputValue(),
      '更新的固定性格',
    );
    await page.getByRole('button', { name: '保存新修订', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已保存新修订' }).waitFor();
    const character = await page.evaluate(async () =>
      (await (window.limea as unknown as DesktopApi).characterLibrary({ type: 'list' })).find(
        (item) => item.name === '多文件角色',
      )!,
    );
    const send = async (sessionId: string | null, content: string) => {
      const result = await page.evaluate(
        async (input) =>
          (window.limea as unknown as DesktopApi).startRun({
            ...input,
            requestKey: crypto.randomUUID(),
          }),
        { sessionId, content, characterId: character.characterId },
      );
      const deadline = Date.now() + 15_000;
      let succeeded = false;
      while (Date.now() < deadline) {
        const attempts = await page.evaluate(
          async (input) => (window.limea as unknown as DesktopApi).listModelAttempts(input),
          { sessionId: result.session.sessionId, runId: result.run.runId },
        );
        if (attempts.some((attempt) => attempt.status === 'succeeded')) {
          succeeded = true;
          break;
        }
        await delay(30);
      }
      assert.equal(succeeded, true, '模型请求应成功完成');
      await page.waitForFunction(
        async ({ sessionId }) => {
          const api = window.limea as unknown as DesktopApi;
          const subscriptionId = crypto.randomUUID();
          const view = await api.openConversation({ sessionId, subscriptionId });
          await api.closeConversation(subscriptionId);
          return !view.activeRun;
        },
        { sessionId: result.session.sessionId },
      );
      return result.session.sessionId;
    };
    const sessionId = await send(null, '星穹');
    const first = requests[0]!.messages
      .filter((item) => item.role === 'system')
      .map((item) => item.content)
      .join('\n');
    assert.ok(first.indexOf('固定身份') < first.indexOf('更新的固定性格'));
    assert.match(first, /固定身份[\s\S]*更新的固定性格/);
    assert.match(first, /世界 A/);
    assert.doesNotMatch(first, /世界 B/);
    await send(sessionId, '记忆');
    const second = requests[1]!.messages
      .filter((item) => item.role === 'system')
      .map((item) => item.content)
      .join('\n');
    assert.match(second, /固定身份[\s\S]*更新的固定性格/);
    assert.match(second, /世界 A/);
    assert.match(second, /世界 B/);
    const binding = await page.evaluate(
      async (sessionId) =>
        (window.limea as unknown as DesktopApi).characterLibrary({ type: 'binding', sessionId }),
      sessionId,
    );
    assert.deepEqual(binding.activatedEntryIds, ['a', 'b']);
  } finally {
    await app?.close().catch(() => {});
    await new Promise<void>((done) => server.close(() => done()));
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-character-prompts-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
