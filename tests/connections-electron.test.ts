import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import type { ConnectionView } from '../src/shared/contracts/connections.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };

test(
  '真实宿主加载版本10插件，连接桥拒绝越权，插件独立页展示授权、许可与远程结果不明',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-connections-'));
    const plugin = join(root, 'plugin');
    await mkdir(plugin);
    const realPlugin = process.env['LIMEA_TEST_NOTION_PLUGIN_DIR'];
    const pluginName = realPlugin ? 'Notion' : 'Notion 只读';
    if (realPlugin) await cp(realPlugin, plugin, { recursive: true });
    else {
      await writeFile(
        join(plugin, 'limea.plugin.json'),
        JSON.stringify({
          id: 'connectors.notion',
          name: 'Notion 只读',
          version: '1.1.0',
          apiVersion: 10,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
          page: { entry: 'page.mjs', description: '插件页面测试', author: 'Fixture' },
          connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
        }),
      );
      await writeFile(join(plugin, 'backend.mjs'), 'export function apply() {}');
      await writeFile(
        join(plugin, 'page.mjs'),
        `export function mount(root, ctx) {
        const heading=document.createElement('strong');root.append(heading);
        ctx.connections.request({action:'resolve-unknown',executionId:'fixture-unknown'}).then(()=>document.documentElement.dataset.unsafeResolve='accepted').catch(()=>document.documentElement.dataset.unsafeResolve='denied');
        const handles=[];
        const draw = v => { heading.textContent=v.authorization?.status==='authorizing'?'等待浏览器授权':v.connection?.status==='connected'?v.connection.workspaceName:v.connection?.remoteRevocation==='unknown'?'本地连接已关闭，远程撤销结果无法确认':'尚未连接账号'; };
        const unsubscribe=ctx.connections.subscribe(draw);
        for(const [action,label] of [['authorize','连接 Notion'],['resume','继续授权'],['disconnect','断开连接']]){
          const slot=document.createElement('span');root.append(slot);
          handles.push(ctx.controls.mount(slot,{type:'button',label,onPress:()=>ctx.connections.request({action}).then(draw)}));
        }
        ctx.connections.request({action:'view'}).then(draw);
        return ()=>{unsubscribe();for(const h of handles)h.destroy();root.replaceChildren();};
      }`,
      );
    }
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
      page.setDefaultTimeout(12000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.waitForFunction(() => Boolean(window.limea));
      await assert.rejects(
        page.evaluate(() =>
          window.limea.connectionRequest({
            pluginId: 'connectors.notion',
            installationId: '11111111-1111-4111-8111-111111111111',
            digest: 'a'.repeat(64),
            request: { action: 'view' },
          }),
        ),
        /connection-access-denied/,
      );
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, plugin);
      await page.evaluate(async () => {
        await window.limea.importPlugin();
        await window.limea.setPluginEnabled({ pluginId: 'connectors.notion', enabled: true });
      });
      const access = await page.evaluate(
        async () =>
          (await window.limea.getPluginSettings()).plugins.find(
            (p) => p.id === 'connectors.notion',
          )!.connectionAccess!,
      );
      const initial = await page.evaluate(
        (access) =>
          window.limea.connectionRequest({
            pluginId: 'connectors.notion',
            digest: access.digest,
            installationId: access.installationId,
            request: { action: 'view' },
          }),
        access,
      );
      assert.equal(initial.connection, null);
      assert.equal(initial.plugin.active, true);
      await assert.rejects(
        page.evaluate(
          (access) =>
            window.limea.connectionRequest({
              pluginId: 'connectors.notion',
              digest: access.digest,
              installationId: access.installationId,
              request: { action: 'grant', allowed: true },
            }),
          access,
        ),
        /connection-grant-unavailable/,
      );
      await assert.rejects(
        page.evaluate(
          (access) =>
            window.limea.connectionRequest({
              pluginId: 'other.plugin',
              digest: access.digest,
              installationId: access.installationId,
              request: { action: 'view' },
            }),
          access,
        ),
        /connection-access-denied/,
      );
      await assert.rejects(
        page.evaluate(
          (access) =>
            window.limea.connectionRequest({
              pluginId: 'connectors.notion',
              digest: access.digest,
              installationId: access.installationId,
              request: { action: 'open', ciphertext: 'forbidden' } as never,
            }),
          access,
        ),
        /connection-operation-failed/,
      );
      // UI phase fixtures begin after verifying the real main -> utility -> database contract above.
      await app.evaluate(({ ipcMain, BrowserWindow }, channel) => {
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1350, height: 950 });
        const state: ConnectionView = {
          revision: 1,
          connection: null,
          authorization: null,
          operation: null,
          plugin: { installed: true, active: true, allowed: false, name: 'Notion 只读' },
        };
        let unknownWrites = [
          {
            executionId: 'fixture-unknown',
            inputJson: '{"method":"POST","path":"/v1/pages","body":{"title":"需要核对的页面"}}',
            createdAt: 1700000000000,
          },
        ];
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, raw) => {
          const input = raw.request;
          if (input.action === 'review-unknown')
            return { ok: true, value: { ...state, unknownWrites } };
          if (input.action === 'resolve-unknown') {
            unknownWrites = unknownWrites.filter(
              (entry) => entry.executionId !== input.executionId,
            );
            return { ok: true, value: { ...state, unknownWrites } };
          }
          if (input.action === 'authorize')
            state.authorization = {
              status: 'authorizing',
              pending: true,
              expiresAt: Date.now() + 600000,
              error: null,
            };
          if (input.action === 'resume') {
            state.authorization = {
              status: 'completed',
              pending: false,
              expiresAt: Date.now() + 600000,
              error: null,
            };
            state.connection = {
              id: 'connection',
              generation: 1,
              status: 'connected',
              workspaceName: '测试工作区',
              userKnown: true,
              expiresAt: null,
              expiryKnowledge: 'unknown',
              remoteRevocation: 'not_requested',
              error: null,
            };
            state.plugin.allowed = true;
          }
          if (input.action === 'grant') state.plugin.allowed = input.allowed;
          if (input.action === 'disconnect') {
            state.connection!.status = 'disconnected';
            state.connection!.remoteRevocation = 'unknown';
            state.plugin.allowed = false;
          }
          if (input.action !== 'view') state.revision++;
          return { ok: true, value: state };
        });
      }, DESKTOP_IPC.connectionRequest);
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      await page
        .getByRole('article', { name: pluginName, exact: true })
        .getByRole('button', { name: '打开插件', exact: true })
        .click();
      const panel = page.locator('.plugin-detail-page:visible');
      await panel.getByRole('heading', { name: pluginName, exact: true }).waitFor();
      if (!realPlugin)
        await page.waitForFunction(
          () => document.documentElement.dataset.unsafeResolve === 'denied',
        );
      await panel.getByRole('heading', { name: '等待核对的写入' }).waitFor();
      assert.match(await panel.getByLabel('需要核对的完整写入请求').innerText(), /需要核对的页面/);
      await panel.getByRole('button', { name: '已核对，允许重新审批' }).click();
      await panel.getByRole('heading', { name: '等待核对的写入' }).waitFor({ state: 'detached' });
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await panel.locator('.plugin-detail-illustration').count(), realPlugin ? 1 : 0);
      if (realPlugin) {
        await page.waitForFunction(() =>
          [
            ...document.querySelectorAll<HTMLImageElement>(
              '.plugin-detail-icon img, .plugin-detail-illustration',
            ),
          ].every((img) => img.complete && img.naturalWidth > 0),
        );
        await panel.locator('[data-plugin-settings-control="icon"]').first().waitFor();
        assert.equal(
          await panel
            .getByRole('button', { name: '连接 Notion', exact: true })
            .locator('svg')
            .count(),
          1,
        );
      }
      await panel.getByText('尚未连接账号', { exact: true }).waitFor();
      assert.equal(await panel.getByRole('button', { name: '允许插件使用' }).isDisabled(), true);
      await panel.getByRole('button', { name: '连接 Notion', exact: true }).click();
      await panel.getByText('等待浏览器授权', { exact: true }).waitFor();
      await panel.getByRole('button', { name: '继续授权' }).click();
      await panel.getByText('测试工作区', { exact: true }).waitFor();
      await panel.getByText('已允许使用当前连接', { exact: true }).waitFor();
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('button')).some(
          (button) => button.textContent === '撤销插件权限' && !button.disabled,
        ),
      );
      await mkdir(resolve('artifacts'), { recursive: true });
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1350, height: 1700 }),
      );
      await panel.evaluate((el) => el.scrollTo(0, 0));
      await panel.screenshot({ path: resolve('artifacts/plugin-notion-connected.png') });
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setBounds({ width: 960, height: 760 }),
      );
      assert.equal(await panel.evaluate((el) => el.scrollWidth > el.clientWidth), false);
      await panel.screenshot({ path: resolve('artifacts/plugin-notion-narrow.png') });
      await panel.getByRole('button', { name: '断开连接', exact: true }).click();
      await panel.getByText(/远程撤销结果无法确认/).waitFor();
      assert.equal(await panel.getByRole('button', { name: '允许插件使用' }).isDisabled(), true);
      await panel.getByRole('button', { name: '管理', exact: true }).click();
      await page.getByRole('button', { name: '停用插件', exact: true }).click();
      await panel.getByText('启用插件后，可使用它的专属页面。', { exact: true }).waitFor();
      assert.equal(await panel.locator('.plugin-surface').count(), 0);
      await panel.getByRole('button', { name: '启用插件', exact: true }).click();
      await panel.getByText(/远程撤销结果无法确认/).waitFor();
      await panel.getByRole('button', { name: '插件', exact: true }).click();
      await page.getByRole('article', { name: pluginName, exact: true }).waitFor();
      assert.equal(await page.locator('.plugin-detail-page').count(), 0);
      // Page-only plugins may provide artwork without declaring an account connection.
      for (const broken of [false, true]) {
        const id = broken ? 'fixture.broken-art' : 'fixture.art';
        const source = join(root, id);
        await mkdir(source);
        await writeFile(
          join(source, 'limea.plugin.json'),
          JSON.stringify({
            id,
            name: id,
            version: '1.0.0',
            apiVersion: 10,
            hostVersion: '>=0.1.0',
            entry: 'backend.mjs',
            page: { entry: 'page.mjs', description: 'Artwork fixture', illustration: 'cover.png' },
            resources: ['icon.png'],
          }),
        );
        await writeFile(join(source, 'backend.mjs'), 'export function apply() {}');
        await writeFile(
          join(source, 'page.mjs'),
          `export function mount(root) {
          if (${!broken} && !globalThis.fixturePageLoaded) {globalThis.fixturePageLoaded=true;throw new Error('retry-fixture');}
          root.textContent='插件页面内容';return()=>root.replaceChildren();
        }`,
        );
        const png = broken
          ? Buffer.from('broken')
          : Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7WQAAAAASUVORK5CYII=',
              'base64',
            );
        await writeFile(join(source, 'cover.png'), png);
        await writeFile(join(source, 'icon.png'), png);
        await app.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, source);
        await page.getByRole('button', { name: '导入插件', exact: true }).click();
        await page
          .getByRole('article', { name: id, exact: true })
          .getByRole('button', { name: '打开插件', exact: true })
          .click();
        const detail = page.locator('.plugin-detail-page:visible');
        await detail.getByText('启用插件后，可使用它的专属页面。', { exact: true }).waitFor();
        if (broken)
          await detail.locator('.plugin-detail-illustration').waitFor({ state: 'detached' });
        else
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLImageElement>('.plugin-detail-illustration')
                ?.naturalWidth === 1,
          );
        assert.equal(await detail.locator('.plugin-surface').count(), 0);
        await detail.getByRole('button', { name: '启用插件', exact: true }).click();
        if (!broken) await detail.getByRole('button', { name: '重新加载', exact: true }).click();
        await detail.getByText('插件页面内容', { exact: true }).waitFor();
        assert.equal(await detail.locator('.plugin-detail-permission').count(), 0);
        await detail.getByRole('button', { name: '插件', exact: true }).click();
      }
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
