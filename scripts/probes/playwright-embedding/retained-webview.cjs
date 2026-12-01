/* global __dirname, process */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, session, WebContentsView } = require('electron');
const { chromium } = require('playwright-core');
const { createHostHtml, fixtureScript } = require('./retained-webview-fixture.cjs');
const { connectView } = require('./transport.cjs');

const output = process.env.LIMEA_PW_ASSESSMENT_OUTPUT;
const channel = 'limea-retained-webview-probe';
app.setPath('userData', process.env.LIMEA_PW_ASSESSMENT_PROFILE);
const report = { checks: [], methods: new Set(), errors: [], drag: {}, versions: process.versions };
const connections = [];
const tickets = new Map();
const requestsBeforeGuard = [];
let owner;
let server;
let allowedOrigin;
let denied = 0;

async function check(name, run) {
  await run();
  report.checks.push(name);
  console.log('PASS', name);
}

async function until(read, message) {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    const result = await read();
    if (result) return result;
    await delay(20);
  }
  throw new Error(message);
}

function listenForGuests() {
  const host = owner.webContents;
  host.on('will-attach-webview', (event, preferences, params) => {
    const id = params.src?.startsWith('about:blank#') ? params.src.slice(12) : undefined;
    const ticket = tickets.get(id);
    if (!ticket || ticket.used || params.partition !== ticket.partition || params.preload) {
      denied++;
      event.preventDefault();
      return;
    }
    ticket.used = true;
    for (const key of Object.keys(preferences)) delete preferences[key];
    Object.assign(preferences, {
      partition: ticket.partition,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
      disablePopups: true,
    });
  });
  host.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    guest.on('will-attach-webview', (event) => event.preventDefault());
    guest.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && !event.url.startsWith(allowedOrigin + '/')) event.preventDefault();
    });
    guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
      if (mainFrame && !url.startsWith(allowedOrigin + '/')) event.preventDefault();
    });
    guest.once('dom-ready', () => {
      const id = guest.getURL().slice(12);
      const ticket = tickets.get(id);
      if (
        !ticket?.used ||
        ticket.guest ||
        guest.session !== session.fromPartition(ticket.partition)
      ) {
        guest.close({ waitForBeforeUnload: false });
        return;
      }
      ticket.guest = guest;
      const fixtureUrl = allowedOrigin + '/' + ticket.pageId;
      const complete = guest.loadURL(fixtureUrl);
      void complete.then(
        () => {
          ticket.ready = true;
        },
        (error) => {
          ticket.error = error.message;
        },
      );
    });
  });
}

function createGuest(pageId) {
  const id = randomUUID();
  const partition = 'retained-guest-' + pageId;
  const ticket = { pageId, partition, used: false };
  tickets.set(id, ticket);
  const guestSession = session.fromPartition(partition);
  guestSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  guestSession.setPermissionCheckHandler(() => false);
  guestSession.on('will-download', (event) => event.preventDefault());
  owner.webContents.send(channel, { action: 'create', pageId, ticket: id, partition });
  return ticket;
}

const script = (value) => owner.webContents.executeJavaScript(value);
const show = (pageId) => owner.webContents.send(channel, { action: 'show', pageId });

function summary(frames) {
  const activeFrames = frames.filter((frame) => frame.dragging);
  const intervals = activeFrames.map((frame) => frame.intervalMs).filter((value) => value !== null);
  const errors = frames.map((frame) => frame.maxEdgeError).filter((value) => value !== null);
  const sorted = [...intervals].sort((a, b) => a - b);
  return {
    frames: frames.length,
    draggingFrames: activeFrames.length,
    p95FrameMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    framesOver50Ms: intervals.filter((ms) => ms > 50).length,
    maxEdgeErrorPx: errors.length ? Math.max(...errors) : null,
    measuredFrames: errors.length,
    pointerRangePx:
      Math.max(...frames.map((f) => f.splitterRight)) -
      Math.min(...frames.map((f) => f.splitterRight)),
  };
}

