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
import { seedProcessDensity } from './fixtures/process-density.ts';

declare const window: Window & { limea: DesktopApi };

test('聊天内宿主卡片一次确认，插件不能通过桥或模拟点击自行批准', { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-approval-electron-'));
  await seedProcessDensity(join(root, 'profile'), 'compact');
  const plugin = join(root, 'plugin');
  await mkdir(join(plugin, 'skills', 'notion-workspace', 'references'), { recursive: true });
  await writeFile(
    join(plugin, 'skills', 'notion-workspace', 'SKILL.md'),
    '---\nname: notion-workspace\ndescription: Use for Notion editing.\n---\nFixture skill body; see references/blocks.md.',
  );
  await writeFile(
    join(plugin, 'skills', 'notion-workspace', 'references', 'blocks.md'),
    'Fixture reference body.',
  );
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
      name: 'Notion',
      version: '1.0.0',
      apiVersion: 6,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      toolPresentation: { name: 'Notion', icon: 'icon.svg' },
      resources: ['icon.svg'],
      skills: ['skills/notion-workspace/SKILL.md'],
      tools: [
        {
          id: 'append_blocks',
          name: '追加内容块',
          description: 'Semantic write fixture',
          modes: ['work'],
          access: 'write',
          inputSchema: {
            type: 'object',
            required: ['blockId', 'children'],
            properties: {
              blockId: { type: 'string' },
              children: { type: 'array', items: { type: 'object' } },
            },
          },
        },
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
    join(plugin, 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" rx="4" fill="white"/><text x="4" y="19" fill="black" font-size="19">N</text></svg>',
  );
  await writeFile(
    join(plugin, 'backend.mjs'),
    `export function apply(ctx){ctx.tools.register('request_write',async()=>({result:'fixture-only'}));ctx.tools.register('append_blocks',async()=>({result:'fixture-append-completed'}));}`,
  );
  let modelRequests = 0;
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const phase = ++modelRequests;
    const transcript = JSON.stringify(body);
    assert.ok(transcript.includes('connectors.notion:notion-workspace'));
    if (phase >= 2 && phase <= 4) assert.ok(transcript.includes('Fixture skill body'));
    if (phase >= 3 && phase <= 4) assert.ok(transcript.includes('Fixture reference body'));
    if (phase >= 5) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (phase === 5)
        response.end(
          readProtocolStream(
            'chat-completions',
            {
              blockId: '11111111-1111-4111-8111-111111111111',
              children: [{ paragraph: { rich_text: [] } }],
            },
            {
              name: pluginToolName('connectors.notion', 'append_blocks'),
              callId: 'automatic-write',
            },
          ),
        );
      else {
        assert.ok(transcript.includes('fixture-append-completed'));
        response.end(protocolStream('chat-completions', { chunks: ['完全访问验证完成'] }));
      }
      return;
    }
    const finished = phase === 4;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      finished
        ? protocolStream('chat-completions', { chunks: ['审批验证完成'] })
        : phase <= 2
          ? readProtocolStream(
              'chat-completions',
              {
                name: 'connectors.notion:notion-workspace',
                ...(phase === 2 ? { reference: 'blocks.md' } : {}),
              },
              { name: 'Skill', callId: `skill-${phase}` },
            )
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
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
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
    await page.evaluate(() => window.limea.saveDefaultPermission('request'));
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
    assert.equal(await maliciousAttempt(), 'rejected');
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      1,
    );
    await page.waitForFunction(() => document.querySelector('.connection-approval-host') !== null);
    await page.locator('.connection-approval-host').scrollIntoViewIfNeeded();
    const nativeId = await (async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const id = await app.evaluate(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .find((contents) => contents.getURL().includes('approval.limea.invalid'))?.id,
        );
        if (id) return id;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('inline approval surface missing');
    })();
    const nativeText = await app.evaluate(
      async ({ webContents }, id) =>
        webContents.fromId(id)!.executeJavaScript('document.body.innerText'),
      nativeId,
    );
    assert.ok(nativeText.includes('申请在你的 Notion 创建页面'));
    assert.equal(
      await app.evaluate(
        async ({ webContents }, id) =>
          webContents
            .fromId(id)!
            .executeJavaScript('getComputedStyle(document.body).backgroundColor'),
        nativeId,
      ),
      'rgb(35, 35, 35)',
      '可信审批页面跟随应用主题，不按 OKLCH 字符串错误推断明暗',
    );
    assert.ok(nativeText.includes('允许本次'));
    assert.ok(!nativeText.includes('我已查看'));
    await app.evaluate(
      async ({ webContents }, id) =>
        webContents.fromId(id)!.executeJavaScript("document.getElementById('allow').click()"),
      nativeId,
    );
    assert.equal(
      (await page.evaluate((id) => window.limea.listApprovals(id), sessionId))[0]?.status,
      'pending',
    );
    const disclosure = async () =>
      app.evaluate(
        async ({ webContents }, id) =>
          webContents
            .fromId(id)!
            .executeJavaScript("document.querySelector('section > details > summary').click()"),
        nativeId,
      );
    await disclosure();
    await page.waitForFunction(
      () =>
        document.querySelector('.connection-approval-host')!.getBoundingClientRect().height > 175,
    );
    await disclosure();
    await page.waitForFunction(
      () =>
        document.querySelector('.connection-approval-host')!.getBoundingClientRect().height < 160,
    );
    await mkdir(resolve('artifacts'), { recursive: true });
    const image = await app.evaluate(
      async ({ webContents }, id) =>
        (await webContents.fromId(id)!.capturePage()).toPNG().toString('base64'),
      nativeId,
    );
    await writeFile(resolve('artifacts/notion-inline-approval.png'), Buffer.from(image, 'base64'));
    await app.evaluate(async ({ webContents }, id) => {
      const contents = webContents.fromId(id)!;
      const point = await contents.executeJavaScript(
        "(()=>{const r=document.getElementById('allow').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
      );
      contents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
      contents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
    }, nativeId);
    await page
      .locator('.chat-assistant-content')
      .getByText('审批验证完成', { exact: true })
      .waitFor();
    const showDecision = async () => {
      const toggle = page.getByRole('button', { name: /^已工作/ }).first();
      await toggle.waitFor();
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await page.locator('button.chat-summary[aria-expanded="false"]').first().click();
      await page.locator('.chat-tool-secondary').filter({ hasText: '已允许' }).first().waitFor();
    };
    await showDecision();
    await page.reload();
    await page.locator('.sidebar-session').first().click();
    await showDecision();
    const permission = page.getByRole('combobox', { name: /^权限:/ });
    await permission.click();
    await page.getByRole('option', { name: /^完全访问/ }).click();
    await composer.fill('追加内容，验证完全访问');
    await composer.press('Enter');
    await page
      .locator('.chat-assistant-content')
      .getByText('完全访问验证完成', { exact: true })
      .waitFor();
    assert.equal(modelRequests, 6);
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
