import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { mcpFixture } from './fixtures/mcp.ts';
import { _electron as electron, type Page, type ElectronApplication } from 'playwright';
import { build } from 'vite';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };
const executablePath = createRequire(import.meta.url)('electron') as string;
function environment(directory: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return env;
}
async function openMcp(page: Page) {
  await page.locator('.workspace-root:visible .sidebar-settings').click();
  await page
    .locator('.settings-navigation:visible')
    .getByRole('button', { name: 'MCP', exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector('.mcp-settings')?.getAttribute('aria-busy') === 'false',
  );
}
async function language(page: Page, value: 'en-US' | 'zh-CN') {
  await page.locator('.settings-back:visible').click();
  await page.locator('button.sidebar-profile:visible').click();
  const entry = page.getByRole('menuitem', { name: /^(界面语言|Interface language)/ });
  await entry.focus();
  await entry.press('ArrowRight');
  const option = page.getByRole('menuitemradio', {
    name: value === 'en-US' ? 'English' : /^(简体中文|Simplified Chinese)$/,
  });
  await option.focus();
  await option.press('Enter');
  await page.waitForFunction((expected) => document.documentElement.lang === expected, value);
  await openMcp(page);
}
async function hostReview(
  app: ElectronApplication,
  action: () => Promise<unknown>,
  accepted: boolean,
) {
  const opened = app.waitForEvent('window');
  await action();
  const review = await opened;
  await review.locator('#request').waitFor();
  if (accepted) {
    await review.locator('#request').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll'));
    });
    await review.locator('#acknowledge').check();
  }
  const closed = review.waitForEvent('close');
  await review.locator(accepted ? '#confirm' : '#cancel').click();
  await closed;
}

