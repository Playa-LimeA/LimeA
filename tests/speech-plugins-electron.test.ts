import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, cp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'vite';
import { createPackage } from '@electron/asar';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

test(
  '真实桌面加载双渠道、影子树面板、本地资源校验与无密钥 WAV 合成',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-speech-plugin-ui-'));
    const env = {
      ...process.env,
      LIMEA_USER_DATA_DIR: root,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env['ELECTRON_RUN_AS_NODE'];
    delete env['ELECTRON_RENDERER_URL'];
    const app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env: Object.fromEntries(
        Object.entries(env).filter((v): v is [string, string] => v[1] !== undefined),
      ),
    });
    let diagnostics = '';
    app.process().stdout?.on('data', (v: Buffer) => {
      diagnostics += v.toString();
    });
    app.process().stderr?.on('data', (v: Buffer) => {
      diagnostics += v.toString();
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      for (let i = 0; i < 300; i++) {
        const state = await page.evaluate(() =>
          (window as unknown as { limea: DesktopApi }).limea.getStartupState(),
        );
        if (state.phase === 'shell-ready') break;
        if (i === 299) throw new Error(JSON.stringify(state));
        await new Promise((r) => setTimeout(r, 100));
      }
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, resolve('examples/speech-plugin'));
      await page.evaluate(async () => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        await api.importPlugin();
        await api.setPluginEnabled({ pluginId: 'example.speech', enabled: true });
      });
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '语音合成', exact: true }).click();
      const minimax = page.getByRole('button', { name: 'MiniMax', exact: true });
      await minimax.waitFor();
      assert.equal(await minimax.getAttribute('aria-pressed'), 'true');
      assert.equal(
        await page
          .getByRole('switch', { name: '启用语音合成', exact: true })
          .getAttribute('data-state'),
        'unchecked',
      );
      await page.getByRole('button', { name: '本机提示音', exact: true }).click();
      await page.getByRole('switch', { name: '启用语音合成', exact: true }).click();
      const duration = page.getByRole('slider', { name: '时长', exact: true });
      await duration.press('Home');
      await duration.press('ArrowRight');
      assert.equal(await duration.getAttribute('aria-valuenow'), '0.2');
      await page.getByRole('textbox', { name: '档案名称', exact: true }).fill('本机提示音档案');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
      const audio = await page.evaluate(async () => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        const id = crypto.randomUUID();
        const terminal = new Promise<string>((resolve, reject) => {
          const off = api.onSpeechEvent((e) => {
            if (e.requestId !== id) return;
            if (e.type === 'complete') {
              off();
              resolve(e.cacheKey);
            } else if (e.type === 'error') {
              off();
              reject(new Error(e.code));
            }
          });
        });
        await api.startSpeech({ requestId: id, text: 'local tone' });
        return api.getSpeechAudio(await terminal);
      });
      assert.equal(audio.format, 'wav');
      assert.equal(Buffer.from(audio.base64, 'base64').toString('ascii', 0, 4), 'RIFF');
      const save = page.getByRole('button', { name: '保存', exact: true });
      const padding = await save.evaluate((e) => getComputedStyle(e).padding);
      await page.getByRole('button', { name: '提示音面板', exact: true }).click();
      await page.locator('.speech-plugin-panel').getByLabel('频率', { exact: true }).waitFor();
      assert.equal(await save.evaluate((e) => getComputedStyle(e).padding), padding);
      await save.click();
      await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
      await page.getByRole('button', { name: '扫描本机模型', exact: true }).click();
      await page.getByRole('status').filter({ hasText: 'Local sine tone' }).waitFor();
      const base = await page.evaluate(async () => {
        const v = await (window as unknown as { limea: DesktopApi }).limea.getSpeechChannels();
        return v.channels.find((c) => c.descriptor.id === v.selectedProviderId)!.resourceBase!;
      });
      const codes = await app.evaluate(
        async ({ session }, base) =>
          Promise.all(
            ['panel.mjs', 'backend.mjs', 'limea.plugin.json', '%2e%2e%2fbackend.mjs'].map(
              async (name) => (await session.defaultSession.fetch(base + name)).status,
            ),
          ),
        base,
      );
      assert.deepEqual(codes, [200, 403, 403, 403]);
      await page.setViewportSize({ width: 850, height: 900 });
      await page.screenshot({
        path: resolve('internal-docs/speech-plugin-panel.png'),
        fullPage: true,
      });
      assert.equal(
        await page
          .locator('.settings-page-content:visible')
          .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        true,
      );
      await page.evaluate(async () => {
        await (window as unknown as { limea: DesktopApi }).limea.setPluginEnabled({
          pluginId: 'example.speech',
          enabled: false,
        });
      });
      assert.equal(
        await app.evaluate(
          async ({ session }, url) => (await session.defaultSession.fetch(url)).status,
          base + 'panel.mjs',
        ),
        403,
      );
      assert.deepEqual(errors, []);
    } catch (error) {
      throw new Error(
        diagnostics.slice(-10000) +
          '\n' +
          (await page
            .locator('body')
            .innerText()
            .catch(() => '')),
        { cause: error },
      );
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  '资源协议在独立会话的普通文件、ASAR 页面和开发来源中均可装载',
  { timeout: 90000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-speech-protocol-'));
    let server: ReturnType<typeof createServer> | undefined;
    try {
      const plugin = join(root, 'plugin');
      await cp(resolve('examples/speech-plugin'), plugin, { recursive: true });
      const entry = join(root, 'entry.ts'),
        output = join(root, 'app'),
        renderer = join(root, 'renderer');
      await mkdir(renderer);
      const source = resolve('src/main/plugins/plugin-resources.ts').replaceAll('\\', '/');
      const inspector = resolve('src/plugins/backend/plugin-host.ts').replaceAll('\\', '/');
      await writeFile(
        entry,
        `
import {app,BrowserWindow} from 'electron';
import {registerPluginScheme,createPluginResources} from ${JSON.stringify(source)};
import {inspectPlugin} from ${JSON.stringify(inspector)};
registerPluginScheme();
app.setPath('userData',${JSON.stringify(join(root, 'user-data'))});
async function start(){
await app.whenReady();
const checked=await inspectPlugin(${JSON.stringify(plugin)});
const record={manifest:checked.manifest,directory:checked.root,digest:checked.digest,enabled:true,pendingUpdate:false};
globalThis.resourceEnabled=true;
const window=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,partition:'persist:speech-protocol-fixture'}});
const resources=createPluginResources({records:async()=>globalThis.resourceEnabled?[record]:[],windowUrl:()=>window.webContents.getURL()});
resources.register(window.webContents.session);
globalThis.resourceBase='limea-plugin://'+record.digest+'/';
const page=process.argv.find((v)=>v.startsWith('--fixture-page=')).slice('--fixture-page='.length);
if(page.startsWith('http:'))await window.loadURL(page);else await window.loadFile(page);
app.on('window-all-closed',()=>app.quit());
}
void start().catch((error)=>{console.error(error);app.quit();});
`,
      );
      await build({
        configFile: false,
        publicDir: false,
        logLevel: 'error',
        ssr: { noExternal: true },
        build: {
          ssr: entry,
          outDir: output,
          emptyOutDir: false,
          rolldownOptions: {
            external: ['electron'],
            output: { format: 'cjs', entryFileNames: 'main.cjs' },
          },
        },
      });
      const { inspectPlugin } = await import('../src/plugins/backend/plugin-host.ts');
      const checked = await inspectPlugin(plugin);
      const base = 'limea-plugin://' + checked.digest + '/';
      const csp =
        "default-src 'self';script-src 'self' limea-plugin:;style-src 'self' 'unsafe-inline' limea-plugin:;img-src 'self' limea-plugin:;connect-src 'self';object-src 'none';base-uri 'self'";
      await writeFile(
        join(renderer, 'index.html'),
        `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Loading</title></head><body><div id="panel"></div><script type="module" src="./app.mjs"></script></body></html>`,
      );
      await writeFile(
        join(renderer, 'app.mjs'),
        `
const mod=await import(${JSON.stringify(base + 'panel.mjs')});
const shadow=document.querySelector('#panel').attachShadow({mode:'open'});
const content=document.createElement('div'),overlay=document.createElement('div');shadow.append(content,overlay);
mod.mount(content,{language:'en',configuration:{configurationId:'test',revision:0,schemaVersion:1,options:{frequency:440,duration:0.5},credentials:{}},overlayContainer:overlay,updateOptions(){},setSecret(){},chooseFile:async()=>null,action:async()=>[],signal:new AbortController().signal});
document.title='plugin-ready';
`,
      );
      await createPackage(renderer, join(root, 'ui.asar'));
      server = createServer(async (request, response) => {
        const file = request.url === '/app.mjs' ? 'app.mjs' : 'index.html';
        response.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' : 'text/html');
        response.end(await readFile(join(renderer, file)));
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No server address');
      for (const pageUrl of [
        join(renderer, 'index.html'),
        join(root, 'ui.asar', 'index.html'),
        `http://127.0.0.1:${address.port}/index.html`,
      ]) {
        const env = { ...process.env };
        delete env['ELECTRON_RUN_AS_NODE'];
        delete env['ELECTRON_RENDERER_URL'];
        const app = await electron.launch({
          executablePath: electronPath as unknown as string,
          args: [join(output, 'main.cjs'), '--fixture-page=' + pageUrl],
          env: Object.fromEntries(
            Object.entries(env).filter((v): v is [string, string] => v[1] !== undefined),
          ),
        });
        let diagnostics = '';
        app.process().stderr?.on('data', (v: Buffer) => {
          diagnostics += v.toString();
        });
        app.process().stdout?.on('data', (v: Buffer) => {
          diagnostics += v.toString();
        });
        try {
          const page = await app.firstWindow();
          await page.waitForFunction(() => document.title === 'plugin-ready');
          assert.equal(
            await page.getByRole('spinbutton', { name: 'Frequency', exact: true }).inputValue(),
            '440',
          );
          assert.equal(
            await app.evaluate(
              async ({ BrowserWindow }, base) =>
                (
                  await BrowserWindow.getAllWindows()[0]!.webContents.session.fetch(
                    base + 'backend.mjs',
                  )
                ).status,
              base,
            ),
            403,
          );
          await app.evaluate(() => {
            (globalThis as unknown as { resourceEnabled: boolean }).resourceEnabled = false;
          });
          assert.equal(
            await app.evaluate(
              async ({ BrowserWindow }, base) =>
                (
                  await BrowserWindow.getAllWindows()[0]!.webContents.session.fetch(
                    base + 'panel.mjs',
                  )
                ).status,
              base,
            ),
            403,
          );
        } catch (error) {
          throw new Error(pageUrl + '\n' + diagnostics, { cause: error });
        } finally {
          await app.close();
        }
      }
    } finally {
      await new Promise<void>((resolve) => {
        if (server) server.close(() => resolve());
        else resolve();
      });
      await rm(root, { recursive: true, force: true });
    }
  },
);