async function drag(pageId, direction) {
  owner.webContents.focus();
  await script('window.retainedProbe.startSample(' + JSON.stringify(pageId) + '); true');
  const { x, y, hit } = await script(
    [
      '(() => { const box = document.querySelector("#splitter").getBoundingClientRect();',
      'const x = box.left + box.width / 2, y = box.top + box.height / 2;',
      'return { x, y, hit: document.elementFromPoint(x, y)?.id }; })()',
    ].join(' '),
  );
  assert.equal(hit, 'splitter');
  const debug = owner.webContents.debugger;
  const send = (data) => debug.sendCommand('Input.dispatchMouseEvent', { x, y, ...data });
  await send({ type: 'mouseMoved' });
  await send({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
  try {
    const steps = Array.from({ length: 81 }, (_, index) => index);
    await Promise.all(
      steps.map(async (index) => {
        await delay(index * 12);
        const offset = index <= 40 ? index * 4 : (80 - index) * 4;
        await send({ type: 'mouseMoved', x: x + direction * offset, button: 'left', buttons: 1 });
      }),
    );
  } finally {
    await send({ type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
  }
  await script(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  );
  const frames = await script('window.retainedProbe.stopSample()');
  const result = summary(frames);
  result.inputRangePx =
    Math.max(...frames.map((frame) => frame.pointerX ?? x)) -
    Math.min(...frames.map((frame) => frame.pointerX ?? x));
  console.log('DRAG', pageId, direction, JSON.stringify(result));
  assert.ok(result.frames >= 15, JSON.stringify(result));
  return result;
}

async function nativeReference() {
  const native = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const debug = owner.webContents.debugger;
  let boundsRequests = 0;
  const update = (_event, method, payload) => {
    if (method !== 'Runtime.bindingCalled' || payload.name !== '__retainedNativeBounds') return;
    const bounds = JSON.parse(payload.payload);
    boundsRequests++;
    native.setBounds(bounds);
  };
  debug.on('message', update);
  try {
    await debug.sendCommand('Runtime.addBinding', { name: '__retainedNativeBounds' });
    await script(
      [
        '(() => { const anchor = document.getElementById("browser-slot");',
        'const publish = () => { const { x, y, width, height } = anchor.getBoundingClientRect();',
        '__retainedNativeBounds(JSON.stringify({x: Math.round(x), y: Math.round(y),',
        'width: Math.round(width), height: Math.round(height)})); };',
        'const observer = new ResizeObserver(() => requestAnimationFrame(publish));',
        'observer.observe(anchor); window.retainedNativeObserver = observer; publish(); return true; })()',
      ].join(' '),
    );
    await until(() => boundsRequests > 0, 'native reference was not sized');
    owner.contentView.addChildView(native);
    await native.webContents.loadURL(allowedOrigin + '/native');
    boundsRequests = 0;
    const left = await drag(null, -1);
    const right = await drag(null, 1);
    const comparableInput = [left, right].every((result) => result.pointerRangePx >= 100);
    return { left, right, boundsRequests, comparableInput };
  } finally {
    debug.off('message', update);
    await script('window.retainedNativeObserver?.disconnect(); true');
    owner.contentView.removeChildView(native);
    native.webContents.close({ waitForBeforeUnload: false });
  }
}

app
  .whenReady()
  .then(async () => {
    assert.equal(process.versions.electron, '44.7.0');
    assert.match(process.versions.chrome, /^152\./);
    server = createServer((req, res) => {
      if (req.url === '/a' || req.url === '/b') {
        const ticket = [...tickets.values()].find(
          (candidate) => '/' + candidate.pageId === req.url,
        );
        if (!ticket?.guest) requestsBeforeGuard.push(req.url);
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(
        '<!doctype html><title>Retained guest</title><label>Value<input></label>' +
          '<button>Apply</button><output></output><script>' +
          'document.querySelector("button").onclick = () => { document.querySelector("output").textContent = document.querySelector("input").value; };' +
          '</script><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(85px,1fr))">' +
          '<div style="min-height:24px;border:1px solid #999">Browser layout fixture</div>'.repeat(
            480,
          ) +
          '</div>',
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    allowedOrigin = 'http://127.0.0.1:' + server.address().port;
    const htmlPath = join(output, 'host.html');
    writeFileSync(htmlPath, createHostHtml());
    writeFileSync(join(output, 'fixture.js'), fixtureScript);
    owner = new BrowserWindow({
      show: false,
      width: 1080,
      height: 760,
      webPreferences: {
        preload: join(__dirname, 'retained-webview-preload.cjs'),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webviewTag: true,
        backgroundThrottling: false,
      },
    });
    listenForGuests();
    await owner.loadFile(htmlPath);
    owner.showInactive();
    owner.webContents.debugger.attach('1.3');
    const a = createGuest('a');
    const b = createGuest('b');
    await check('guarded-concurrent-webview-attachment', async () => {
      await until(
        () => a.error || b.error || (a.ready && b.ready),
        'approved guests did not attach',
      );
      assert.equal(a.error ?? b.error, undefined);
      assert.notEqual(a.guest.id, b.guest.id);
      assert.deepEqual(requestsBeforeGuard, []);
      await until(
        () =>
          [a, b].every(
            (ticket) =>
              ticket.guest.getURL() === allowedOrigin + '/' + ticket.pageId &&
              ticket.guest.getTitle() === 'Retained guest',
          ),
        'approved guests did not finish navigating to their fixtures',
      );
    });
    await check('closed-shadow-and-unregistered-attachment', async () => {
      assert.equal(
        await script(
          [
            'document.querySelector("webview") === null &&',
            'document.querySelector("[data-retained-page=a]").shadowRoot === null',
          ].join(' '),
        ),
        true,
      );
      await script(
        [
          'const unapproved = document.createElement("webview");',
          'unapproved.src = "about:blank#unapproved"; document.body.append(unapproved); true',
        ].join(' '),
      );
      await until(() => denied === 1, 'unregistered guest was not rejected');
      await script('unapproved.remove(); true');
    });
    const connection = await connectView(a.guest, chromium, report);
    connections.push(connection);
    await check('parked-guest-remains-operable', async () => {
      const field = connection.page.getByRole('textbox', { name: 'Value' });
      await field.fill('kept while hidden', { timeout: 5000 });
      await connection.page.getByRole('button', { name: 'Apply' }).click({ timeout: 5000 });
      assert.equal(await connection.page.locator('output').textContent(), 'kept while hidden');
      assert.ok((await a.guest.capturePage(undefined, { stayHidden: true })).toPNG().length > 1000);
    });
    await check('anchor-remount-keeps-form-and-instance', async () => {
      const initialId = a.guest.id;
      show('a');
      await until(
        () =>
          script(
            'document.querySelector("[data-retained-page=a]").hasAttribute("data-retained-active")',
          ),
        'first guest did not display',
      );
      await script(
        'window.retainedOldSlot = document.getElementById("browser-slot"); window.retainedOldSlot.remove(); true',
      );
      assert.equal(
        await script('getComputedStyle(document.querySelector("[data-retained-page=a]")).opacity'),
        '0',
      );
      assert.equal(
        await script(
          'document.querySelector("[data-retained-page=a]").getAttribute("aria-hidden")',
        ),
        'true',
      );
      await script(
        'document.getElementById("workspace").append(window.retainedOldSlot.cloneNode(false)); delete window.retainedOldSlot; true',
      );
      show(null);
      await until(
        () => script('document.querySelector("[data-retained-active]") === null'),
        'first guest did not park',
      );
      show('a');
      const expectedWidth = await script('document.getElementById("browser-slot").clientWidth');
      await until(
        async () => Math.abs((await a.guest.executeJavaScript('innerWidth')) - expectedWidth) <= 1,
        'shown guest viewport did not match its active anchor',
      );
      assert.equal(a.guest.id, initialId);
      assert.equal(
        await connection.page.getByRole('textbox', { name: 'Value' }).inputValue(),
        'kept while hidden',
      );
    });
    await check('continuous-anchor-drag', async () => {
      const left = await drag('a', -1);
      const right = await drag('a', 1);
      report.drag.webview = { left, right, boundsRequests: 0 };
      for (const result of [left, right]) {
        assert.ok(result.pointerRangePx >= 100, JSON.stringify(result));
        assert.ok(result.measuredFrames >= 15, JSON.stringify(result));
        assert.ok(result.maxEdgeErrorPx <= 1, JSON.stringify(result));
      }
    });
    await check('record-native-reference-samples', async () => {
      show(null);
      await until(
        () => script('document.querySelector("[data-retained-active]") === null'),
        'webview did not park',
      );
      report.drag.nativeReference = await nativeReference();
    });
    await check('retained-node-removal-destroys-only-its-guest', async () => {
      owner.webContents.send(channel, { action: 'remove', pageId: 'b' });
      await until(() => b.guest.isDestroyed(), 'removed guest was not destroyed');
      assert.equal(a.guest.isDestroyed(), false);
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
  console.log(JSON.stringify(report.drag));
  for (const connection of connections) connection.transport.close();
  writeFileSync(
    join(output, 'result.json'),
    JSON.stringify({ ...report, methods: [...report.methods] }, null, 2),
  );
  owner?.destroy();
  server?.closeAllConnections();
  server?.close();
  app.exit(code);
}