test(
  'MCP desktop keeps the introduction after creation and supports inline configuration, details, languages and persistence',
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
      await openMcp(page);
      const panel = page.locator('.mcp-settings');
      const welcome = panel.locator('.mcp-welcome');
      await welcome.getByRole('heading', { name: '把外部工具，接入你的工作流' }).waitFor();
      assert.equal(await welcome.locator('.knowledge-welcome-icon svg').count(), 1);
      assert.equal(await panel.locator('.mcp-review').count(), 0);
      assert.equal(await panel.getByRole('combobox').count(), 0);
      const before = await welcome.boundingBox();
      assert.ok(before);
      await panel.getByRole('button', { name: '导入 JSON', exact: true }).click();
      let configuration = page.locator('.mcp-configuration-page');
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await panel.locator('.knowledge-config-form').count(), 1);
      await configuration.getByLabel('粘贴 mcpServers 配置').fill('{"token":"fixture-secret"');
      await configuration.getByRole('button', { name: '导入', exact: true }).click();
      await configuration.getByRole('alert').filter({ hasText: 'JSON 格式无效' }).waitFor();
      assert.ok(!(await configuration.getByRole('alert').innerText()).includes('fixture-secret'));
      assert.equal(
        await configuration.getByLabel('粘贴 mcpServers 配置').inputValue(),
        '{"token":"fixture-secret"',
      );
      await configuration.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(
        await panel
          .getByRole('button', { name: '导入 JSON', exact: true })
          .evaluate((element) => document.activeElement === element),
        true,
      );
      await language(page, 'en-US');
      await welcome
        .getByRole('heading', { name: 'Bring external tools into your workflow' })
        .waitFor();
      await panel.getByRole('button', { name: 'Import JSON', exact: true }).click();
      configuration = page.locator('.mcp-configuration-page');
      await configuration.getByLabel('Paste mcpServers configuration').fill('{"test":{"url":12}}');
      await configuration.getByRole('button', { name: 'Import', exact: true }).click();
      await configuration.getByRole('alert').filter({ hasText: 'Enter an HTTPS URL' }).waitFor();
      await configuration.getByRole('button', { name: 'Cancel', exact: true }).click();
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
      await language(page, 'zh-CN');
      await panel.getByRole('button', { name: '添加服务', exact: true }).click();
      configuration = page.locator('.mcp-configuration-page');
      await configuration.getByLabel('名称', { exact: true }).fill('Local rejection fixture');
      await configuration
        .getByLabel('服务地址', { exact: true })
        .fill('https://user:fixture-secret@example.com');
      await configuration.getByRole('button', { name: '保存', exact: true }).click();
      await configuration.getByRole('alert').filter({ hasText: 'HTTPS 地址' }).waitFor();
      assert.equal(
        await configuration.getByLabel('名称', { exact: true }).inputValue(),
        'Local rejection fixture',
      );
      await configuration.getByLabel('服务地址', { exact: true }).fill('https://127.0.0.1/mcp');
      const advanced = configuration.locator('details').filter({ hasText: '高级设置' });
      await advanced.locator('summary').click();
      await configuration.getByLabel('调用超时（秒）', { exact: true }).fill('0');
      await advanced.locator('summary').click();
      await configuration.getByRole('button', { name: '保存', exact: true }).click();
      assert.equal(
        await advanced.evaluate((element) => (element as HTMLDetailsElement).open),
        true,
      );
      assert.equal(
        await configuration
          .getByLabel('调用超时（秒）', { exact: true })
          .evaluate((element) => document.activeElement === element),
        true,
      );
      assert.equal(
        (await page.evaluate(() => window.limea.mcp.request({ action: 'list' }))).servers.length,
        0,
      );
      await configuration.getByLabel('调用超时（秒）', { exact: true }).fill('60');
      await configuration.locator('summary').filter({ hasText: '认证设置' }).click();
      await configuration
        .getByLabel('请求头 JSON（加密保存）', { exact: true })
        .fill('{"Authorization":"mcp-private-fixture-secret"}');
      await configuration.getByRole('button', { name: '保存', exact: true }).click();
      await configuration.waitFor({ state: 'hidden' });
      const saved = await page.evaluate(() => window.limea.mcp.request({ action: 'list' }));
      assert.equal(saved.servers.length, 1);
      assert.equal(saved.servers[0].hasCredentials, true);
      assert.ok(!JSON.stringify(saved).includes('mcp-private-fixture-secret'));
      assert.equal(await welcome.locator('.knowledge-welcome-icon svg').count(), 1);
      const after = await welcome.boundingBox();
      assert.ok(after);
      assert.equal(after.height, before.height);
      await panel.getByRole('button', { name: '导入 JSON', exact: true }).click();
      configuration = page.locator('.mcp-configuration-page');
      await configuration
        .getByLabel('粘贴 mcpServers 配置')
        .fill('{"文档工具":{"url":"https://docs.example.com/mcp"}}');
      await configuration.getByRole('button', { name: '导入', exact: true }).click();
      await configuration.waitFor({ state: 'hidden' });
      const cards = panel.locator('.mcp-service-card');
      assert.equal(await cards.count(), 2);
      const [a, b] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
      assert.ok(a && b);
      assert.equal(a.x, b.x);
      assert.equal(a.width, b.width);
      assert.ok(a.y >= after.y + after.height);
      assert.ok(b.y >= a.y + a.height);
      await mkdir(resolve('artifacts'), { recursive: true });
      await panel.screenshot({ path: resolve('artifacts/mcp-settings.png') });
      const manage = panel.getByRole('button', {
        name: '管理 Local rejection fixture',
        exact: true,
      });
      await manage.click();
      await panel.locator('.mcp-service-details').waitFor();
      assert.equal(await welcome.locator('.knowledge-welcome-icon svg').count(), 1);
      await panel.getByRole('button', { name: '测试连接 / 刷新工具' }).click();
      await panel.getByRole('alert').waitFor();
      const failed = await page.evaluate(() => window.limea.mcp.request({ action: 'list' }));
      assert.equal(
        failed.servers.find((server) => server.serverId === saved.servers[0].serverId)!.state,
        'disconnected',
      );
      const edit = panel.getByRole('button', { name: '编辑', exact: true });
      await edit.scrollIntoViewIfNeeded();
      const detailScroll = await panel.evaluate((element) => element.scrollTop);
      await edit.click();
      configuration = page.locator('.mcp-configuration-page');
      await configuration.getByRole('heading', { name: '编辑服务', exact: true }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      await configuration.screenshot({ path: resolve('artifacts/mcp-configuration.png') });
      assert.equal(
        await configuration.locator('textarea').count(),
        0,
        'saved credentials must never echo into the edit form',
      );
      await configuration.getByRole('button', { name: '返回服务详情', exact: true }).click();
      assert.equal(await edit.evaluate((element) => document.activeElement === element), true);
      assert.equal(await panel.evaluate((element) => element.scrollTop), detailScroll);
      await edit.click();
      await configuration.getByRole('button', { name: '保存', exact: true }).click();
      await configuration.waitFor({ state: 'hidden' });
      assert.equal(await edit.evaluate((element) => document.activeElement === element), true);
      assert.equal(await panel.locator('.mcp-service-details').count(), 1);
      const edited = await page.evaluate(() => window.limea.mcp.request({ action: 'list' }));
      assert.equal(
        edited.servers.find((server) => server.serverId === saved.servers[0].serverId)!
          .hasCredentials,
        true,
      );
      await panel.getByRole('button', { name: '测试连接 / 刷新工具' }).click();
      await panel.getByRole('alert').waitFor();
      await panel.getByRole('button', { name: '返回服务列表', exact: true }).click();
      assert.equal(await manage.evaluate((element) => document.activeElement === element), true);
      await language(page, 'en-US');
      assert.match(
        await panel.locator('.mcp-service-error').first().innerText(),
        /Connection failed|Only public services/,
      );
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(640, 640);
        win.setSize(860, 760);
      });
      assert.equal(
        await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        true,
      );
      await panel.screenshot({ path: resolve('artifacts/mcp-settings-narrow-en.png') });
      await panel.getByRole('button', { name: 'Add service', exact: true }).click();
      await configuration.getByRole('heading', { name: 'New service', exact: true }).waitFor();
      assert.equal(
        await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        true,
      );
      await configuration.screenshot({
        path: resolve('artifacts/mcp-configuration-narrow-en.png'),
      });
      await configuration.getByRole('button', { name: 'Cancel', exact: true }).click();
      await language(page, 'zh-CN');
      await page.reload();
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await openMcp(page);
      await panel.getByRole('heading', { name: 'Local rejection fixture', exact: true }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.mcp.request({ action: 'list' }))).servers.length,
        2,
      );
      await manage.click();
      await panel.getByRole('button', { name: '移除', exact: true }).click();
      await panel.getByRole('button', { name: '管理 文档工具', exact: true }).waitFor();
      assert.equal(await cards.count(), 1);
      assert.equal(await welcome.locator('.knowledge-welcome-icon svg').count(), 1);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  'MCP details preserve workspace grants, host confirmation and unresolved calls after removing the service',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-mcp-workspace-ui-'));
    const profile = join(root, 'profile');
    const storage = join(profile, 'storage');
    const project = join(root, 'Second project');
    await mkdir(storage, { recursive: true });
    await mkdir(project);
    const f = await mcpFixture(join(storage, 'limea.sqlite'));
    try {
      f.store.registerWorkspace({
        workspaceId: 'second',
        root: project,
        kind: 'project',
        selected: true,
      });
      f.run();
      const execution = f.execution('r');
      f.store.beginMcpCall({
        executionId: execution.executionId,
        runId: 'r',
        snapshot: f.snapshot,
      });
      f.store.finishRun({ runId: 'r', revision: 1, status: 'failed', content: '' });
    } finally {
      f.db.close();
    }
    const app = await electron.launch({
      executablePath,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env: environment(profile),
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await openMcp(page);
      const panel = page.locator('.mcp-settings');
      await panel
        .locator('.mcp-review > summary')
        .filter({ hasText: '1 个调用需要关注' })
        .waitFor();
      await panel.getByRole('button', { name: '管理 Fixture', exact: true }).click();
      const workspace = panel.getByRole('combobox', { name: '启用范围：工作区' });
      assert.match(await workspace.innerText(), /默认工作区/);
      const writeTool = panel.getByRole('checkbox', { name: 'write', exact: true });
      await writeTool.click();
      await page.waitForFunction(
        (element) => element instanceof HTMLInputElement && element.checked && !element.disabled,
        await writeTool.elementHandle(),
      );
      const enabled = panel.getByRole('switch', { name: '在所选工作区启用' });
      await enabled.click();
      await page.waitForFunction(
        (element) =>
          element instanceof HTMLButtonElement &&
          element.getAttribute('aria-checked') === 'true' &&
          !element.disabled,
        await enabled.elementHandle(),
      );
      const readOnly = panel.getByRole('checkbox', { name: '我信任其只读' });
      await hostReview(app, () => readOnly.click(), false);
      await panel.getByRole('alert').filter({ hasText: '已取消核对' }).waitFor();
      assert.equal(await readOnly.isChecked(), false);
      await hostReview(app, () => readOnly.click(), true);
      await page.waitForFunction(async () =>
        (await window.limea.mcp.request({ action: 'list' })).bindings.some(
          (binding) => binding.workspaceId !== 'w' && binding.tools.some((tool) => tool.readOnly),
        ),
      );
      assert.equal(await readOnly.isChecked(), true);
      await workspace.click();
      await page.getByRole('option', { name: /Second project/ }).click();
      assert.equal(await enabled.isChecked(), false);
      assert.equal(
        await panel.getByRole('checkbox', { name: 'write', exact: true }).isChecked(),
        false,
      );
      await workspace.click();
      await page.getByRole('option', { name: /默认工作区/ }).click();
      assert.equal(await enabled.isChecked(), true);
      assert.equal(await readOnly.isChecked(), true);
      await panel.getByRole('button', { name: '移除', exact: true }).click();
      await page.waitForFunction(
        async () => (await window.limea.mcp.request({ action: 'list' })).servers.length === 0,
      );
      assert.equal(await panel.locator('.knowledge-welcome-icon svg').count(), 1);
      assert.equal(await panel.locator('.mcp-service-card').count(), 0);
      await panel.locator('.mcp-review > summary').click();
      await panel.getByRole('heading', { name: 'Fixture / write', exact: true }).waitFor();
      await panel.getByRole('button', { name: '核对结果', exact: true }).click();
      await panel
        .getByLabel('核对说明', { exact: true })
        .fill('Checked remote service; fixture did not apply.');
      await panel.getByRole('combobox', { name: '核对结论', exact: true }).click();
      await page.getByRole('option', { name: '未生效', exact: true }).click();
      await hostReview(
        app,
        () => panel.getByRole('button', { name: '继续核对', exact: true }).click(),
        false,
      );
      await panel.getByRole('alert').filter({ hasText: '已取消核对' }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.limea.mcp.request({ action: 'list' }))).calls.length,
        1,
      );
      assert.equal(
        await panel.getByLabel('核对说明', { exact: true }).inputValue(),
        'Checked remote service; fixture did not apply.',
      );
      await hostReview(
        app,
        () => panel.getByRole('button', { name: '继续核对', exact: true }).click(),
        true,
      );
      await panel.locator('.mcp-review').waitFor({ state: 'hidden' });
      assert.equal(
        (await page.evaluate(() => window.limea.mcp.request({ action: 'list' }))).calls.length,
        0,
      );
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  'MCP partial import preserves progress and does not repeat confirmed saves on retry',
  { timeout: 60000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-mcp-import-ui-'));
    const profile = join(root, 'profile');
    await mkdir(join(profile, 'storage'), { recursive: true });
    const path = join(profile, 'storage', 'limea.sqlite');
    const f = await mcpFixture(path);
    f.db.exec(
      "CREATE TRIGGER mcp_import_failure BEFORE INSERT ON mcp_servers WHEN json_extract(NEW.data,'$.name')='Retry fixture' BEGIN SELECT RAISE(ABORT,'test storage failure'); END",
    );
    f.db.close();
    const app = await electron.launch({
      executablePath,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env: environment(profile),
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await openMcp(page);
      await page
        .locator('.mcp-settings')
        .getByRole('button', { name: '管理 Fixture', exact: true })
        .click();
      await page
        .locator('.mcp-settings')
        .getByRole('button', { name: '导入 JSON', exact: true })
        .click();
      const configuration = page.locator('.mcp-configuration-page');
      await configuration.getByLabel('粘贴 mcpServers 配置').fill(
        JSON.stringify({
          'Saved fixture': { url: 'https://saved.example/mcp' },
          'Retry fixture': { url: 'https://retry.example/mcp' },
        }),
      );
      await configuration.getByRole('button', { name: '导入', exact: true }).click();
      await configuration.getByRole('alert').waitFor();
      await configuration.getByText('已添加 1 个服务；重试将从未完成的条目继续。').waitFor();
      const before = (await page.evaluate(() => window.limea.mcp.request({ action: 'list' })))
        .servers;
      assert.equal(before.filter((server) => server.name === 'Saved fixture').length, 1);
      const seed = new DatabaseSync(path);
      try {
        seed.exec('DROP TRIGGER mcp_import_failure');
      } finally {
        seed.close();
      }
      await configuration.getByRole('button', { name: '导入', exact: true }).click();
      await configuration.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.mcp-service-details').count(), 0);
      assert.equal(await page.locator('.mcp-welcome .knowledge-welcome-icon svg').count(), 1);
      const after = (await page.evaluate(() => window.limea.mcp.request({ action: 'list' })))
        .servers;
      assert.equal(after.filter((server) => server.name === 'Saved fixture').length, 1);
      assert.equal(after.filter((server) => server.name === 'Retry fixture').length, 1);
      assert.equal(
        after.find((server) => server.name === 'Saved fixture')!.serverId,
        before.find((server) => server.name === 'Saved fixture')!.serverId,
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
