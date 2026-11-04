const process = require('node:process');
const { app, BrowserWindow } = require('electron');
const { createServer } = require('node:http');
const { writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { connectView } = require('./transport.cjs');

app.setPath('userData', process.env.LIMEA_PW_ASSESSMENT_PROFILE);
const output = process.env.LIMEA_PW_ASSESSMENT_OUTPUT;
mkdirSync(output, { recursive: true });
const report = { checks: [], methods: new Set(), errors: [] };
const guests = [];
const connections = [];
let window;
let server;
const check = async (name, action) => {
  await action();
  report.checks.push(name);
  console.log('PASS', name);
};
app
  .whenReady()
  .then(async () => {
    server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        "<label>Value<input></label><button onclick=\"document.querySelector('output').textContent=document.querySelector('input').value\">Apply</button><output>empty</output>",
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 760,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webviewTag: true,
        backgroundThrottling: false,
      },
    });
    window.webContents.on('will-attach-webview', (event, preferences, params) => {
      if (!params.src.startsWith(origin + '/')) return event.preventDefault();
      delete preferences.preload;
      preferences.nodeIntegration = false;
      preferences.contextIsolation = true;
      preferences.sandbox = true;
      preferences.backgroundThrottling = false;
    });
    const ready = Promise.withResolvers();
    const loaded = new Set();
    window.webContents.on('did-attach-webview', (_event, guest) => {
      guest.setWindowOpenHandler(() => ({ action: 'deny' }));
      guests.push(guest);
      guest.once('did-finish-load', () => {
        loaded.add(guest.id);
        if (loaded.size === 2) ready.resolve();
      });
    });
    const fixture = join(output, 'host.html');
    writeFileSync(
      fixture,
      `<style>html,body{margin:0;height:100%}#stage{position:fixed;inset:50px 0 0 300px}webview{display:flex;position:absolute;inset:0;width:100%;height:100%}#a{opacity:0;pointer-events:none}</style><main id="stage"><webview id="a" partition="assessment-a" src="${origin}/a"></webview><webview id="b" partition="assessment-b" src="${origin}/b"></webview></main>`,
    );
    await window.loadFile(fixture);
    await Promise.race([
      ready.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('webview-ready-timeout')), 10000),
      ),
    ]);
    window.showInactive();
    for (const guest of guests) connections.push(await connectView(guest, chromium, report));
    const work = async (c, value) => {
      c.page.setDefaultTimeout(8000);
      await c.page.getByRole('textbox', { name: 'Value' }).fill(value);
      console.log(
        'INPUT',
        c.page.url(),
        await c.page.getByRole('textbox', { name: 'Value' }).inputValue(),
      );
      await c.page.getByRole('button', { name: 'Apply' }).click();
      assert.equal(await c.page.locator('output').textContent(), value);
    };
    await check('webview-visible-and-hidden-concurrent-fill-click', () =>
      Promise.all(connections.map((c, i) => work(c, `page-${i}`))),
    );
    const ids = guests.map((g) => g.id);
    await window.webContents.executeJavaScript(
      "document.querySelector('#stage').style.opacity='0'; true",
    );
    await check('webview-panel-hidden-with-dom-retained', () =>
      work(connections[0], 'panel-hidden'),
    );
    window.minimize();
    await check('webview-minimized-background-fill-click', () => work(connections[0], 'minimized'));
    await check('webview-hidden-screenshot', async () => {
      const png = (await guests[0].capturePage(undefined, { stayHidden: true })).toPNG();
      assert.ok(png.length > 1000);
      writeFileSync(join(output, 'webview.png'), png);
    });
    window.restore();
    await check('webview-resize-retains-guests', async () => {
      await window.webContents.executeJavaScript(
        "document.querySelector('#stage').style.left='430px'; true",
      );
      assert.deepEqual(
        guests.map((g) => g.id),
        ids,
      );
      const rect = await window.webContents.executeJavaScript(
        "JSON.stringify(document.querySelector('webview').getBoundingClientRect())",
      );
      assert.equal(JSON.parse(rect).x, 430);
      await work(connections[1], 'after-resize');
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
  window?.destroy();
  server?.closeAllConnections();
  server?.close();
  app.exit(code);
}
