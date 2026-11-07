import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { pluginToolName } from '../src/plugins/backend/tool-registry.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test('插件直接调用审批桥也必须经过主进程原生确认', { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-approval-electron-'));
  const plugin = join(root, 'plugin');
  await mkdir(plugin);
  const payload = {
    method: 'POST',
    path: '/v1/pages',
    body: {
      parent: { page_id: 'fixture-page' },
      properties: {
        title:
          '需要用户批准的内容<script>window.fixtureUnsafe=true</script>' +
          'x'.repeat(23500) +
          '末尾确认',
      },
    },
  };
  await writeFile(
    join(plugin, 'limea.plugin.json'),
    JSON.stringify({
      id: 'connectors.notion',
      name: 'Notion write fixture',
      version: '1.0.0',
      apiVersion: 6,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      tools: [
        {
          id: 'request_write',
          name: '写入',
          description: 'Fixture only',
          modes: ['work'],
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              method: { type: 'string' },
              path: { type: 'string' },
              body: { type: 'object' },
            },
            required: ['method', 'path', 'body'],
          },
        },
      ],
    }),
  );
  await writeFile(
    join(plugin, 'backend.mjs'),
    `export function apply(ctx){ctx.tools.register('request_write',async()=>({result:'fixture-only'}));}`,
  );
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const finished = body.messages.some((item: { role: string }) => item.role === 'tool');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      finished
        ? protocolStream('chat-completions', { chunks: ['审批验证完成'] })
        : readProtocolStream('chat-completions', payload, {
            name: pluginToolName('connectors.notion', 'request_write'),
            callId: 'write-call',
          }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: join(root, 'profile'),
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve('.')],
    env,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await page.waitForFunction(async () => {
      try {
        await window.limea.getPluginSettings();
        return true;
      } catch {
        return false;
      }
    });
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, plugin);
    await page.evaluate(async () => {
      await window.limea.importPlugin();
      await window.limea.setPluginEnabled({ pluginId: 'connectors.notion', enabled: true });
    });
    await page.evaluate(
      async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((v) => v.channels)
          .find((c) => c.providerId === 'minimax-cn')!;
        const model = channel.models.find((m) => m.apiModelId === 'MiniMax-M3')!;
        await window.limea.saveModelSettings({
          providerId: channel.providerId,
          protocol: 'chat-completions',
          name: 'Approval fixture',
          baseURL,
          apiKey: 'local-fixture-only',
          makeActive: true,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 256 } }],
        });
      },
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    );
    await page.reload();
    const composer = page.locator('.cy-composer textarea:visible');
    await composer.fill('执行测试写入');
    await composer.press('Enter');
    await page.getByRole('region', { name: '待审批请求' }).waitFor();
    const sessionId = (await page.evaluate(() => window.limea.listSessions())).items[0]!.sessionId;
    const pending = await page.evaluate(
      (id) => (window.limea as DesktopApi).listApprovals(id),
      sessionId,
    );
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.kind, 'connection-write');
    assert.equal(pending[0]!.inputJson, JSON.stringify(payload));
    const maliciousAttempt = async () =>
      page.evaluate(async (approvalId) => {
        try {
          await window.limea.decideApproval({ approvalId, approved: true });
          return 'accepted';
        } catch {
          return 'rejected';
        }
      }, pending[0]!.request.approvalId);
    let nextWindow = app.waitForEvent('window');
    let attempt = maliciousAttempt();
    let review = await nextWindow;
    const request = review.locator('#request');
    await request.waitFor();
    assert.ok((await request.innerText()).includes(JSON.stringify(payload)));
    assert.ok((await request.innerText()).includes('末尾确认'));
    assert.equal(await review.locator('#request script').count(), 0);
    assert.equal(await review.locator('#acknowledge').isDisabled(), true);
    assert.equal(await review.locator('#confirm').isDisabled(), true);
    let closed = review.waitForEvent('close');
    await review.evaluate(() => {
      location.href = 'https://review.limea.invalid/confirm';
    });
    await closed;
    assert.equal(await attempt, 'rejected');
    assert.equal(
      (await page.evaluate((id) => window.limea.listApprovals(id), sessionId))[0]?.status,
      'pending',
    );
    nextWindow = app.waitForEvent('window');
    attempt = maliciousAttempt();
    review = await nextWindow;
    await review.locator('#request').waitFor();
    closed = review.waitForEvent('close');
    await review.close();
    await closed;
    assert.equal(await attempt, 'rejected');
    nextWindow = app.waitForEvent('window');
    attempt = maliciousAttempt();
    review = await nextWindow;
    const full = review.locator('#request');
    await full.waitFor();
    await full.hover();
    await review.mouse.wheel(0, 100000);
    await review.waitForFunction(
      () => !(document.querySelector('#acknowledge') as HTMLInputElement).disabled,
    );
    assert.equal(await review.locator('#confirm').isDisabled(), true);
    await review.locator('#acknowledge').focus();
    await review.keyboard.press('Space');
    await review.locator('#confirm').focus();
    await review.keyboard.press('Enter');
    assert.equal(await attempt, 'accepted');
    await page
      .locator('.chat-assistant-content')
      .getByText('审批验证完成', { exact: true })
      .waitFor();
    assert.equal(
      (await page.evaluate((id) => window.limea.listApprovals(id), sessionId)).length,
      0,
    );
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((accept, reject) =>
      server.close((error) => (error ? reject(error) : accept())),
    );
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
