const {
  app,
  BrowserWindow,
  WebContentsView,
  webContents,
  session,
  nativeImage,
} = require('electron');
const process = require('node:process');
const { Buffer } = require('node:buffer');
const { createServer } = require('node:http');
const assert = require('node:assert/strict');
const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createBrowserHost, createBrowserPlaywrightTransport } = require('./host.cjs');
app.setPath('userData', process.env.LIMEA_BROWSER_PROBE_PROFILE);
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('site-per-process');
const output = process.env.LIMEA_BROWSER_PROBE_OUTPUT;
const checks = [];
const main = async () => {
  await app.whenReady();
  await mkdir(output, { recursive: true });
  const lateRequest = Promise.withResolvers();
  const slowRequest = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.url === '/slow') {
      slowRequest.resolve();
      return;
    }
    if (req.url === '/late-cookie') {
      lateRequest.resolve(res);
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://localhost:' + server.address().port + '/B' });
      res.end();
      return;
    }
    if (req.url === '/workers') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<title>Worker regression</title><button onclick="startWorkers()">Start workers</button><output id="count">0</output><script>
        let completed = 0;
        function startWorkers() {
          for (let i = 0; i < 8; i++) {
            const url = URL.createObjectURL(new Blob(['postMessage("ready")'], { type: 'application/javascript' }));
            const worker = new Worker(url);
            worker.onmessage = () => {
              document.querySelector('output').textContent = String(++completed);
              worker.terminate();
              URL.revokeObjectURL(url);
            };
          }
        }
        startWorkers();
      </script>`);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<html><head><title>${req.url}</title><style>body{background:${req.url === '/A' ? 'rgb(220,40,40)' : 'rgb(40,160,80)'};height:2000px}input,button,select{margin:20px}</style></head><body><label>Search<input id="search"></label><button id="submit" onclick="document.querySelector('output').textContent=document.querySelector('#search').value">Submit</button><output>empty</output><label>Password<input type="password" value="SECRET-DO-NOT-RETURN"></label><select aria-label="Choice" onchange="document.querySelector('output').textContent=this.value"><option value="a">Alpha</option><option value="b">Beta</option></select></body></html>`,
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const received = [];
  const thirdParty = createServer((req, res) => {
    received.push({ path: req.url, method: req.method });
    req.resume();
    res.setHeader('Content-Type', 'text/html');
    res.end('<p>third party fixture</p>');
  });
  await new Promise((resolve) => thirdParty.listen(0, '127.0.0.1', resolve));
  const thirdOrigin = `http://127.0.0.1:${thirdParty.address().port}`;
  const window = new BrowserWindow({
    show: false,
    width: 1400,
    height: 1000,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await window.loadURL('data:text/html,<input value="main-untouched">');
  const state = new Map();
  let popupSequence = 0;
  const popupResults = [];
  let delayPopup;
  const host = createBrowserHost({
    window: () => window,
    changed: (p) => state.set(p.pageId, p),
    popup: async (input) => {
      if (delayPopup) await delayPopup;
      const source = state.get(input.sourcePageId);
      const candidate = {
        ...source,
        pageId: `popup-${++popupSequence}`,
        url: input.url,
        title: '',
        status: 'unknown',
      };
      state.set(candidate.pageId, candidate);
      const reply = await host.request({ action: 'popup', page: candidate, token: input.token });
      popupResults.push(reply.page);
    },
  });
  const until = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail('browser condition timed out');
  };
  const check = async (name, fn) => {
    console.log('RUN', name);
    const start = performance.now();
    try {
      await fn();
    } catch (error) {
      console.error('FAIL', name, error);
      throw error;
    }
    checks.push({ name, ms: Math.round(performance.now() - start) });
    console.log('PASS', name);
  };
  const page = (id, profileId = 'shared') => ({
    sessionId: id,
    pageId: id,
    profileId,
    url: 'about:blank',
    title: '',
    status: 'suspended',
  });
  const call = (id, tool, input = {}, extra = {}) =>
    host.request({
      action: 'execute',
      sessionId: id,
      runId: `run-${id}`,
      tool,
      input: { pageId: id, ...input },
      origins: [origin],
      full: false,
      interactive: true,
      ...extra,
    });
  const flatten = (tree) => tree.flatMap((node) => [node, ...flatten(node.children ?? [])]);
  const read = async (id, input = {}, extra = {}) => {
    const reply = await call(id, 'BrowserRead', input, extra);
    const data = JSON.parse(reply.result.content);
    return {
      observationId: reply.result.observationId,
      nodes: [...flatten(data.tree), ...data.frames],
      content: reply.result.content,
      data,
    };
  };
  const target = async (id, role, name) => {
    const s = await read(id);
    const ref = s.nodes.find((n) => n.role === role && n.name === name)?.ref;
    assert.ok(ref, `${role}/${name}: ${s.content}`);
    return { observationId: s.observationId, ref };
  };
  const contents = (id) =>
    webContents.getAllWebContents().find((w) => w.getURL() === `${origin}/${id}`);
  const work = async (id, text) => {
    const old = await target(id, 'textbox', 'Search');
    await call(id, 'BrowserAct', { action: 'fill', ...old, text });
    await assert.rejects(call(id, 'BrowserAct', { action: 'click', ...old }), /observation-stale/);
    await call(id, 'BrowserAct', { action: 'click', ...(await target(id, 'button', 'Submit')) });
    assert.equal(
      await contents(id).executeJavaScript('document.querySelector("output").textContent'),
      text,
    );
  };
  try {
    await check('manual-takeover-revokes-a-run-waiting-for-webview-input-lock', async () => {
      const lockRequested = Promise.withResolvers();
      const delayedAck = Promise.withResolvers();
      let firstLock = true;
      const candidate = page('pending-input-lock', 'e5ea69ad-21ec-40a6-9514-664da5b7dd0b');
      const gatedHost = createBrowserHost({
        window: () => window,
        changed() {},
        webview: {
          async attach({ session: browserSession }) {
            const view = new WebContentsView({ webPreferences: { session: browserSession } });
            view.setBounds({ x: 0, y: 0, width: 1200, height: 800 });
            view.setVisible(false);
            window.contentView.addChildView(view);
            return view.webContents;
          },
          async setInputBlocked(_pageId, blocked) {
            if (!blocked || !firstLock) return;
            firstLock = false;
            lockRequested.resolve();
            await delayedAck.promise;
          },
          async cancelPending() {},
          show() {},
          async dispose() {},
        },
      });
      const select = (runId) =>
        gatedHost.request({
          action: 'execute',
          sessionId: candidate.sessionId,
          runId,
          tool: 'BrowserControl',
          input: { action: 'select', pageId: candidate.pageId },
          origins: [],
          full: false,
          interactive: false,
        });
      try {
        await gatedHost.request({ action: 'create', page: candidate });
        const attempt = assert.rejects(select('pending-run'), /browser-control-revoked/);
        await Promise.race([
          lockRequested.promise,
          attempt.then(() => assert.fail('control request ended before the input-lock request')),
        ]);
        await gatedHost.request({ action: 'revoke', sessionId: candidate.sessionId, manual: true });
        delayedAck.resolve();
        await attempt;
        await assert.rejects(select('pending-run'), /browser-control-revoked/);
        assert.equal((await select('new-run')).result.outcome, 'completed');
      } finally {
        delayedAck.resolve();
        await gatedHost.dispose();
      }
    });
    await check('worker-startup-does-not-crash-host-or-acquire-worker-targets', async () => {
      const previous = new Set(webContents.getAllWebContents().map((w) => w.id));
      await host.request({ action: 'create', page: page('workers') });
      const workerPage = webContents.getAllWebContents().find((w) => !previous.has(w.id));
      assert.ok(workerPage);
      const attachedTypes = [];
      workerPage.debugger.on('message', (_event, method, params) => {
        if (method === 'Target.attachedToTarget') attachedTypes.push(params.targetInfo.type);
      });
      // The old adapter crashed Electron here: attach to a blob Worker, then
      // synchronously detach inside its native attach notification.
      for (let navigation = 0; navigation < 2; navigation++) {
        await host.request({
          action: 'open',
          sessionId: 'workers',
          pageId: 'workers',
          url: origin + '/workers',
          origins: [origin],
          full: false,
          manual: true,
        });
        await until(async () => contents('workers') && !workerPage.isLoadingMainFrame());
        await until(
          async () =>
            (await workerPage.executeJavaScript(
              'document.querySelector("output")?.textContent',
            )) === '8',
        );
        await call('workers', 'BrowserControl', { action: 'start' });
        await call('workers', 'BrowserAct', {
          action: 'click',
          ...(await target('workers', 'button', 'Start workers')),
        });
        await until(
          async () =>
            (await workerPage.executeJavaScript('document.querySelector("output").textContent')) ===
            '16',
        );
        assert.match((await read('workers')).content, /16/);
        await call('workers', 'BrowserControl', { action: 'release' });
      }
      assert.deepEqual(attachedTypes, [], 'worker targets must be excluded before attachment');
      await host.request({ action: 'close', sessionId: 'workers', pageId: 'workers' });
      assert.equal(window.isDestroyed(), false);
    });
    await check('manual-slow-navigation-stop-close-and-recovery', async () => {
      await host.request({ action: 'create', page: page('manual') });
      const start = performance.now();
      await host.request({
        action: 'open',
        sessionId: 'manual',
        pageId: 'manual',
        url: origin + '/slow',
        origins: [origin],
        full: false,
        manual: true,
      });
      assert.ok(performance.now() - start < 1000, 'manual open must not wait for the server');
      await until(
        async () =>
          (await host.request({ action: 'state', sessionId: 'manual' })).states[0].loading,
      );
      await host.request({ action: 'stop', sessionId: 'manual', pageId: 'manual' });
      await until(
        async () =>
          !(await host.request({ action: 'state', sessionId: 'manual' })).states[0].loading,
      );
      await host.request({
        action: 'open',
        sessionId: 'manual',
        pageId: 'manual',
        url: origin + '/manual',
        origins: [origin],
        full: false,
        manual: true,
      });
      await until(async () => contents('manual') && !contents('manual').isLoadingMainFrame());
      await host.request({
        action: 'open',
        sessionId: 'manual',
        pageId: 'manual',
        url: origin + '/slow',
        origins: [origin],
        full: false,
        manual: true,
      });
      await host.request({ action: 'close', sessionId: 'manual', pageId: 'manual' });
      assert.deepEqual((await host.request({ action: 'state', sessionId: 'manual' })).states, []);
    });
    await check('no-debug-port-and-owner-isolation', async () => {
      assert.equal(app.commandLine.hasSwitch('remote-debugging-port'), false);
      for (const id of ['A', 'B']) {
        await host.request({ action: 'create', page: page(id) });
        await call(id, 'BrowserControl', { action: 'start' });
        await call(id, 'BrowserNavigate', { action: 'goto', url: `${origin}/${id}` });
      }
      await assert.rejects(call('A', 'BrowserRead', { pageId: 'B' }), /page-unavailable/);
    });
    await check('parallel-hidden-fill-click-and-stale-reference', () =>
      Promise.all([work('A', 'alpha'), work('B', 'beta')]),
    );
    await check('production-transport-scope-and-abrupt-close-settle-pending', async () => {
      const isolated = new WebContentsView({
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      await isolated.webContents.loadURL('about:blank');
      const connection = createBrowserPlaywrightTransport(isolated.webContents);
      const pending = new Map();
      let sequence = 0;
      let rootSession;
      connection.transport.onmessage = (message) => {
        if (message.method === 'Target.attachedToTarget') rootSession = message.params.sessionId;
        const waiter = pending.get(message.id);
        if (waiter) {
          pending.delete(message.id);
          if (message.error) waiter.reject(Error(message.error.message));
          else waiter.resolve(message.result);
        }
      };
      const request = (method, params = {}, sessionId) => {
        const id = ++sequence,
          waiting = Promise.withResolvers();
        pending.set(id, waiting);
        connection.transport.send({ id, method, params, ...(sessionId ? { sessionId } : {}) });
        return waiting.promise;
      };
      try {
        const targets = await request('Target.getTargets');
        assert.equal(targets.targetInfos.length, 1);
        assert.equal(
          targets.targetInfos[0].targetId,
          isolated.webContents.getOrCreateDevToolsTargetId(),
        );
        await assert.rejects(
          request('Target.attachToTarget', {
            targetId: contents('B').getOrCreateDevToolsTargetId(),
          }),
          /not-supported/,
        );
        await assert.rejects(
          request('Target.getTargetInfo', {
            targetId: window.webContents.getOrCreateDevToolsTargetId(),
          }),
          /out-of-scope/,
        );
        await assert.rejects(
          request('Input.insertText', { text: 'forbidden' }, 'foreign-session'),
          /out-of-scope/,
        );
        for (const method of [
          'Browser.close',
          'Storage.clearDataForOrigin',
          'Target.attachToBrowserTarget',
        ])
          await assert.rejects(request(method), /not-supported/);
        await request('Target.setAutoAttach', { autoAttach: true });
        assert.ok(rootSession);
        const hung = request(
          'Runtime.evaluate',
          { expression: 'new Promise(() => {})', awaitPromise: true },
          rootSession,
        );
        const rejected = assert.rejects(hung, /control-revoked/);
        connection.transport.close();
        await rejected;
        assert.equal(pending.size, 0);
        assert.equal(isolated.webContents.isDestroyed(), false);
      } finally {
        connection.transport.close();
        isolated.webContents.close({ waitForBeforeUnload: false });
      }
    });
    await check('popup-authority-new-tab-display-and-revocation', async () => {
      const a = contents('A');
      await a.executeJavaScript(`window.open('${origin}/child', '_blank'); true`);
      await until(() => popupResults.length === 1);
      const child = popupResults[0];
      assert.equal(child.sessionId, 'A');
      assert.equal(child.profileId, 'shared');
      assert.equal(
        (await host.request({ action: 'state', sessionId: 'A' })).display.pageId,
        child.pageId,
      );
      assert.equal(
        JSON.parse((await call('A', 'BrowserControl', { action: 'status' })).result.content).pageId,
        'A',
        'opening a tab must not silently transfer control',
      );
      await a.executeJavaScript(`window.open('${thirdOrigin}/blocked', '_blank'); true`);
      assert.equal(
        (await host.request({ action: 'state', sessionId: 'A' })).states.find(
          (p) => p.pageId === 'A',
        ).error,
        'popup-blocked',
      );
      assert.equal(popupResults.length, 1);
      await host.request({ action: 'close', sessionId: 'A', pageId: child.pageId });
      const gate = Promise.withResolvers();
      delayPopup = gate.promise;
      await a.executeJavaScript(`window.open('${origin}/late-popup', '_blank'); true`);
      await call('A', 'BrowserControl', { action: 'release' });
      gate.resolve();
      delayPopup = undefined;
      await until(
        async () =>
          (await host.request({ action: 'state', sessionId: 'A' })).states[0].error ===
          'popup-failed',
      );
      assert.equal(popupResults.length, 1, 'revoked popup ticket cannot create a page');
      await call('A', 'BrowserControl', { action: 'select' });
      assert.equal((await host.request({ action: 'state', sessionId: 'A' })).display.pageId, 'A');
    });
    await check('native-screenshot-and-css-when-never-mounted', async () => {
      for (const id of ['A', 'B']) {
        const reply = await call(id, 'BrowserScreenshot');
        assert.ok(reply.png.byteLength > 1000);
        assert.deepEqual(nativeImage.createFromBuffer(reply.png).getSize(), {
          width: 1200,
          height: 800,
        });
        await writeFile(join(output, `${id}.png`), reply.png);
        const css = await call(id, 'BrowserInspect', await target(id, 'textbox', 'Search'));
        assert.match(css.result.content, /computedStyle/);
        assert.match(css.result.content, /box/);
      }
    });
    await check(
      'inspection-summary-property-query-rule-pagination-and-stale-observations',
      async () => {
        const a = contents('A');
        await a.executeJavaScript(`
        document.querySelector('#submit').classList.add('inspection-target');
        const style = document.createElement('style');
        style.textContent = Array.from({ length: 60 }, (_, i) => '.inspection-target { --inspection-' + i + ': value-' + i + '; color: rgb(1, 2, 3) }').join('\\n') + '.inspection-target { --inspection-end: final-value }';
        document.head.append(style);
        true;
      `);
        const original = a.debugger.sendCommand.bind(a.debugger);
        const methods = [];
        a.debugger.sendCommand = (method, ...args) => {
          methods.push(method);
          return original(method, ...args);
        };
        try {
          const observed = await target('A', 'button', 'Submit');
          const summaryReply = await call('A', 'BrowserInspect', observed);
          const summary = JSON.parse(summaryReply.result.content);
          assert.equal(summary.section, 'summary');
          assert.ok(summary.computedStyle.some((p) => p.name === 'display'));
          assert.equal(summary.element.tag, 'button');
          assert.ok(summary.box.width > 0);
          assert.ok(summary.omittedComputedProperties > 60);
          assert.equal(methods.includes('CSS.getMatchedStylesForNode'), false);
          assert.ok(Buffer.byteLength(summaryReply.result.content) < 4000);
          await assert.rejects(
            call('A', 'BrowserAct', { action: 'click', ...observed }),
            /observation-stale/,
          );

          const computed = JSON.parse(
            (
              await call('A', 'BrowserInspect', {
                ...(await target('A', 'button', 'Submit')),
                section: 'computed',
                properties: ['--inspection-end', '--missing'],
              })
            ).result.content,
          );
          assert.deepEqual(computed.computedStyle, [
            { name: '--inspection-end', value: 'final-value' },
          ]);
          assert.deepEqual(computed.missingProperties, ['--missing']);
          const ruleQuery = { section: 'rules', properties: ['color'], limit: 2 };
          const first = JSON.parse(
            (
              await call('A', 'BrowserInspect', {
                ...(await target('A', 'button', 'Submit')),
                ...ruleQuery,
              })
            ).result.content,
          );
          assert.ok(first.page.total >= 60);
          assert.equal(first.rules.length, 2);
          assert.ok(first.rules.every((r) => r.declarations.every((d) => d.name === 'color')));
          const second = JSON.parse(
            (
              await call('A', 'BrowserInspect', {
                ...(await target('A', 'button', 'Submit')),
                ...ruleQuery,
                offset: first.page.nextOffset,
              })
            ).result.content,
          );
          assert.equal(second.page.offset, first.page.nextOffset);
          assert.equal(second.page.total, first.page.total);
          assert.ok(methods.includes('CSS.getMatchedStylesForNode'));
          const last = JSON.parse(
            (
              await call('A', 'BrowserInspect', {
                ...(await target('A', 'button', 'Submit')),
                ...ruleQuery,
                offset: first.page.total - 2,
              })
            ).result.content,
          );
          assert.ok(
            last.rules.some((r) => r.selector === '.inspection-target' && r.source?.line > 0),
          );
          await writeFile(
            join(output, 'inspection.json'),
            JSON.stringify({ summary, computed, first, second, last }, null, 2),
          );
        } finally {
          a.debugger.sendCommand = original;
        }
      },
    );
    await check('shared-cookies-isolated-profile-and-sensitive-fields', async () => {
      const shared = session.fromPartition('persist:limea-browser-shared');
      await shared.cookies.set({ url: origin, name: 'login', value: 'shared-login' });
      assert.match(await contents('A').executeJavaScript('document.cookie'), /shared-login/);
      assert.match(await contents('B').executeJavaScript('document.cookie'), /shared-login/);
      await host.request({
        action: 'create',
        page: page('C', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
      });
      await call('C', 'BrowserControl', { action: 'start' });
      await call('C', 'BrowserNavigate', { action: 'goto', url: `${origin}/C` });
      assert.equal(await contents('C').executeJavaScript('document.cookie'), '');
      const s = await read('A');
      assert.ok(!s.content.includes('SECRET-DO-NOT-RETURN'));
      await assert.rejects(
        call('A', 'BrowserAct', {
          action: 'fill',
          ...(await target('A', 'textbox', 'Password')),
          text: 'secret',
        }),
        /sensitive-input/,
      );
    });
    await check(
      'sensitive-settings-independent-of-full-access-and-category-isolation',
      async () => {
        const a = contents('A');
        const markup = `<section id="sensitive-fixture"><label>Test password<input id="test-password" type="password"></label><label>Test code<input id="test-code" autocomplete="one-time-code"></label><label>Test card<input id="test-card" autocomplete="cc-number"></label><label>Test security code<input id="test-cvc" name="cvc"></label><button onclick="this.dataset.clicked=1">获取验证码</button><button onclick="this.dataset.clicked=1">确认支付</button><label>Test focus<input id="test-focus"></label></section>`;
        await a.executeJavaScript(
          `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(markup)});document.querySelector('#test-focus').onfocus=()=>document.querySelector('[type=password]').focus();true`,
        );
        const off = { passwords: false, verificationCodes: false, payments: false };
        const fields = [
          ['Test password', 'test-password', 'passwords', 'fixture-password'],
          ['Test code', 'test-code', 'verificationCodes', '123456'],
          ['Test card', 'test-card', 'payments', 'fixture-card-number'],
          ['Test security code', 'test-cvc', 'payments', '123'],
        ];
        for (const [label, id, category, text] of fields) {
          await assert.rejects(
            call(
              'A',
              'BrowserAct',
              { action: 'fill', ...(await target('A', 'textbox', label)), text },
              { full: true },
            ),
            /sensitive-input/,
            'full access must not bypass browser settings',
          );
          const sensitiveActions = { ...off, [category]: true };
          await call(
            'A',
            'BrowserAct',
            { action: 'fill', ...(await target('A', 'textbox', label)), text },
            { full: false, sensitiveActions },
          );
          assert.equal(await a.executeJavaScript(`document.getElementById('${id}').value`), text);
          await assert.rejects(
            call(
              'A',
              'BrowserAct',
              { action: 'clear', ...(await target('A', 'textbox', label)) },
              { full: true, sensitiveActions: off },
            ),
            /sensitive-input/,
            'disabling must apply to the next operation',
          );
        }
        // Opening login-related categories must not open the payment category.
        await assert.rejects(
          call(
            'A',
            'BrowserAct',
            { action: 'fill', ...(await target('A', 'textbox', 'Test card')), text: 'blocked' },
            { full: true, sensitiveActions: { ...off, passwords: true, verificationCodes: true } },
          ),
          /sensitive-input/,
        );
        for (const [label, category] of [
          ['获取验证码', 'verificationCodes'],
          ['确认支付', 'payments'],
        ]) {
          await assert.rejects(
            call(
              'A',
              'BrowserAct',
              { action: 'click', ...(await target('A', 'button', label)) },
              { full: true },
            ),
            /sensitive-input/,
          );
          await call(
            'A',
            'BrowserAct',
            { action: 'click', ...(await target('A', 'button', label)) },
            { sensitiveActions: { ...off, [category]: true } },
          );
        }
        assert.equal(
          await a.executeJavaScript(
            'document.querySelectorAll("#sensitive-fixture button[data-clicked]").length',
          ),
          2,
        );
        const all = { passwords: true, verificationCodes: true, payments: true };
        await call(
          'A',
          'BrowserAct',
          { action: 'append', ...(await target('A', 'textbox', 'Test password')), text: '-extra' },
          { sensitiveActions: all },
        );
        await call(
          'A',
          'BrowserAct',
          { action: 'press', ...(await target('A', 'textbox', 'Test password')), key: 'Backspace' },
          { sensitiveActions: all },
        );
        assert.equal(
          await a.executeJavaScript('document.querySelector("#test-password").value'),
          'fixture-password-extr',
        );
        await call(
          'A',
          'BrowserAct',
          { action: 'clear', ...(await target('A', 'textbox', 'Test password')) },
          { sensitiveActions: all },
        );
        assert.equal(
          await a.executeJavaScript('document.querySelector("#test-password").value'),
          '',
        );
        await assert.rejects(
          call(
            'A',
            'BrowserAct',
            {
              action: 'fill',
              ...(await target('A', 'textbox', 'Test focus')),
              text: 'must-not-enter',
            },
            { full: true, sensitiveActions: all },
          ),
          /input-target-changed/,
        );
        assert.equal(
          await a.executeJavaScript('document.querySelector("[type=password]").value'),
          'SECRET-DO-NOT-RETURN',
        );
        await assert.rejects(
          call('A', 'BrowserRead', { pageId: 'B' }, { full: true, sensitiveActions: all }),
          /page-unavailable/,
        );
        await a.executeJavaScript('document.querySelector("#sensitive-fixture").remove();true');
      },
    );
    await check('focus-transfer-and-sensitive-type-changes-block-input', async () => {
      await contents('A').executeJavaScript(
        `document.body.insertAdjacentHTML('beforeend', '<label>Jump<input id="jump"></label><label>Morph<input id="morph"></label>');document.querySelector('#jump').onfocus=()=>document.querySelector('[type=password]').focus();document.querySelector('#morph').onfocus=function(){this.type='password'};true`,
      );
      for (const action of ['fill', 'append', 'clear', 'press']) {
        await assert.rejects(
          call('A', 'BrowserAct', {
            action,
            ...(await target('A', 'textbox', 'Jump')),
            text: 'must-not-enter',
            key: 'Backspace',
          }),
          /input-target-changed/,
        );
        assert.equal(
          await contents('A').executeJavaScript('document.querySelector("[type=password]").value'),
          'SECRET-DO-NOT-RETURN',
        );
      }
      await assert.rejects(
        call('A', 'BrowserAct', {
          action: 'fill',
          ...(await target('A', 'textbox', 'Morph')),
          text: 'must-not-enter',
        }),
        /sensitive-input/,
      );
      assert.equal(
        await contents('A').executeJavaScript('document.querySelector("#morph").value'),
        '',
      );
      const debuggerApi = contents('A').debugger;
      const original = debuggerApi.sendCommand.bind(debuggerApi);
      // 在最后一次宿主校验之后、原生输入之前转移焦点，覆盖两次协议请求间的竞争。
      for (const action of ['fill', 'clear', 'press']) {
        debuggerApi.sendCommand = async (method, params, sessionId) => {
          if (
            method === 'Input.insertText' ||
            (method === 'Input.dispatchKeyEvent' && ['keyDown', 'rawKeyDown'].includes(params.type))
          )
            await contents('A').executeJavaScript(
              'document.querySelector("[type=password]").focus();true',
            );
          return original(method, params, sessionId);
        };
        try {
          await assert.rejects(
            call('A', 'BrowserAct', {
              action,
              ...(await target('A', 'textbox', 'Search')),
              text: 'must-not-enter',
              key: 'Backspace',
            }),
            /result-unknown/,
          );
        } finally {
          debuggerApi.sendCommand = original;
        }
        assert.equal(
          await contents('A').executeJavaScript('document.querySelector("[type=password]").value'),
          'SECRET-DO-NOT-RETURN',
        );
      }
      // 失败后保护监听必须卸载，不能阻断用户后续手动输入。
      await contents('A').executeJavaScript('document.querySelector("#search").focus();true');
      await original('Input.insertText', { text: 'manual' });
      assert.match(
        await contents('A').executeJavaScript('document.querySelector("#search").value'),
        /manual/,
      );
      await contents('A').executeJavaScript('document.querySelector("#search").value="alpha";true');
    });
    await check('email-fill-append-clear-and-empty-append', async () => {
      await contents('A').executeJavaScript(
        `document.body.insertAdjacentHTML('beforeend', '<label>Email<input type="email" id="email" value="initial@example.test"></label>');window.emailInputs=0;document.querySelector('#email').addEventListener('input',()=>window.emailInputs++);true`,
      );
      const email = () => contents('A').executeJavaScript('document.querySelector("#email").value');
      await call('A', 'BrowserAct', {
        action: 'append',
        ...(await target('A', 'textbox', 'Email')),
        text: '.suffix',
      });
      assert.equal(await email(), 'initial@example.test.suffix');
      await call('A', 'BrowserAct', {
        action: 'append',
        ...(await target('A', 'textbox', 'Email')),
        text: '',
      });
      assert.equal(await email(), 'initial@example.test.suffix');
      await call('A', 'BrowserAct', {
        action: 'fill',
        ...(await target('A', 'textbox', 'Email')),
        text: 'next@example.test',
      });
      assert.equal(await email(), 'next@example.test');
      await call('A', 'BrowserAct', {
        action: 'clear',
        ...(await target('A', 'textbox', 'Email')),
      });
      assert.equal(await email(), '');
      assert.equal(await contents('A').executeJavaScript('window.emailInputs'), 3);
    });
    await check('append-clear-select-press-hover-scroll-wait', async () => {
      await call('A', 'BrowserAct', {
        action: 'append',
        ...(await target('A', 'textbox', 'Search')),
        text: '-more',
      });
      assert.equal(
        await contents('A').executeJavaScript('document.querySelector("#search").value'),
        'alpha-more',
      );
      await call('A', 'BrowserAct', {
        action: 'clear',
        ...(await target('A', 'textbox', 'Search')),
      });
      assert.equal(
        await contents('A').executeJavaScript('document.querySelector("#search").value'),
        '',
      );
      await call('A', 'BrowserAct', {
        action: 'select',
        ...(await target('A', 'combobox', 'Choice')),
        text: 'b',
      });
      assert.equal(
        await contents('A').executeJavaScript('document.querySelector("output").textContent'),
        'b',
      );
      await call('A', 'BrowserAct', {
        action: 'press',
        ...(await target('A', 'textbox', 'Search')),
        key: 'Tab',
      });
      await call('A', 'BrowserAct', {
        action: 'hover',
        ...(await target('A', 'button', 'Submit')),
      });
      await call('A', 'BrowserAct', {
        action: 'scroll',
        ...(await target('A', 'document', '/A')),
        deltaY: 500,
      });
      await call('A', 'BrowserWait', { condition: 'loaded', timeoutMs: 1000 });
      assert.equal(
        (
          await call('A', 'BrowserWait', {
            condition: 'text',
            value: 'never-exists',
            timeoutMs: 100,
          })
        ).result.outcome,
        'timeout',
      );
    });
    await check('switch-sidebar-minimize-and-main-focus', async () => {
      const original = contents('A').id;
      host.mount({
        mountId: 'test',
        sequence: 1,
        sessionId: 'A',
        pageId: 'A',
        bounds: { x: 0, y: 0, width: 600, height: 600 },
      });
      host.mount({
        mountId: 'test',
        sequence: 2,
        sessionId: 'B',
        pageId: 'B',
        bounds: { x: 0, y: 0, width: 600, height: 600 },
      });
      window.showInactive();
      window.minimize();
      await Promise.all([work('A', 'background-A'), work('B', 'background-B')]);
      host.mount({ mountId: 'test', sequence: 3, sessionId: 'B', pageId: null });
      await work('A', 'detached-A');
      assert.equal(contents('A').id, original);
      assert.equal(window.isFocused(), false);
      assert.equal(
        await window.webContents.executeJavaScript('document.querySelector("input").value'),
        'main-untouched',
      );
      window.hide();
    });
    await check('navigation-domain-and-mutation-gates', async () => {
      await assert.rejects(
        call('B', 'BrowserNavigate', { action: 'goto', url: 'file:///C:/Windows/win.ini' }),
        /invalid-url/,
      );
      await assert.rejects(
        call(
          'B',
          'BrowserAct',
          { action: 'click', ...(await target('B', 'button', 'Submit')) },
          { interactive: false },
        ),
        /interaction-approval/,
      );
      await assert.rejects(
        call('B', 'BrowserNavigate', { action: 'goto', url: origin + '/redirect' }),
      );
      assert.notEqual(new URL(contents('B')?.getURL() ?? origin).hostname, 'localhost');
    });
    await check(
      'layered-read-keeps-tree-pages-text-expands-regions-and-invalidates-observations',
      async () => {
        const a = contents('A');
        const body = 'DETAIL-ONLY 多语言正文 🪷 \\" '.repeat(1200);
        await a.executeJavaScript(`(() => {
        const main = document.createElement('main');main.id='reading-fixture';
        main.innerHTML='<section aria-label="Read article"><h2>Article title</h2><p></p><ul><li><button id="region-action">Region action</button></li></ul><label>Private field<textarea>PRIVATE-VALUE</textarea></label></section><aside>UNRELATED-SIDEBAR</aside>';
        main.querySelector('p').textContent=${JSON.stringify(body)};
        for(let i=0;i<90;i++){const button=document.createElement('button');button.textContent='Paged '+i;main.append(button)}
        document.body.prepend(main);document.querySelector('#region-action').onclick=()=>document.body.dataset.regionClicked='yes';return true;
      })()`);
        try {
          const first = await read('A');
          assert.equal(first.data.mode, 'overview');
          assert.ok(!first.content.includes('DETAIL-ONLY'));
          assert.ok(!first.content.includes('PRIVATE-VALUE'));
          assert.ok(first.data.omittedNodes > 0);
          assert.ok(first.data.page.nextOffset > 0);
          const region = first.nodes.find(
            (node) => node.role === 'region' && node.name === 'Read article',
          );
          assert.ok(region?.ref, first.content);
          const item = first.nodes.find((node) => node.role === 'listitem');
          assert.ok(item?.children.some((child) => child.name === 'Region action'));
          const observationId = first.observationId;
          let next = first.data.page.nextOffset,
            last;
          while (next !== null) {
            last = await read('A', { observationId, offset: next });
            assert.equal(last.observationId, observationId);
            next = last.data.page.nextOffset;
          }
          assert.ok(last.nodes.some((node) => node.name === 'Paged 89'));
          // Mutations do not change a saved observation's offsets or body content.
          await a.executeJavaScript(
            `document.querySelector('#reading-fixture p').textContent='LIVE-REPLACEMENT';true`,
          );
          let offset = 0;
          const paragraphs = [];
          do {
            const part = await read('A', {
              observationId,
              mode: 'region',
              ref: region.ref,
              offset,
              limit: 4,
            });
            assert.equal(part.data.tree[0].ref, region.ref);
            assert.ok(!part.content.includes('UNRELATED-SIDEBAR'));
            assert.ok(!part.content.includes('PRIVATE-VALUE'));
            assert.ok(Buffer.byteLength(JSON.stringify({ content: part.content })) < 24000);
            paragraphs.push(
              ...part.nodes.filter((node) => node.role === 'paragraph' && !node.context),
            );
            offset = part.data.page.nextOffset;
          } while (offset !== null);
          const restored = paragraphs.map((node) => node.text ?? '').join('');
          // Public ARIA snapshots normalize surrounding whitespace.
          assert.equal(restored.length, body.trim().length);
          assert.ok(restored === body.trim(), 'all semantic text chunks must reconstruct in order');
          const regionRead = await read('A', {
            observationId,
            mode: 'region',
            ref: region.ref,
            limit: 100,
          });
          const action = regionRead.nodes.find((node) => node.name === 'Region action');
          // The long paragraph can consume the first page; the initial overview already published the same ref.
          const actionRef =
            action?.ref ?? first.nodes.find((node) => node.name === 'Region action').ref;
          await call('A', 'BrowserAct', { action: 'click', observationId, ref: actionRef });
          assert.equal(await a.executeJavaScript('document.body.dataset.regionClicked'), 'yes');
          await assert.rejects(read('A', { observationId, mode: 'text' }), /observation-stale/);
          const wait = await call('A', 'BrowserWait', {
            condition: 'text',
            value: 'LIVE-REPLACEMENT',
            timeoutMs: 1000,
          });
          assert.notEqual(wait.result.outcome, 'timeout');
          const fresh = await read('A', { mode: 'text' });
          assert.ok(fresh.content.includes('LIVE-REPLACEMENT'));
          assert.ok(!fresh.content.includes('PRIVATE-VALUE'));
          await writeFile(
            join(output, 'reading.json'),
            JSON.stringify({ overview: first.data, text: fresh.data }, null, 2),
          );
        } finally {
          await a.executeJavaScript(`document.querySelector('#reading-fixture')?.remove();true`);
        }
      },
    );
    await check(
      'retained-observations-are-read-only-bounded-and-do-not-demote-current-refs',
      async () => {
        const a = contents('A');
        await a.executeJavaScript(
          `document.querySelector('#search').value='cache-action';document.querySelector('output').textContent='before';true`,
        );
        const old = await read('A');
        const oldRef = old.nodes.find(
          (node) => node.role === 'button' && node.name === 'Submit',
        ).ref;
        assert.equal(old.data.observation.canAct, true);
        const current = await read('A', { mode: 'text' });
        const currentRef = current.nodes.find(
          (node) => node.role === 'button' && node.name === 'Submit',
        ).ref;
        const retained = await read('A', {
          mode: 'region',
          observationId: old.observationId,
          ref: oldRef,
          roles: ['button'],
          nameContains: 'subMIT',
        });
        assert.equal(retained.data.observation.current, false);
        assert.equal(retained.data.observation.canAct, false);
        assert.equal(retained.data.matchedNodes, 1);
        for (const tool of ['BrowserInspect', 'BrowserAct'])
          await assert.rejects(
            call('A', tool, {
              observationId: old.observationId,
              ref: oldRef,
              ...(tool === 'BrowserAct' ? { action: 'click' } : {}),
            }),
            /observation-read-only/,
          );
        assert.equal(
          await a.executeJavaScript('document.querySelector("output").textContent'),
          'before',
        );
        await call('A', 'BrowserAct', {
          observationId: current.observationId,
          ref: currentRef,
          action: 'click',
        });
        assert.equal(
          await a.executeJavaScript('document.querySelector("output").textContent'),
          'cache-action',
        );
        await assert.rejects(read('A', { observationId: old.observationId }), /observation-stale/);
        const captures = [];
        for (let index = 0; index < 4; index++) captures.push(await read('A'));
        await assert.rejects(
          read('A', { observationId: captures[0].observationId }),
          /observation-stale/,
        );
        assert.equal(
          (await read('A', { observationId: captures[1].observationId })).data.observation.canAct,
          false,
        );
        assert.equal(
          (await read('A', { observationId: captures[3].observationId })).data.observation.canAct,
          true,
        );
        await read('A');
        await assert.rejects(
          read('A', { observationId: captures[1].observationId }),
          /observation-stale/,
        );
      },
    );
    await check(
      'control-state-starts-unowned-on-each-run-and-distinguishes-revocation',
      async () => {
        const sessionId = 'lifecycle',
          runId = 'lifecycle-first',
          pageId = 'lifecycle';
        const status = (id = runId) =>
          host.request({ action: 'control-state', sessionId, runId: id });
        const tool = (id, name, input) =>
          host.request({
            action: 'execute',
            sessionId,
            runId: id,
            tool: name,
            input: { pageId, ...input },
            origins: [origin],
            full: false,
            interactive: true,
          });
        assert.equal((await status()).control.state, 'not-acquired');
        await host.request({ action: 'create', page: page(pageId) });
        try {
          await assert.rejects(
            tool(runId, 'BrowserRead', {}),
            /has not executed.*BrowserControl select/,
          );
          await tool(runId, 'BrowserControl', { action: 'select' });
          assert.deepEqual((await status()).control, { state: 'owned', pageId });
          assert.equal((await status('lifecycle-next')).control.state, 'busy');
          await host.request({
            action: 'revoke',
            sessionId,
            runId,
            permanent: true,
            finished: true,
          });
          assert.equal((await status()).control.state, 'revoked');
          assert.equal((await status('lifecycle-next')).control.state, 'not-acquired');
          await tool('lifecycle-next', 'BrowserControl', { action: 'select' });
          assert.ok((await tool('lifecycle-next', 'BrowserRead', {})).result.observationId);
          await host.request({ action: 'revoke', sessionId, manual: true });
          assert.equal((await status('lifecycle-next')).control.state, 'revoked');
          await assert.rejects(
            tool('lifecycle-next', 'BrowserControl', { action: 'select' }),
            /control-revoked/,
          );
        } finally {
          await host.request({ action: 'close', sessionId, pageId });
        }
      },
    );
    await check('ordinary-browser-networking-is-not-an-origin-firewall', async () => {
      await contents('A').executeJavaScript(`(async () => {
        const other = ${JSON.stringify(thirdOrigin)};
        await fetch(other + '/fetch', { method: 'POST', body: 'fixture', mode: 'no-cors' });
        navigator.sendBeacon(other + '/beacon', 'fixture');
        await new Promise(resolve => { const f = document.createElement('iframe'); f.onload = resolve; f.src = other + '/frame'; document.body.append(f); });
        return true;
      })()`);
      for (let i = 0; i < 50 && received.length < 3; i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      for (const path of ['/fetch', '/beacon', '/frame'])
        assert.ok(received.some((r) => r.path === path));
      assert.equal(received.find((r) => r.path === '/fetch').method, 'POST');
      assert.equal(received.find((r) => r.path === '/beacon').method, 'POST');
      await assert.rejects(
        call('A', 'BrowserNavigate', { action: 'goto', url: thirdOrigin + '/top' }),
        /origin-approval/,
      );
      assert.ok(!received.some((r) => r.path === '/top'));
    });
    await check('same-origin-and-cross-origin-frame-read-fill-css-and-authorization', async () => {
      const cross = `http://localhost:${server.address().port}`;
      const a = contents('A');
      await a.executeJavaScript(`(async () => {
        for (const url of ${JSON.stringify([origin + '/frame-same', cross + '/frame-cross'])}) {
          await new Promise((resolve,reject) => {const f=document.createElement('iframe');f.style='width:600px;height:300px';const timer=setTimeout(()=>reject(Error('fixture-frame-load-timeout:'+url)),10000);f.onload=()=>{clearTimeout(timer);resolve()};f.src=url;document.body.append(f)});
        } return true;
      })()`);
      const snapshot = await read('A');
      const crossMeta = snapshot.data.frames.find(
        (n) => n.url === cross + '/frame-cross' && n.frameId && !n.ref,
      );
      assert.ok(crossMeta);
      assert.equal(crossMeta.authorized, false);
      assert.ok(!snapshot.nodes.some((n) => n.ref && n.frameId === crossMeta.frameId));
      const text = await read('A', { mode: 'text', observationId: snapshot.observationId });
      assert.ok(!text.content.includes('third party fixture'));
      await assert.rejects(
        call('A', 'BrowserRead', { frameId: crossMeta.frameId }),
        /origin-approval/,
      );
      for (const url of [origin + '/frame-same', cross + '/frame-cross']) {
        const frameId = (await read('A')).data.frames.find((n) => n.url === url).frameId;
        const extra = { origins: [origin, cross] };
        const frameTarget = async (role, name) => {
          const reply = await read('A', { frameId }, extra);
          const node = reply.nodes.find((n) => n.role === role && n.name === name);
          assert.ok(node, reply.content);
          return { observationId: reply.observationId, ref: node.ref };
        };
        const ref = await frameTarget('textbox', 'Search');
        assert.deepEqual(
          (
            await host.request({
              action: 'origins',
              sessionId: 'A',
              input: { pageId: 'A', action: 'fill', ...ref, text: 'frame-value' },
            })
          ).origins,
          [new URL(url).origin],
        );
        await call('A', 'BrowserAct', { action: 'fill', ...ref, text: 'frame-value' }, extra);
        await call(
          'A',
          'BrowserAct',
          { action: 'click', ...(await frameTarget('button', 'Submit')) },
          extra,
        );
        const frame = a.mainFrame.frames.find((f) => f.url === url);
        assert.ok(frame);
        assert.equal(
          await frame.executeJavaScript('document.querySelector("output").textContent'),
          'frame-value',
        );
        const styles = await call(
          'A',
          'BrowserInspect',
          await frameTarget('button', 'Submit'),
          extra,
        );
        assert.match(styles.result.content, /computedStyle/);
      }
      const granted = await read('A', { frameId: crossMeta.frameId }, { origins: [origin, cross] });
      const document = granted.nodes.find((node) => node.role === 'document' && node.ref);
      const scoped = await read(
        'A',
        { observationId: granted.observationId, mode: 'region', ref: document.ref },
        { origins: [origin, cross] },
      );
      assert.ok(
        scoped.nodes
          .filter((node) => node.role)
          .every((node) => node.frameId === crossMeta.frameId),
      );
      await assert.rejects(
        read('A', { observationId: granted.observationId, mode: 'text' }),
        /observation-stale/,
      );
      await a.executeJavaScript('document.querySelectorAll("iframe").forEach(f=>f.remove());true');
    });
    await check('generic-drag-and-low-level-mouse-gesture', async () => {
      const a = contents('A');
      await a.executeJavaScript(
        `document.body.insertAdjacentHTML('afterbegin', '<section id="drag-fixture"><div role="button" aria-label="Card" draggable="true" id="card" style="width:100px;height:70px;background:white">Card</div><div role="button" aria-label="Drop" id="drop" style="width:120px;height:80px;background:yellow">Drop</div><input type="range" aria-label="Size" id="size" min="0" max="100" value="0" style="width:240px"></section>');document.querySelector('#card').ondragstart=e=>e.dataTransfer.setData('text/plain','card');document.querySelector('#drop').ondragover=e=>e.preventDefault();document.querySelector('#drop').ondrop=e=>{e.preventDefault();window.dropResult=e.dataTransfer.getData('text/plain')};true`,
      );
      let s;
      try {
        s = await read('A');
      } catch (error) {
        // The preceding iframe removal may finish during snapshot capture.
        // Rejecting that mixed observation is required; only a fresh read is safe.
        assert.equal(error.code, 'browser-observation-stale');
        s = await read('A');
      }
      await call('A', 'BrowserAct', {
        action: 'drag',
        observationId: s.observationId,
        ref: s.nodes.find((n) => n.name === 'Card').ref,
        toRef: s.nodes.find((n) => n.name === 'Drop').ref,
      });
      assert.equal(await a.executeJavaScript('window.dropResult'), 'card');
      await call('A', 'BrowserAct', {
        action: 'mouse_down',
        ...(await target('A', 'slider', 'Size')),
        position: { x: 8, y: 8 },
      });
      await call('A', 'BrowserAct', {
        action: 'mouse_move',
        ...(await target('A', 'slider', 'Size')),
        position: { x: 180, y: 8 },
      });
      await call('A', 'BrowserAct', { action: 'mouse_up' });
      assert.ok(Number(await a.executeJavaScript('document.querySelector("#size").value')) > 50);
      await a.executeJavaScript(
        'window.released=0;document.addEventListener("mouseup",()=>window.released++);true',
      );
      const nativeSend = a.debugger.sendCommand.bind(a.debugger);
      a.debugger.sendCommand = async (method, params, sessionId) => {
        const result = await nativeSend(method, params, sessionId);
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed')
          throw Error('fixture lost mouse-down acknowledgement');
        return result;
      };
      try {
        await assert.rejects(
          call('A', 'BrowserAct', {
            action: 'mouse_down',
            ...(await target('A', 'slider', 'Size')),
            position: { x: 8, y: 8 },
          }),
          /result-unknown/,
        );
        assert.ok(
          await a.executeJavaScript('window.released>0'),
          'failed mouse-down must release the native button',
        );
      } finally {
        a.debugger.sendCommand = nativeSend;
      }
      await a.executeJavaScript('document.querySelector("#drag-fixture").remove();true');
    });
    await check('human-assistance-retains-page-and-resumes-same-run', async () => {
      const original = contents('A').id;
      await host.request({ action: 'assist', sessionId: 'A', pageId: 'A', runId: 'run-A' });
      assert.equal(
        (await host.request({ action: 'state', sessionId: 'A' })).states.find(
          (s) => s.pageId === 'A',
        ).controlled,
        false,
      );
      await assert.rejects(call('A', 'BrowserRead'), /control-required/);
      await work('B', 'other-session-continues');
      await call('A', 'BrowserControl', { action: 'select' });
      assert.equal(contents('A').id, original);
      await work('A', 'same-run-resumed');
    });
    await check('inflight-revocation-fences-queued-actions', async () => {
      const ref = await target('C', 'textbox', 'Search');
      const debuggerApi = contents('C').debugger;
      const send = debuggerApi.sendCommand.bind(debuggerApi);
      const entered = Promise.withResolvers();
      const gate = Promise.withResolvers();
      debuggerApi.sendCommand = async (method, params, sessionId) => {
        if (method === 'Input.insertText') {
          entered.resolve();
          await gate.promise;
        }
        return send(method, params, sessionId);
      };
      const pending = call('C', 'BrowserAct', { action: 'fill', ...ref, text: 'must-not-appear' });
      const queued = call('C', 'BrowserRead');
      const settled = Promise.allSettled([pending, queued]);
      await entered.promise;
      await host.request({ action: 'revoke', sessionId: 'C', runId: 'run-C', permanent: true });
      gate.resolve();
      const outcomes = await settled;
      assert.equal(outcomes[0].status, 'rejected');
      assert.equal(outcomes[0].reason.uncertain, true);
      assert.equal(outcomes[1].status, 'rejected');
      assert.equal(contents('C'), undefined);
      assert.equal(state.get('C').status, 'suspended');
      assert.equal(state.get('C').url, `${origin}/C`);
      await host.request({ action: 'close', sessionId: 'C', pageId: 'C' });
      await assert.rejects(
        host.request({ action: 'close', sessionId: 'C', pageId: 'A' }),
        /page-unavailable/,
      );
      assert.ok((await call('A', 'BrowserRead')).result.observationId);
    });
    await check('creation-revocation-fences-inflight-and-late-requests', async () => {
      // Hold the new view's initial document load, then cancel while initialization is in flight.
      const gate = Promise.withResolvers();
      const entered = Promise.withResolvers();
      let fresh;
      const created = (_event, contents) => {
        fresh = contents;
        const load = contents.loadURL.bind(contents);
        contents.loadURL = async (url, options) => {
          entered.resolve();
          await gate.promise;
          return load(url, options);
        };
      };
      app.once('web-contents-created', created);
      const pending = host.request({
        action: 'create',
        page: page('create-cancel'),
        runId: 'run-create-cancel',
      });
      const failed = assert.rejects(pending);
      await entered.promise;
      assert.ok(fresh);
      await host.request({ action: 'revoke', runId: 'run-create-cancel', permanent: true });
      assert.equal(fresh.isDestroyed(), true);
      gate.resolve();
      await failed;
      await assert.rejects(
        host.request({ action: 'create', page: page('create-cancel'), runId: 'run-create-cancel' }),
        /control-revoked/,
      );
      await assert.rejects(
        host.request({ action: 'close', sessionId: 'A', pageId: 'A', runId: 'run-create-cancel' }),
        /control-revoked/,
      );
      assert.ok(contents('A'));
    });
    await check('manual-takeover-fences-open-running-and-completed', async () => {
      await host.request({ action: 'create', page: page('D') });
      const opening = host.request({
        action: 'open',
        sessionId: 'D',
        runId: 'run-D',
        pageId: 'D',
        url: origin + '/slow',
        origins: [origin],
        full: false,
      });
      const interrupted = assert.rejects(opening, /result-unknown/);
      await slowRequest.promise;
      await host.request({ action: 'revoke', sessionId: 'D', manual: true });
      await interrupted;
      await host.request({ action: 'create', page: page('D') });
      await assert.rejects(call('D', 'BrowserControl', { action: 'start' }), /control-revoked/);
      await call('D', 'BrowserControl', { action: 'start' }, { runId: 'next-D' });
      await host.request({ action: 'close', sessionId: 'D', pageId: 'D' });
      await host.request({ action: 'create', page: page('E') });
      await host.request({
        action: 'open',
        sessionId: 'E',
        runId: 'run-E',
        pageId: 'E',
        url: origin + '/E',
        origins: [origin],
        full: false,
      });
      await host.request({ action: 'revoke', sessionId: 'E', manual: true });
      await assert.rejects(call('E', 'BrowserControl', { action: 'start' }), /control-revoked/);
      assert.ok((await call('B', 'BrowserRead')).result.observationId);
    });
    await check('release-takeover-and-cookie-clear', async () => {
      await host.request({ action: 'revoke', sessionId: 'A', runId: 'run-A' });
      assert.equal(
        (await host.request({ action: 'state', sessionId: 'A' })).states[0].controlled,
        false,
      );
      await assert.rejects(call('A', 'BrowserRead'), /control-required/);
      assert.ok(contents('A'));
      await call('A', 'BrowserControl', { action: 'start' });
      assert.equal(
        (await host.request({ action: 'state', sessionId: 'A' })).states[0].controlled,
        true,
      );
      assert.equal((await host.request({ action: 'state', sessionId: 'other' })).states.length, 0);
      await host.request({ action: 'revoke', sessionId: 'A', manual: true });
      await assert.rejects(call('A', 'BrowserControl', { action: 'start' }), /control-revoked/);
      const shared = session.fromPartition('persist:limea-browser-shared');
      const lateFetch = shared
        .fetch(origin + '/late-cookie', { credentials: 'include' })
        .catch(() => undefined);
      const response = await lateRequest.promise;
      await host.request({
        action: 'clear-cookies',
        profileIds: ['shared', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'],
      });
      response.writeHead(200, { 'Set-Cookie': 'late=must-not-survive; Path=/' });
      response.end('late');
      assert.equal(
        await lateFetch,
        undefined,
        'in-flight connection must be terminated before clearing',
      );
      assert.equal(
        (await session.fromPartition('persist:limea-browser-shared').cookies.get({})).length,
        0,
      );
      assert.equal(
        (
          await session
            .fromPartition('persist:limea-browser-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
            .cookies.get({})
        ).length,
        0,
      );
    });
    await writeFile(
      join(output, 'result.json'),
      JSON.stringify({ checks, versions: process.versions }, null, 2),
    );
    console.log('BROWSER_RUNTIME_OK', checks.length);
  } finally {
    await host.dispose();
    window.destroy();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    thirdParty.closeAllConnections();
    await new Promise((resolve) => thirdParty.close(resolve));
  }
};
main()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
