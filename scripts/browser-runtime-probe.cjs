const { app, BrowserWindow, webContents, session, nativeImage } = require('electron');
const process = require('node:process');
const { createServer } = require('node:http');
const assert = require('node:assert/strict');
const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createBrowserHost } = require('./host.cjs');
app.setPath('userData', process.env.LIMEA_BROWSER_PROBE_PROFILE);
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
  const host = createBrowserHost({ window: () => window, changed: (p) => state.set(p.pageId, p) });
  const check = async (name, fn) => {
    console.log('RUN', name);
    const start = performance.now();
    await fn();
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
  const read = async (id) => {
    const reply = await call(id, 'BrowserRead');
    const nodes = reply.result.content
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    return { observationId: reply.result.observationId, nodes, content: reply.result.content };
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
        debuggerApi.sendCommand = async (method, params) => {
          if (
            method === 'Input.insertText' ||
            (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown')
          )
            await contents('A').executeJavaScript(
              'document.querySelector("[type=password]").focus();true',
            );
          return original(method, params);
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
        ...(await target('A', 'RootWebArea', '/A')),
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
    await check('inflight-revocation-fences-queued-actions', async () => {
      const ref = await target('C', 'textbox', 'Search');
      await contents('C').executeJavaScript('window.requestAnimationFrame=()=>0;true');
      const pending = call('C', 'BrowserAct', { action: 'fill', ...ref, text: 'must-not-appear' });
      const queued = call('C', 'BrowserRead');
      const settled = Promise.allSettled([pending, queued]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await host.request({ action: 'revoke', sessionId: 'C', runId: 'run-C', permanent: true });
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
