import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { build } from 'vite';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };
const executablePath = createRequire(import.meta.url)('electron') as string;
function environment(directory: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return env;
}
test(
  'MCP desktop settings save encrypted headers, reject private endpoints, persist and remove',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-mcp-ui-'));
    const app = await electron.launch({
      executablePath,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env: environment(join(root, 'profile')),
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: 'MCP', exact: true })
        .click();
      const panel = page.locator('.mcp-settings');
      await panel.getByRole('button', { name: '导入 JSON', exact: true }).click();
      const imported = panel.getByLabel('粘贴 mcpServers 配置');
      await imported.fill('{"token":"fixture-secret"');
      await panel.getByRole('button', { name: '导入', exact: true }).click();
      await panel.getByRole('alert').filter({ hasText: 'JSON 格式无效' }).waitFor();
      assert.ok(!(await panel.getByRole('alert').innerText()).includes('fixture-secret'));
      // Change the actual application language while this error is still displayed.
      await page.locator('.settings-back:visible').click();
      await page.locator('button.sidebar-profile:visible').click();
      const language = page.getByRole('menuitem', { name: /^界面语言/ });
      await language.focus();
      await language.press('ArrowRight');
      const english = page.getByRole('menuitemradio', { name: 'English', exact: true });
      await english.focus();
      await english.press('Enter');
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await panel.getByRole('heading', { name: 'MCP services', exact: true }).waitFor();
      await panel.getByRole('alert').filter({ hasText: 'Invalid JSON' }).waitFor();
      const importEn = panel.getByLabel('Paste mcpServers configuration');
      await importEn.fill('{"test":{"url":12}}');
      await panel.getByRole('button', { name: 'Import', exact: true }).click();
      await panel.getByRole('alert').filter({ hasText: 'Enter an HTTPS URL' }).waitFor();
      // Exercise the host IPC validator as well as the renderer-side import validator.
      const code = await page.evaluate(async () => {
        try {
          await window.limea.mcp.request({
            action: 'save',
            serverId: crypto.randomUUID(),
            expectedRevision: 0,
            name: 'Invalid endpoint',
            url: 'https://user:fixture-secret@example.com',
            credentials: 'clear',
            timeoutMs: 1000,
          });
          return 'unexpected-success';
        } catch (error) {
          return error instanceof Error ? error.message : 'unexpected-error';
        }
      });
      assert.equal(code, 'mcp-invalid-url');
      await page.locator('.settings-back:visible').click();
      await page.locator('button.sidebar-profile:visible').click();
      const languageEn = page.getByRole('menuitem', { name: /^Interface language/ });
      await languageEn.focus();
      await languageEn.press('ArrowRight');
      const chinese = page.getByRole('menuitemradio', { name: /^(简体中文|Simplified Chinese)$/ });
      await chinese.focus();
      await chinese.press('Enter');
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await panel.getByRole('heading', { name: 'MCP 服务', exact: true }).waitFor();
      await panel.getByRole('button', { name: '导入 JSON', exact: true }).click();
      await panel.getByRole('button', { name: '添加服务', exact: true }).click();
      await panel.getByLabel('名称', { exact: true }).fill('Local rejection fixture');
      await panel.getByLabel('服务地址', { exact: true }).fill('https://127.0.0.1/mcp');
      await panel
        .getByLabel('请求头 JSON（加密保存）', { exact: true })
        .fill('{"Authorization":"mcp-private-fixture-secret"}');
      await panel.getByRole('button', { name: '保存', exact: true }).click();
      const saved = await page.evaluate(async () => {
        for (let n = 0; n < 50; n++) {
          const v = await window.limea.mcp.request({ action: 'list' });
          if (v.servers.length) return v;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw Error('save timeout');
      });
      assert.equal(saved.servers.length, 1);
      assert.equal(saved.servers[0].hasCredentials, true);
      assert.ok(!JSON.stringify(saved).includes('mcp-private-fixture-secret'));
      await panel.getByRole('button', { name: '测试连接 / 刷新工具' }).click();
      await panel.getByRole('alert').waitFor();
      const failed = await page.evaluate(() => window.limea.mcp.request({ action: 'list' }));
      assert.equal(failed.servers[0].state, 'disconnected');
      await panel.getByRole('button', { name: '编辑', exact: true }).click();
      assert.equal(
        await panel.locator('textarea').count(),
        0,
        'saved credentials must never echo into the edit form',
      );
      await panel.getByRole('button', { name: '取消', exact: true }).click();
      await page.reload();
      assert.equal(
        (await page.evaluate(() => window.limea.mcp.request({ action: 'list' }))).servers[0]
          .serverId,
        saved.servers[0].serverId,
      );
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: 'MCP', exact: true })
        .click();
      await panel.getByRole('heading', { name: 'Local rejection fixture' }).waitFor();
      await mkdir(resolve('artifacts'), { recursive: true });
      await panel.screenshot({ path: resolve('artifacts/mcp-settings.png') });
      await panel.getByRole('button', { name: '移除', exact: true }).click();
      await page.waitForFunction(
        async () => (await window.limea.mcp.request({ action: 'list' })).servers.length === 0,
      );
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  'real MCP host approval card rejects synthetic clicks and binds the displayed input',
  { timeout: 45000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-mcp-card-'));
    const entry = join(root, 'entry.cjs');
    const source = `import {app,BrowserWindow} from 'electron';import {createConnectionApprovalCards} from ${JSON.stringify(resolve('src/main/ipc/connection-approval-card.ts'))};
    await app.whenReady();const parent=new BrowserWindow({width:900,height:650,webPreferences:{sandbox:true}});await parent.loadURL('data:text/html,<h1>MCP approval fixture</h1>');
    const snapshot={serverId:'a1c84192-2db6-45d5-a93d-7d12de6a5bfa',serverName:'MCP Fixture',url:'https://example.com/mcp',configRevision:1,catalogRevision:1,credentialVersion:1,generation:'g',workspaceId:'w',bindingRevision:1,toolName:'write',modelName:'mcp_'+'a'.repeat(48),definitionHash:'a'.repeat(64),readOnly:false};
    const record={request:{type:'tool-approval-request',approvalId:'approval',toolCallId:'call'},response:null,sessionId:'session',runId:'run',executionId:'execution',path:JSON.stringify(snapshot),toolName:snapshot.modelName,kind:'mcp-tool',accessMode:'write',inputJson:JSON.stringify({text:'<script>unsafe()</script> approved text'}),status:'pending',createdAt:1};
    globalThis.fixture={record,decisions:0};const cards=createConnectionApprovalCards({parent:()=>parent,lookup:async()=>record,icon:async()=>undefined,decide:async()=>{globalThis.fixture.decisions++;record.status='approved'}});
    const mount=()=>cards.mount({approvalId:'approval',sessionId:'session',visible:record.status==='pending',bounds:{x:20,y:100,width:820,height:260},dark:false,accent:'#bd4562',language:'zh-CN'});
    await mount();const timer=setInterval(()=>void mount(),400);app.on('before-quit',()=>{clearInterval(timer);cards.dispose()});`;
    // Build only the trusted host surface; the test supplies a pending record, never a production bypass.
    const index = source.indexOf('await app.whenReady();');
    const sourceFile = join(root, 'entry.ts');
    await writeFile(
      sourceFile,
      source.slice(0, index) + '(async()=>{' + source.slice(index) + '})();',
    );
    await build({
      configFile: false,
      logLevel: 'error',
      ssr: { noExternal: true },
      build: {
        ssr: true,
        lib: { entry: sourceFile, formats: ['cjs'], fileName: () => 'main.cjs' },
        outDir: root,
        emptyOutDir: false,
        rolldownOptions: { external: ['electron'] },
      },
    });
    const app = await electron.launch({
      executablePath,
      args: [entry],
      env: environment(join(root, 'profile')),
    });
    try {
      await app.firstWindow();
      let id: number | undefined;
      for (let n = 0; n < 40; n++) {
        id = await app.evaluate(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .find((c) => c.getURL().includes('approval.limea.invalid'))?.id,
        );
        if (id) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(id);
      const text = await app.evaluate(
        async ({ webContents }, id) =>
          webContents.fromId(id)!.executeJavaScript('document.body.textContent'),
        id,
      );
      assert.match(text, /MCP Fixture/);
      assert.match(text, /example.com\/mcp/);
      assert.match(text, /<script>unsafe\(\)<\/script>/);
      await app.evaluate(
        async ({ webContents }, id) =>
          webContents.fromId(id)!.executeJavaScript("document.getElementById('allow').click()"),
        id,
      );
      assert.equal(await app.evaluate(() => Reflect.get(globalThis, 'fixture').decisions), 0);
      await app.evaluate(async ({ webContents }, id) => {
        const contents = webContents.fromId(id)!;
        const point = await contents.executeJavaScript(
          "(()=>{const r=document.getElementById('allow').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
        );
        contents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
        contents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
      }, id);
      for (let n = 0; n < 40; n++) {
        if ((await app.evaluate(() => Reflect.get(globalThis, 'fixture').decisions)) === 1) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(await app.evaluate(() => Reflect.get(globalThis, 'fixture').decisions), 1);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);
