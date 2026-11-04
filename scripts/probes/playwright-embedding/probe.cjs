/* global __dirname, document */
const process = require('node:process');
const { app, BrowserWindow, WebContentsView } = require('electron');
const { createRequire } = require('node:module');
const { createServer } = require('node:http');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { connectView } = require('./transport.cjs');
let requirePlaywright = require;
try {
  require.resolve('playwright-core');
} catch {
  requirePlaywright = createRequire(require.resolve('playwright/package.json'));
}
const { chromium } = requirePlaywright('playwright-core');
const output = process.env.LIMEA_PW_ASSESSMENT_OUTPUT || __dirname;
app.setPath('userData', process.env.LIMEA_PW_ASSESSMENT_PROFILE);
app.commandLine.appendSwitch('site-per-process');
mkdirSync(output, { recursive: true });
const report = {
  versions: {
    ...process.versions,
    playwright: requirePlaywright('playwright-core/package.json').version,
  },
  checks: [],
  limitations: [],
  logs: [],
  errors: [],
  methods: new Set(),
};
const connections = [];
const views = [];
let window;
let server;
async function check(name, body) {
  const start = performance.now();
  await body();
  report.checks.push({ name, ms: Math.round(performance.now() - start) });
  console.log('PASS', name);
}
function markup(frame) {
  return `<!doctype html><meta charset="utf-8"><title>LimeA Playwright assessment</title>
    <style>body{font:16px sans-serif;padding:16px}input,button{margin:4px;padding:6px}.box{display:inline-block;width:100px;height:65px;background:#dce4fb;margin:8px;padding:8px}iframe{width:600px;height:260px}#card{touch-action:none}#slider{width:240px}</style>
    <label>Value<input aria-label="Value"></label><button onclick="document.querySelector('#result').textContent=document.querySelector('input').value">Apply</button><output id="result"></output>
    <div><div class="box" draggable="true" id="card" ondragstart="event.dataTransfer.setData('text/plain','card')">Card</div><div class="box" id="drop" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent=event.dataTransfer.getData('text/plain')">Drop here</div></div>
    <input id="slider" aria-label="Size" type="range" min="0" max="100" value="0">
    ${frame ? `<iframe title="Same origin" src="/frame"></iframe><iframe title="Cross origin" src="${frame}/frame"></iframe>` : ''}`;
}
app
  .whenReady()
  .then(async () => {
    server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(markup(req.url === '/frame' ? '' : `http://localhost:${server.address().port}`));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    window = new BrowserWindow({
      width: 1100,
      height: 850,
      show: false,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    await window.loadURL('data:text/html,<title>Product UI outside browser scope</title>');
    for (const name of ['a', 'b']) {
      const view = new WebContentsView({
        webPreferences: {
          partition: `assessment-${name}`,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
      views.push(view);
      view.setBounds({ x: 0, y: 0, width: 1050, height: 800 });
      window.contentView.addChildView(view);
      view.setVisible(name === 'b');
      await view.webContents.loadURL(url);
      const connection = await connectView(view.webContents, chromium, report);
      connection.page.setDefaultTimeout(10000);
      connections.push(connection);
    }
    const [a, b] = connections;
    await check('public-transport-no-debug-port-two-native-pages', async () => {
      assert.equal(app.commandLine.hasSwitch('remote-debugging-port'), false);
      assert.equal(app.commandLine.hasSwitch('remote-debugging-pipe'), false);
      assert.equal(a.browser.contexts()[0].pages().length, 1);
      assert.equal(b.browser.contexts()[0].pages().length, 1);
      assert.notEqual(a.rootId, b.rootId);
    });
    await check('hidden-a-and-b-concurrent-fill-click', async () => {
      await Promise.all(
        connections.map(async (c, i) => {
          await c.page.getByRole('textbox', { name: 'Value', exact: true }).fill(`session-${i}`);
          await c.page.getByRole('button', { name: 'Apply', exact: true }).click();
          assert.equal(await c.page.locator('#result').textContent(), `session-${i}`);
        }),
      );
    });
    await check('same-origin-frame-read-fill-click', async () => {
      const f = a.page.frameLocator('iframe[title="Same origin"]');
      await f.getByRole('textbox', { name: 'Value' }).fill('same-frame');
      await f.getByRole('button', { name: 'Apply' }).click();
      assert.equal(await f.locator('#result').textContent(), 'same-frame');
    });
    await check('cross-origin-oopif-read-fill-click', async () => {
      const f = a.page.frameLocator('iframe[title="Cross origin"]');
      await f.getByRole('textbox', { name: 'Value' }).fill('cross-frame');
      await f.getByRole('button', { name: 'Apply' }).click();
      assert.equal(await f.locator('#result').textContent(), 'cross-frame');
      assert.ok(
        [...a.targets.values()].some((t) => t.type === 'iframe'),
        'must exercise real out-of-process iframe',
      );
    });
    await check('native-html-drag-and-drop', async () => {
      await a.page.locator('#card').dragTo(a.page.locator('#drop'));
      assert.equal(await a.page.locator('#drop').textContent(), 'card');
    });
    await check('ordinary-range-mouse-down-move-up', async () => {
      const box = await a.page.locator('#slider').boundingBox();
      await a.page.mouse.move(box.x + 8, box.y + box.height / 2);
      await a.page.mouse.down();
      try {
        await a.page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 });
      } finally {
        await a.page.mouse.up();
      }
      assert.ok(Number(await a.page.locator('#slider').inputValue()) > 50);
    });
    await check('public-aria-snapshot', async () => {
      assert.match(await a.page.locator('body').ariaSnapshot(), /Apply/);
      assert.match(
        await a.page.frameLocator('iframe[title="Cross origin"]').locator('body').ariaSnapshot(),
        /cross-frame/,
      );
    });
    await check('public-ai-snapshot-and-frame-ref', async () => {
      const snapshot = await a.page.ariaSnapshot({ mode: 'ai' });
      writeFileSync(join(output, 'snapshot.txt'), snapshot);
      const frameRef = snapshot.match(/textbox "Value" \[ref=(f\d+e\d+)\]/)?.[1];
      assert.ok(frameRef, snapshot);
      await a.page.getByRef(frameRef).fill('via-public-ref');
      assert.equal(await a.page.getByRef(frameRef).inputValue(), 'via-public-ref');
    });
    await check('target-scope-ui-other-session-denied', async () => {
      // Test the transport boundary directly without granting a browser-root CDP session.
      let id = -1000;
      async function request(method, params = {}) {
        const requestId = id--;
        const previous = a.transport.onmessage;
        return new Promise((resolve, reject) => {
          a.transport.onmessage = (msg) => {
            if (msg.id !== requestId) return previous?.(msg);
            a.transport.onmessage = previous;
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          };
          a.transport.send({ id: requestId, method, params });
        });
      }
      const { targetInfos } = await request('Target.getTargets');
      assert.ok(
        !targetInfos.some(
          (t) =>
            t.targetId === b.rootId ||
            t.targetId === window.webContents.getOrCreateDevToolsTargetId(),
        ),
      );
      await assert.rejects(
        request('Target.attachToTarget', { targetId: b.rootId, flatten: true }),
        /out-of-scope/,
      );
      await assert.rejects(request('Browser.close'), /not-supported/);
    });
    try {
      await a.page.screenshot({ path: join(output, 'playwright-hidden.png'), timeout: 5000 });
      report.logs.push('Playwright hidden screenshot succeeded');
    } catch (error) {
      report.limitations.push({
        name: 'playwright-hidden-screenshot',
        error: error.message.split('\n')[0],
      });
      console.log('LIMITATION playwright-hidden-screenshot', error.message.split('\n')[0]);
    }
    await check('electron-hidden-native-screenshot', async () => {
      const png = (await views[0].webContents.capturePage(undefined, { stayHidden: true })).toPNG();
      assert.ok(png.length > 1500);
      writeFileSync(join(output, 'hidden-a.png'), png);
    });
    await check('visible-b-while-hidden-a-continues', async () => {
      window.showInactive();
      await Promise.all(
        connections.map(async (c, i) => {
          const start = performance.now();
          await c.page
            .getByRole('textbox', { name: 'Value', exact: true })
            .fill(`visible-comparison-${i}`);
          await c.page.getByRole('button', { name: 'Apply', exact: true }).click();
          assert.equal(await c.page.locator('#result').textContent(), `visible-comparison-${i}`);
          report.logs.push({
            page: i === 0 ? 'hidden-a' : 'visible-b',
            fillClickMs: Math.round(performance.now() - start),
          });
        }),
      );
      assert.equal(views[0].getVisible(), false);
      assert.equal(views[1].getVisible(), true);
    });
    await check('minimized-window-and-hidden-views', async () => {
      window.showInactive();
      window.minimize();
      views.forEach((v) => v.setVisible(false));
      await Promise.all(
        connections.map(async (c, i) => {
          await c.page.getByRole('textbox', { name: 'Value', exact: true }).fill(`minimized-${i}`);
          await c.page.getByRole('button', { name: 'Apply', exact: true }).click();
          assert.equal(await c.page.locator('#result').textContent(), `minimized-${i}`);
        }),
      );
      assert.equal(window.isFocused(), false);
      window.hide();
    });
    await check('abort-auto-wait-no-late-click', async () => {
      const controller = new AbortController();
      const waiting = a.page
        .getByRole('button', { name: 'Later' })
        .click({ signal: controller.signal });
      setTimeout(() => controller.abort(), 100);
      await assert.rejects(waiting, /abort/i);
      await a.page.evaluate(() => {
        const el = document.createElement('button');
        el.textContent = 'Later';
        el.onclick = () => {
          document.body.dataset.lateClick = 'yes';
        };
        document.body.append(el);
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await a.page.locator('body').getAttribute('data-late-click'), null);
    });
    await check('connection-release-preserves-page-and-other-session', async () => {
      await a.browser.close();
      assert.equal(views[0].webContents.isDestroyed(), false);
      assert.equal(
        await views[0].webContents.executeJavaScript(
          'document.querySelector("#result").textContent',
        ),
        'minimized-0',
      );
      await b.page.getByRole('textbox', { name: 'Value', exact: true }).fill('b-still-running');
      assert.equal(
        await b.page.getByRole('textbox', { name: 'Value', exact: true }).inputValue(),
        'b-still-running',
      );
    });
    await check('reconnect-same-native-page', async () => {
      const again = await connectView(views[0].webContents, chromium, report);
      connections.push(again);
      assert.equal(again.rootId, a.rootId);
      assert.equal(await again.page.locator('#result').textContent(), 'minimized-0');
      await again.page
        .getByRole('textbox', { name: 'Value', exact: true })
        .fill('after-human-handoff');
      assert.equal(
        await again.page.getByRole('textbox', { name: 'Value', exact: true }).inputValue(),
        'after-human-handoff',
      );
    });
  })
  .then(
    () => finish(0),
    (error) => {
      report.failure = error.stack;
      console.error(error);
      finish(1);
    },
  );
function finish(code) {
  for (const c of connections) c.transport.close();
  writeFileSync(
    join(output, 'result.json'),
    JSON.stringify({ ...report, methods: [...report.methods] }, null, 2),
  );
  for (const view of views)
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  if (window && !window.isDestroyed()) window.destroy();
  server?.close();
  app.exit(code);
}
