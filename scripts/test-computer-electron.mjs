import sharp from 'sharp';
import { withComputerWindow } from './fixtures/computer-window.mjs';
import { probeWindowsProcess } from '../src/infrastructure/commands/windows-process-probe.ts';
import { windowProbe } from '../src/main/computer/windows.ts';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron as electron } from 'playwright';
import { protocolStream } from '../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../tests/fixtures/read-protocol-stream.ts';
const profile = await mkdtemp(join(tmpdir(), 'limea-desktop-e2e-'));
const secret = '桌面专用数据71';
const protocol = process.argv.includes('--responses') ? 'responses' : 'chat-completions';
const errors = [];
const desktop = process.argv.includes('--desktop');
const visual = desktop || process.argv.includes('--visual');
const directAnswer = desktop && process.argv.includes('--answer');
const releaseAfterRead = desktop && process.argv.includes('--release-after-read');
const readOnlyDesktop = directAnswer || releaseAfterRead;
const reviewTask = readOnlyDesktop && process.argv.includes('--review');
const firstFact = 'CuNote-First-71';
const laterFact = 'CuNote-Later-92';
const missing = 'CuGap-56';
const finalFact = 'CuReport-93';
let reviewAt = 0,
  beforeContinue = '',
  callSerial = 0;
let owned;
const barThemes = desktop && process.argv.includes('--bar-themes');
const barStop = process.argv.includes('--bar-stop'),
  barGone = process.argv.includes('--bar-gone');
const hold = Promise.withResolvers();
const stopTask = process.argv.includes('--stop');
const downgrade = process.argv.includes('--downgrade');
const full = process.argv.includes('--full');
const endRound = reviewTask ? 5 : readOnlyDesktop ? 4 : desktop ? 7 : visual ? (full ? 5 : 3) : 4;
const observations = new Set();
const firstTurn = process.argv.includes('--first');
const automatic = desktop && process.argv.includes('--auto-desktop');
const viaMenu = automatic && process.argv.includes('--via-menu');
const requestMode = !viaMenu && (firstTurn || visual || process.argv.includes('--request'));
const imageMarkers = [];
function checkNoScreenshots(data) {
  assert.ok(imageMarkers.length);
  for (const marker of [firstFact, laterFact, missing, finalFact, 'untrustedComputerMemory']) {
    assert.ok(!data.includes(marker), 'private notes escaped');
  }
  for (const marker of imageMarkers) {
    assert.ok(marker.length > 100);
    assert.ok(!data.includes(marker), 'private desktop observation escaped');
  }
}
function lastObservation(messages) {
  const imageType = protocol === 'responses' ? 'input_image' : 'image_url';
  const parts = messages.findLast(
    (m) =>
      m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === imageType),
  )?.content;
  assert.ok(parts, 'expected a live observation');
  const ref = parts.find((p) => p.type === imageType).image_url;
  const image = typeof ref === 'string' ? ref : ref.url;
  assert.ok(image.startsWith('data:image/png;base64,'));
  imageMarkers.push(image.slice(100, 235));
  const info = JSON.parse(parts.find((p) => p.type === 'input_text' || p.type === 'text').text);
  return { image, info };
}
const askBubbleCase = process.argv.includes('--ask-bubble');
let asked = false;
const refuse = process.argv.includes('--refuse');
let requests = 0;
let round = 0;
let barClosed = false;

// The overlays have javascript disabled. Poll from the test process so
// a pending style change does not depend on timers inside those pages.
async function waitForIndicatorStyle(overlay, expected) {
  const deadline = Date.now() + 5500;
  for (;;) {
    const actual = await overlay.evaluate((names) => {
      const css = globalThis.getComputedStyle(globalThis.document.body);
      return Object.fromEntries(names.map((name) => [name, css.getPropertyValue(name).trim()]));
    }, Object.keys(expected));
    if (Object.keys(expected).every((name) => actual[name] === expected[name])) return;
    if (Date.now() >= deadline) assert.deepEqual(actual, expected);
    await overlay.waitForTimeout(50);
  }
}

async function assertIndicators(expected, theme, accent) {
  const deadline = Date.now() + 3000;
  for (;;) {
    const state = await app.evaluate(({ BrowserWindow, screen }, desktop) => {
      const list = BrowserWindow.getAllWindows();
      const pointers = list.filter((w) => w.webContents.getTitle() === 'LimeA Pointer');
      const frames = list.filter((w) => w.webContents.getTitle() === 'LimeA Control Glow');
      const displays = screen.getAllDisplays();
      const aligned =
        !desktop ||
        displays.every(({ bounds }) =>
          frames.some((w) => {
            const b = w.getBounds();
            return ['x', 'y', 'width', 'height'].every(
              (key) => Math.abs(bounds[key] - b[key]) <= 1,
            );
          }),
        );
      return {
        count: pointers.length + frames.length,
        ready:
          pointers.length === 1 &&
          frames.length === (desktop ? displays.length : 1) &&
          aligned &&
          [...pointers, ...frames].every(
            (w) =>
              w.isVisible() &&
              !w.isFocusable() &&
              !w.isFocused() &&
              w.isContentProtected() &&
              w.isAlwaysOnTop(),
          ),
        frames: frames.map((w) => w.getBounds()),
      };
    }, desktop);
    if (expected ? state.ready : !state.count) break;
    assert.ok(Date.now() < deadline, 'Unexpected control overlays: ' + JSON.stringify(state));
    await page.waitForTimeout(50);
  }
  if (accent) {
    const frames = app.windows().filter((w) => w.url().includes('LimeA%20Control%20Glow'));
    assert.ok(frames.length);
    for (const frame of frames) await waitForIndicatorStyle(frame, { '--accent': accent });
  }
  if (theme) {
    const pointer = app.windows().find((w) => w.url().includes('LimeA%20Pointer'));
    assert.ok(pointer);
    await waitForIndicatorStyle(pointer, { '--theme': theme });
  }
}

const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const payload = JSON.parse(Buffer.concat(chunks));
    const messages = protocol === 'responses' ? payload.input : payload.messages;
    const tools = payload.tools?.map((t) => t.function?.name ?? t.name) ?? [];
    const done = (s) => protocolStream(protocol, { chunks: [s] });
    const call = (name, input) =>
      readProtocolStream(protocol, input, { name, callId: 'test-' + ++callSerial });
    let answer = done('工作会话就绪');
    const computerNames = tools.filter((t) => t.startsWith('Computer'));
    if (
      (requestMode || refuse) &&
      !round &&
      JSON.stringify(messages).includes('LimeComputerCheck') &&
      !tools.includes('ComputerRead')
    ) {
      assert.equal(requests++, 0);
      assert.deepEqual(tools, ['ComputerControl']);
      console.log('Requesting desktop authorization, no commands or hosted tools');
      answer = call('ComputerControl', { action: 'request' });
    } else if (barThemes && tools.includes('ComputerRead')) {
      // Leave the test model idle on both sides of pause/resume. Never send desktop input.
      round++;
      await hold.promise;
    } else if (round && computerNames.length === 1 && computerNames[0] === 'ComputerControl') {
      assert.ok(reviewTask && !reviewAt && (round === 2 || round === 3));
      const { info } = lastObservation(messages);
      assert.ok(!observations.has(info.observationId));
      const check = JSON.stringify(payload.tools);
      assert.ok(
        check.includes('continue') && check.includes('remember') && check.includes('remaining'),
      );
      assert.ok(JSON.stringify(messages).includes('现在专门核对'));
      reviewAt = round;
      beforeContinue = info.observationId;
      console.log('model elects to continue after checking progress');
      answer = call('ComputerControl', {
        action: 'continue',
        remember: firstFact,
        remaining: missing,
      });
    } else if (askBubbleCase && !asked && tools.includes('ComputerRead')) {
      asked = true;
      console.log('model asks a choice question while controlling the desktop');
      answer = call('Ask', {
        questions: [
          {
            id: 'pick',
            question: '气泡测试：选哪个？',
            options: [{ label: '甲' }, { label: '乙' }],
          },
        ],
      });
    } else if (askBubbleCase && asked === true && tools.includes('ComputerRead')) {
      // 回应后旧画面已作废，先重新观察。
      asked = 'answered';
      assert.ok(JSON.stringify(messages).includes('乙'), 'the bubble answer must reach the model');
      console.log('PASS: bubble answer reached the model');
      answer = call('ComputerScreenshot', {});
    } else if (tools.includes('ComputerRead')) {
      console.log('computer round', ++round, tools.join(','));
      assert.deepEqual(computerNames.sort(), [
        'ComputerAct',
        'ComputerControl',
        'ComputerRead',
        'ComputerScreenshot',
        'ComputerWait',
      ]);
      for (const name of ['Ask', 'Todo', 'Read', 'Write'])
        assert.ok(tools.includes(name), 'ordinary tool must stay available: ' + name);
      const serialized = JSON.stringify(messages);
      const msg = messages.findLast(
        (m) =>
          m.role === 'user' &&
          typeof m.content === 'string' &&
          m.content.includes('untrustedWindowData'),
      );
      if (desktop) {
        const { image, info } = lastObservation(messages);
        const frame = JSON.parse(info.untrustedWindowData);
        assert.equal(frame.scope, 'desktop');
        assert.ok(info.observationId && !observations.has(info.observationId));
        if (reviewAt && round === reviewAt + 1) assert.equal(info.observationId, beforeContinue);
        observations.add(info.observationId);
        const main = frame.windows.find((w) => w.label.endsWith('Lime canvas fixture'));
        const peer = frame.windows.find((w) => w.label.endsWith('Lime desktop peer'));
        assert.ok(main && peer, 'fixture windows missing');
        const act = (input) => call('ComputerAct', { ...input, observationId: info.observationId });
        const { target, other, probe } = owned;
        assert.equal(probe.inspect(target.id)?.pid, target.pid);
        assert.equal(probe.inspect(other.id)?.pid, other.pid);
        if (readOnlyDesktop) {
          if (round === 1) await hold.promise;
          const instructions = messages.filter(
            (m) => m.role === 'system' || m.role === 'developer',
          );
          const system = JSON.stringify([payload.instructions, ...instructions]);
          if (round === 1)
            console.log(
              'instruction channel',
              protocol,
              instructions.map((m) => m.role).join(','),
              !!payload.instructions,
            );
          assert.ok(system.includes('自动结束电脑控制'));
          assert.ok(system.includes('其他工具仍可用于任务'));
          assert.ok(JSON.stringify(payload.tools).includes('remember'));
          const notes = messages.filter(
            (m) =>
              m.role === 'user' && JSON.stringify(m.content).includes('untrustedComputerMemory'),
          );
          assert.ok(!system.includes(firstFact) && !system.includes(laterFact));
          assert.ok(!JSON.stringify(messages.filter((m) => m.role !== 'user')).includes(firstFact));
          assert.equal(serialized.includes(firstFact), reviewTask ? !!reviewAt : round > 1);
          if (reviewAt || (!reviewTask && round > 1)) {
            assert.equal(notes.length, 1);
            assert.ok(serialized.includes(missing));
          }
          if (round < endRound) {
            const detail =
              reviewTask && !reviewAt
                ? {}
                : {
                    remember: round === 1 ? firstFact : laterFact,
                    remaining: missing,
                  };
            answer = call(round === 2 ? 'ComputerRead' : 'ComputerScreenshot', detail);
          } else {
            assert.equal(round, endRound, 'unexpected call after the final answer');
            assert.equal(!!reviewAt, reviewTask);
            assert.ok(serialized.includes(firstFact) && serialized.includes(laterFact));
            assert.equal(serialized.split(laterFact).length, 2, 'deduplicate identical findings');
            assert.ok(!barClosed, 'the last observation must be made while still authorized');
            answer = directAnswer
              ? done('电脑任务完成')
              : call('ComputerControl', { action: 'release', remember: finalFact, remaining: '' });
          }
        } else if (round === 1) {
          if (barStop || barGone) await hold.promise;
          answer = act({ action: 'invoke', ref: main.ref });
        } else if (round === 2) {
          assert.ok(main.active && probe.foreground(target), 'must focus the selected fixture');
          const b = probe.desktopBounds(),
            rect = Buffer.from(target.geometry, 'hex');
          const x = rect.readInt32LE() + 242,
            y = rect.readInt32LE(4) + 137;
          assert.equal(probe.atPoint(x, y)?.id, target.id);
          const px = Math.floor(((x - b.x) * info.width) / b.width),
            py = Math.floor(((y - b.y) * info.height) / b.height);
          const pixel = await sharp(Buffer.from(image.split(',')[1], 'base64'))
            .extract({ left: px, top: py, width: 1, height: 1 })
            .removeAlpha()
            .raw()
            .toBuffer();
          assert.ok(
            pixel[0] > 200 && pixel[1] > 160 && pixel[2] < 90,
            'fixture gold pixel must be visible in the received desktop screenshot',
          );
          answer = act({ action: 'click', x: px, y: py });
        } else if (round === 3) {
          assert.equal(await readFile(join(owned.dir, 'click.txt'), 'utf8'), 'hit');
          await assertIndicators(true);
          const cursor = Buffer.from(probe.pointer(), 'hex');
          const x = cursor.readInt32LE() + 12,
            y = cursor.readInt32LE(4) - 15;
          assert.equal(probe.atPoint(x, y)?.id, target.id, 'pointer must let hit testing through');
          const b = probe.desktopBounds();
          const under = await sharp(Buffer.from(image.split(',')[1], 'base64'))
            .extract({
              left: Math.floor(((x - b.x) * info.width) / b.width),
              top: Math.floor(((y - b.y) * info.height) / b.height),
              width: 1,
              height: 1,
            })
            .removeAlpha()
            .raw()
            .toBuffer();
          assert.ok(
            under[0] > 200 && under[1] > 160 && under[2] < 90,
            'the model must see gold under the arrow',
          );
          answer = act({ action: 'invoke', ref: peer.ref });
        } else if (round === 4 || round === 5) {
          assert.ok(
            peer.active && probe.foreground(other) && probe.activeInput()?.target.id === other.id,
            'peer must own keyboard focus',
          );
          answer = act(
            round === 4 ? { action: 'pressKey', key: 'w' } : { action: 'setValue', text: '测试' },
          );
        } else if (round === 6) {
          assert.equal(await readFile(join(owned.dir, 'key.txt'), 'utf8'), 'hit');
          assert.equal(await readFile(join(owned.dir, 'unicode.txt'), 'utf8'), '测试');
          answer = call('ComputerWait', { timeoutMs: 450 });
        } else if (round === 7) answer = call('ComputerControl', { action: 'release' });
        else throw Error('extra desktop turn');
      } else if (visual) {
        if (round === 1) answer = call('ComputerScreenshot', {});
        else if (round <= endRound) {
          const { info: data } = lastObservation(messages);
          assert.equal(data.width, 440);
          assert.equal(data.height, 265);
          assert.ok(data.observationId && !observations.has(data.observationId));
          observations.add(data.observationId);
          if (round === 3) await assertIndicators(true);
          if (round === endRound) answer = call('ComputerControl', { action: 'release' });
          else {
            const action =
              full && round === 2
                ? { action: 'mouseMove', x: 180, y: 105 }
                : full && round === 4
                  ? { action: 'pressKey', key: 'w' }
                  : { action: 'click', x: 200, y: 120 };
            answer = call('ComputerAct', { ...action, observationId: data.observationId });
          }
        } else throw Error('unexpected visual repeat');
      } else if (round === 1) answer = call('ComputerRead', {});
      else if (round === 2) {
        const data = JSON.parse(msg.content);
        const notes = data.untrustedWindowData
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .find((node) => node.name === 'Notes');
        answer = call('ComputerAct', {
          action: 'setValue',
          observationId: data.observationId,
          ref: notes.ref,
          text: secret,
        });
      } else if (round === 3) {
        assert.ok(
          serialized.includes(secret),
          'Expected a fresh Notes value after setValue. Receipt: ' +
            JSON.stringify(messages.findLast((m) => m.role === 'tool')?.content)?.slice(0, 300),
        );
        answer = call('Ask', {
          questions: [
            {
              id: 'verify',
              type: 'text',
              options: [],
              question: '请核对目标应用中的结果，是否符合预期？',
            },
          ],
        });
      } else if (round === 4) {
        assert.ok(!serialized.includes(secret));
        assert.ok(serialized.includes('结果无误'), 'the answer must reach the model');
        answer = call('ComputerControl', { action: 'release' });
      } else throw Error('Unexpected repeat');
    } else if (directAnswer && round > 0) {
      throw Error('a direct answer must not require a separate summary');
    } else if (
      round === endRound &&
      !computerNames.length &&
      JSON.stringify(messages).includes('LimeComputerCheck')
    ) {
      assert.ok(!JSON.stringify(messages).includes(secret));
      if (visual) assert.ok(!JSON.stringify(messages).includes('data:image/png;base64,'));
      if (releaseAfterRead) {
        const serialized = JSON.stringify(messages);
        assert.ok([firstFact, laterFact, finalFact].every((f) => serialized.includes(f)));
        assert.ok(!serialized.includes(missing) && !serialized.includes('untrustedWindowData'));
        assert.ok(!serialized.includes('Lime desktop peer'));
      }
      answer = done('电脑任务完成');
      round++;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(answer);
  } catch (error) {
    errors.push(error.message);
    console.log('fixture error', error.message);
    res.writeHead(400);
    res.end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const env = {
  ...process.env,
  LIMEA_USER_DATA_DIR: profile,
  LIMEA_SKIP_FIRST_LAUNCH: '1',
  LIMEA_DISABLE_SANDBOX_SETUP: '1',
  LIMEA_MODEL_HTTP_DEBUG: process.argv.includes('--diagnose') ? '1' : '0',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
let app, page, applicationExit;
try {
  app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [resolve('.')],
    env,
    timeout: 60000,
  });
  applicationExit = once(app.process(), 'exit');
  app.process().stderr.on('data', (m) => {
    if (/Error|failed|run\.catch/i.test(String(m))) console.log(String(m).slice(0, 240));
  });
  page = await app.firstWindow();
  if (visual) {
    const host = probeWindowsProcess(await app.evaluate(() => process.pid));
    assert.equal(host.status, 'alive');
    const status = await app.evaluate(({ app }, born) => {
      const req = process
        .getBuiltinModule('module')
        .createRequire(app.getAppPath() + '/package.json');
      return new Promise((done) => {
        const helper = req('node:child_process').spawn(
          req('node:path').join(app.getAppPath(), 'resources/game-input/win-x64/LimeAGame.exe'),
          ['--check-host', String(process.pid), born],
          { windowsHide: true, stdio: 'pipe' },
        );
        helper.once('close', done);
        helper.once('error', () => done(-1));
      });
    }, host.creationFileTime);
    assert.equal(status, 0, 'Electron host PID, creation time, pipe and layout verification');
    console.log('PASS: app and pipe identity');
  }
  page.setDefaultTimeout(18000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForFunction(async () => {
    try {
      return (
        (await globalThis.limea.getStartupState()).phase === 'shell-ready' &&
        (await globalThis.limea.listModelServices()).length > 0
      );
    } catch {
      return false;
    }
  });
  await app.evaluate(({ dialog }) => {
    globalThis.desktopTestPrompts = [];
    dialog.showMessageBox = async (_parent, opts) => {
      const { message, detail } = opts ?? _parent;
      globalThis.desktopTestPrompts.push(message);
      if (
        message === '允许本轮电脑控制？' &&
        detail.includes('LimeFixture.exe') &&
        detail.includes('127.0.0.1')
      )
        return { response: 1 };
      if (
        message === '允许这一步操作？' &&
        detail.includes('LimeFixture.exe') &&
        detail.includes('桌面专用数据71')
      )
        return { response: 1 };
      return { response: 0 };
    };
  });
  const configure = (baseURL) =>
    page.evaluate(
      async ({ baseURL, visual, protocol }) => {
        const c = (await globalThis.limea.listModelServices())
          .flatMap((v) => v.channels)
          .find((c) => c.providerId === 'deepseek');
        await globalThis.limea.saveModelSettings({
          name: 'Computer fixture',
          makeActive: true,
          providerId: 'deepseek',
          protocol,
          defaultOfferingId: c.defaultOfferingId,
          models: [
            {
              offeringId: c.defaultOfferingId,
              settings: { maxOutputTokens: 8192 },
              metadata: { input: { image: visual } },
            },
          ],
          apiKey: 'fixture-local-only',
          baseURL,
        });
        globalThis.testEvents = [];
        globalThis.limea.onChatEvent((e) => globalThis.testEvents.push(e));
      },
      { baseURL, visual, protocol },
    );
  await configure('http://127.0.0.1:' + server.address().port);
  if (full) await page.evaluate(() => globalThis.limea.saveDefaultPermission('full'));
  await page.reload();
  await page.evaluate(() => {
    globalThis.testEvents = [];
    globalThis.limea.onChatEvent((e) => globalThis.testEvents.push(e));
  });
  const composer = page.locator('.cy-composer:visible'),
    editor = composer.locator('textarea, [contenteditable="true"]').first();
  await editor.waitFor();
  await page.waitForFunction(
    async () => (await globalThis.limea.getStartupState()).phase === 'shell-ready',
  );
  const focusWork = async () => {
    // Playwright can report document.hasFocus() while the native window is minimized.
    await page.bringToFront();
    assert.ok(
      await app.evaluate(({ BrowserWindow }) => {
        const win =
          BrowserWindow.getAllWindows().find((w) =>
            w.webContents.getURL().endsWith('index.html'),
          ) ?? BrowserWindow.getAllWindows()[0];
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        if (!win.isFocused()) win.focus();
        return win.isVisible() && !win.isMinimized() && win.isFocused();
      }),
      'fixture must start from a focused Work window',
    );
    await page.waitForFunction(() => globalThis.document.hasFocus());
  };
  if (automatic || !desktop) {
    await focusWork();
    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '电脑控制', exact: true }).click();
    const settings = page.locator('.computer-settings:visible');
    const toggle = async (name, enabled) => {
      const control = settings.getByRole('switch', { name, exact: true });
      await focusWork();
      await control.click();
      await settings
        .getByRole('switch', { name, exact: true, checked: enabled })
        .waitFor({ timeout: 3500 })
        .catch(async (error) => {
          const view = await page.evaluate(() =>
            globalThis.limea.computerRequest({ kind: 'view' }),
          );
          console.log(
            'switch failed',
            name,
            await page.evaluate(() => globalThis.document.hasFocus()),
            view.enabled,
            view.confirmBeforeControl,
            view.hotkey,
            await settings.getByRole('alert').allTextContents(),
          );
          throw error;
        });
    };
    await settings.getByRole('switch', { name: '启动前弹窗确认', checked: true }).waitFor();
    assert.equal(
      await settings.getByRole('switch', { name: '允许选择窗口', checked: false }).count(),
      1,
    );
    if (automatic) {
      assert.ok(full);
      const combined = {
        kind: 'settings',
        enabled: true,
        confirmBeforeControl: false,
        allowWindowSelection: false,
        actions: false,
        screenshots: false,
        shortcut: 'Ctrl+Alt+Shift+Escape',
      };
      const forged = await page.evaluate(
        (input) => globalThis.limea.computerRequest(input),
        combined,
      );
      assert.ok(forged.confirmBeforeControl && !forged.enabled);
      // A real click on the confirmation switch must not enable both settings.
      const confirm = settings.getByRole('switch', { name: '启动前弹窗确认' });
      await confirm.evaluate((button, input) => {
        button.addEventListener(
          'click',
          (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            globalThis.modifiedSetting = globalThis.limea.computerRequest(input);
          },
          { capture: true, once: true },
        );
      }, combined);
      await confirm.click();
      const rejected = await page.evaluate(() => globalThis.modifiedSetting);
      assert.ok(rejected.confirmBeforeControl && !rejected.enabled);
      await toggle('启动前弹窗确认', false);
      const disabled = await page.evaluate(() =>
        globalThis.limea.computerRequest({ kind: 'view' }),
      );
      assert.ok(!disabled.enabled && !disabled.confirmBeforeControl);
      await toggle('启动前弹窗确认', true);
      await toggle('启用电脑控制', true);
    }
    await toggle('允许选择窗口', true);
    await settings.getByRole('switch', { name: '允许发送窗口截图' }).waitFor();
    if (automatic) {
      if (process.argv.includes('--settings-preview'))
        await settings.screenshot({ path: 'artifacts/computer-build/v11-picker.png' });
      await toggle('启动前弹窗确认', false);
      assert.equal(await settings.getByRole('switch', { name: '允许选择窗口' }).count(), 0);
      assert.equal(await settings.getByRole('switch', { name: '允许发送窗口截图' }).count(), 0);
      const hidden = await page.evaluate(() =>
        globalThis.limea.computerRequest({ kind: 'windows' }),
      );
      assert.equal(hidden.choices, undefined);
      assert.equal(hidden.selection, undefined);
      assert.equal(hidden.task, undefined);
      await toggle('启动前弹窗确认', true);
      assert.equal(
        await settings.getByRole('switch', { name: '允许选择窗口', checked: true }).count(),
        1,
      );
      await toggle('启动前弹窗确认', false);
      await toggle('启用电脑控制', false);
      await toggle('启用电脑控制', true);
      const check = await page.evaluate(() => globalThis.limea.computerRequest({ kind: 'view' }));
      assert.ok(check.hotkey, 'automatic mode should have a usable stop shortcut');
      const preferences = JSON.parse(
        await readFile(join(profile, 'settings', 'computer.json'), 'utf8'),
      );
      assert.equal(preferences.confirmBeforeControl, false);
      assert.equal(preferences.enabled, true);
      assert.equal(preferences.shortcut, check.shortcut);
      if (process.argv.includes('--settings-preview'))
        await settings.screenshot({ path: 'artifacts/computer-build/v11-direct.png' });
    }
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await editor.waitFor();
    console.log('PASS: computer settings, window controls and stored choices');
  }
  if (refuse) {
    const blocked = await page.evaluate(async () => {
      try {
        await globalThis.limea.startRun({
          sessionId: null,
          requestKey: crypto.randomUUID(),
          conversationMode: 'work',
          content: '帮我用电脑控制处理桌面任务 LimeComputerCheck',
        });
        return false;
      } catch (error) {
        return error.code === 'invalid-chat-input' || String(error) === 'Error: invalid-chat-input';
      }
    });
    assert.ok(
      blocked,
      'an explicit desktop request without a foreground gesture is blocked before inference',
    );
    assert.equal(requests, 0);
    console.log('PASS: no gesture, no command or model fallback');
  }
  if (!firstTurn) {
    await editor.fill('准备一次工作会话');
    await page.waitForTimeout(350);
    await editor.press('Enter');
    await page.getByText('工作会话就绪', { exact: true }).first().waitFor();
    await page.waitForFunction(() =>
      globalThis.testEvents.some((e) => e.type === 'message-stream' && e.status === 'complete'),
    );
    console.log('ordinary ready');
  }
  await withComputerWindow(
    async ({ dir, pid, id }) => {
      if (visual)
        await app.evaluate(({ globalShortcut, BrowserWindow }, continuous) => {
          globalThis.testF8 = 0;
          const original = globalShortcut.register.bind(globalShortcut);
          globalShortcut.register = (key, callback) => {
            if (key === 'Ctrl+Alt+Shift+F8') {
              globalThis.testF8++;
              if (continuous) return false;
            }
            const registered = original(key, callback);
            if (registered && key === 'Ctrl+Alt+Shift+F8')
              setTimeout(() => {
                const overlays = BrowserWindow.getAllWindows().filter(
                  (w) =>
                    w.isVisible() &&
                    !w.isFocusable() &&
                    w.webContents.getTitle() === 'LimeA Confirmation',
                );
                globalThis.testOverlayCount = overlays.length;
                if (overlays.length === 2) callback();
              }, 300);
            return registered;
          };
        }, full);
      await focusWork();
      if (desktop) {
        const probe = windowProbe();
        const target = probe.inspect(Number(id)),
          other = probe.inspect(Number(await readFile(join(dir, 'peer.txt'), 'utf8')));
        assert.ok(target?.pid === pid && other?.pid === pid);
        owned = { probe, target, other, dir };
      }
      if (automatic) {
        await page.evaluate(() => {
          globalThis.pickerSeen = false;
          new globalThis.MutationObserver(() => {
            if (globalThis.document.querySelector('.computer-dialog')) globalThis.pickerSeen = true;
          }).observe(globalThis.document.body, { childList: true, subtree: true });
        });
      }
      const bubbleDone = askBubbleCase
        ? (async () => {
            const bubble = await app.waitForEvent('window', {
              predicate: async (w) => (await w.title()) === 'LimeA Question',
              timeout: 40000,
            });
            await bubble.getByText('气泡测试：选哪个？').waitFor();
            const state = await app.evaluate(({ BrowserWindow, globalShortcut }) => ({
              keys: ['Alt+1', 'Alt+2', 'Alt+0'].map((k) => globalShortcut.isRegistered(k)),
              minimized: BrowserWindow.getAllWindows().some((w) => w.isMinimized()),
            }));
            assert.deepEqual(state, { keys: [true, true, true], minimized: true });
            const closed = bubble.waitForEvent('close');
            await bubble
              .getByText('乙')
              .click({ noWaitAfter: true })
              .catch(() => {});
            await closed;
            assert.deepEqual(
              await app.evaluate(({ globalShortcut }) =>
                ['Alt+1', 'Alt+2', 'Alt+0'].map((k) => globalShortcut.isRegistered(k)),
              ),
              [false, false, false],
            );
            console.log('PASS: bubble shown with main window minimized, shortcuts released');
          })()
        : undefined;
      bubbleDone?.catch((error) => console.error('BUBBLE', error));
      const nextBar = desktop
        ? app
            .waitForEvent('window', { predicate: (w) => w !== page, timeout: 19000 })
            .catch(() => app.windows().find((w) => w !== page))
        : undefined;
      if (requestMode || refuse) {
        await page.waitForFunction(() => globalThis.document.hasFocus());
        await editor.fill('帮我用电脑控制，处理桌面任务 LimeComputerCheck');
        await page.waitForTimeout(350);
        await editor.press('Enter');
        if (!automatic) {
          await page.getByText('助手申请电脑控制', { exact: true }).first().waitFor();
          assert.equal(requests, 1);
        }
        if (refuse) {
          await page.getByRole('dialog').getByText('取消', { exact: true }).click();
          await page
            .getByText('助手申请电脑控制', { exact: true })
            .first()
            .waitFor({ state: 'hidden' });
          await page.waitForTimeout(1700);
          assert.equal(round, 0);
          assert.equal(requests, 1);
          assert.deepEqual(await app.evaluate(() => globalThis.desktopTestPrompts), []);
          assert.deepEqual(errors, []);
          await page.getByRole('button', { name: /^新建会话/ }).click();
          await page
            .getByText('工作会话就绪', { exact: true })
            .first()
            .waitFor({ state: 'hidden' });
          const state = await page.evaluate(() =>
            globalThis.limea.computerRequest({ kind: 'view' }),
          );
          assert.ok(!state.prompt && !state.selection && !state.task);
          await page.waitForTimeout(500);
          console.log('PASS: declined request does not bind or retry');
          return;
        }
      } else {
        await page.locator('.composer-add-trigger:visible').click();
        await page.getByRole('menuitem', { name: '电脑控制' }).click();
      }
      if (desktop) {
        if (viaMenu) {
          await page
            .locator('.computer-chip')
            .getByText(/整个桌面/)
            .waitFor({ timeout: 5000 });
          await app.evaluate(({ BrowserWindow }) => {
            const main = BrowserWindow.getFocusedWindow();
            main.hide();
            main.show();
            main.focus();
          });
          await page.locator('.computer-chip').waitFor({ state: 'hidden', timeout: 6000 });
          await focusWork();
          const revoked = await page.evaluate(() =>
            globalThis.limea.computerRequest({ kind: 'view' }),
          );
          assert.ok(!revoked.selection && !revoked.task);
          await page.locator('.composer-add-trigger:visible').click();
          await page.getByRole('menuitem', { name: '电脑控制' }).click();
          await page
            .locator('.computer-chip')
            .getByText(/整个桌面/)
            .waitFor({ timeout: 5000 });
          const before = await page.evaluate(() =>
            globalThis.limea.computerRequest({ kind: 'view' }),
          );
          assert.ok(before.selection && !before.prompt && !before.task);
          await page.getByRole('button', { name: '移除电脑控制' }).click();
          await page.locator('.computer-chip').waitFor({ state: 'hidden' });
          await page.locator('.composer-add-trigger:visible').click();
          await page.getByRole('menuitem', { name: '电脑控制' }).click();
          await page
            .locator('.computer-chip')
            .getByText(/整个桌面/)
            .waitFor({ timeout: 5000 });
          await editor.fill('LimeComputerCheck');
          await page.waitForTimeout(350);
          await editor.press('Enter');
        } else if (!automatic) {
          assert.equal(
            await page.getByRole('button', { name: '仅一个窗口', exact: true }).count(),
            0,
          );
          const grant = page.getByRole('button', { name: '启用并授权本轮', exact: true });
          await grant.waitFor();
          assert.ok(
            await grant.evaluate(async (b) => {
              try {
                await globalThis.limea.computerRequest(JSON.parse(b.dataset.computerChoice));
                return false;
              } catch {
                return true;
              }
            }),
          );
          assert.equal(await page.getByRole('button', { name: /LimeFixture.exe/ }).count(), 0);
          await grant.click();
        }
        const bar = await nextBar;
        if (!bar) {
          console.log(
            'desktop did not start',
            await page.locator('.chat-composer-area [role="status"]').allTextContents(),
          );
        }
        assert.ok(bar, 'floating controls');
        if (automatic) {
          assert.equal(await page.evaluate(() => globalThis.pickerSeen), false);
          assert.equal(requests, viaMenu ? 0 : 1);
          console.log(
            'PASS: no picker, desktop active from',
            viaMenu ? 'composer menu' : 'assistant request',
          );
        }
        bar.setDefaultTimeout(5500);
        await bar.getByText('正在控制桌面').waitFor();
        assert.ok(
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((w) => w.isMinimized()),
          ),
        );
        if (readOnlyDesktop) {
          bar.once('close', () => {
            barClosed = true;
          });
          hold.resolve();
        }
        if (barThemes) {
          for (let i = 0; i < 140 && !round; i++) await page.waitForTimeout(100);
          assert.equal(round, 1);
          const audit = async (theme, paused) => {
            await waitForIndicatorStyle(bar, {
              '--computer-theme': theme,
              '--computer-state': paused ? 'paused' : 'active',
            });
            const result = await bar.locator('main').evaluate((element) => {
              const { getComputedStyle, innerWidth, innerHeight } = globalThis;
              const buttons = Array.from(element.querySelectorAll('a'));
              const mark = element.querySelector('.computer-mark');
              const bounds = element.getBoundingClientRect();
              return {
                visible: Array.from(element.querySelectorAll('.computer-copy span'))
                  .filter((e) => e.clientWidth > 0)
                  .map((e) => e.textContent),
                ready: buttons
                  .filter((b) => getComputedStyle(b).pointerEvents !== 'none')
                  .map((b) => b.textContent),
                paper: getComputedStyle(element).backgroundImage.includes('radial-gradient'),
                color: getComputedStyle(element).color,
                mark: getComputedStyle(mark.querySelector('i')).backgroundColor,
                fits: [
                  element,
                  ...buttons,
                  ...element.querySelectorAll('.computer-copy, .computer-copy > *'),
                ].every(
                  (e) =>
                    e.scrollWidth <= e.clientWidth + 1 &&
                    e.getBoundingClientRect().right <= innerWidth &&
                    e.getBoundingClientRect().bottom <= innerHeight,
                ),
                size: [bounds.width, bounds.height],
              };
            });
            assert.deepEqual(result.visible, [paused ? '已暂停' : '正在控制桌面']);
            assert.deepEqual(result.ready, [paused ? '继续' : '暂停', '停止']);
            assert.equal(result.paper, theme === 'scrapbook');
            assert.ok(result.fits, JSON.stringify(result));
            return result;
          };
          const appearance = async (changes) =>
            page.evaluate(async (value) => {
              const current = await globalThis.limea.getAppearanceSettings();
              await globalThis.limea.saveAppearanceSettings({ ...current, ...value });
            }, changes);
          const dark = await audit('dark', false);
          await assertIndicators(true, 'dark', '#adeb78');
          await appearance({ colorScheme: 'light', accentColorId: 'rose' });
          const light = await audit('light', false);
          await assertIndicators(true, 'light', '#e4657a');
          await appearance({ accentColorId: 'custom', customAccentColor: '#8c69ff' });
          await assertIndicators(true, 'light', '#8c69ff');
          assert.notEqual(light.color, dark.color);
          await bar.getByText('暂停', { exact: true }).click({ noWaitAfter: true });
          const paused = await audit('light', true);
          await assertIndicators(false);
          assert.notEqual(paused.mark, light.mark);
          await appearance({ colorScheme: 'scrapbook' });
          await audit('scrapbook', true);
          await bar.getByText('继续', { exact: true }).click({ noWaitAfter: true });
          await audit('scrapbook', false);
          await assertIndicators(true, 'scrapbook', '#8c69ff');
          await appearance({ colorScheme: 'dark', accentColorId: 'lime' });
          await assertIndicators(true, 'dark', '#adeb78');
          assert.deepEqual(await audit('dark', false), dark);
          assert.ok(
            await app.evaluate(({ BrowserWindow }) =>
              BrowserWindow.getAllWindows().some(
                (w) =>
                  w.webContents.getTitle() === 'LimeA Desktop Controls' &&
                  !w.isFocusable() &&
                  w.isAlwaysOnTop() &&
                  w.isContentProtected(),
              ),
            ),
          );
          await bar.getByText('停止', { exact: true }).click({ noWaitAfter: true });
          await page.waitForFunction(
            async () => !(await globalThis.limea.computerRequest({ kind: 'view' })).task,
          );
          await assertIndicators(false);
          hold.resolve();
          assert.deepEqual(errors, []);
          console.log(
            'PASS: dark/light glass, scrapbook, preset/custom glow on every display, pause/resume/stop, protected bar, pointer and glow',
          );
          return;
        }
        if (barStop || barGone) {
          for (let i = 0; i < 140 && !round; i++) {
            await page.waitForTimeout(100);
            if (bar.isClosed()) break;
          }
          assert.equal(round, 1);
          if (barGone)
            await app.evaluate(({ BrowserWindow }) =>
              BrowserWindow.getAllWindows()
                .find(
                  (w) => !w.isFocusable() && w.webContents.getTitle() === 'LimeA Desktop Controls',
                )
                .destroy(),
            );
          else {
            await page.waitForTimeout(15500);
            assert.equal(
              await page.evaluate(
                async () =>
                  !!(await globalThis.limea.computerRequest({ kind: 'view' })).task?.desktop,
              ),
              true,
            );
            await bar.getByText('暂停', { exact: true }).click({ noWaitAfter: true });
            console.log('paused via controls');
            await bar.getByText('已暂停', { exact: true }).waitFor();
            await bar.getByText('停止', { exact: true }).click({ noWaitAfter: true });
          }
          await page.waitForFunction(
            async () => !(await globalThis.limea.computerRequest({ kind: 'view' })).task,
          );
          hold.resolve();
          await page.waitForTimeout(450);
          assert.equal(round, 1);
          console.log(
            'PASS: desktop revoked during inference, no more inputs',
            barGone ? 'bar destroyed' : 'minimized >15s, pause and stop',
          );
          return;
        }
        await page.getByText('电脑任务完成', { exact: true }).first().waitFor({ timeout: 19000 });
        assert.ok(bar.isClosed());
        await assertIndicators(false);
        assert.deepEqual(await app.evaluate(() => globalThis.desktopTestPrompts), []);
        assert.equal(round, directAnswer ? endRound : endRound + 1);
        if (readOnlyDesktop) {
          assert.equal(requests, viaMenu ? 0 : 1);
          assert.equal(observations.size, endRound);
          assert.ok(
            await app.evaluate(({ BrowserWindow }) =>
              BrowserWindow.getAllWindows().some(
                (w) =>
                  w.webContents.getURL().endsWith('index.html') &&
                  w.isVisible() &&
                  !w.isMinimized(),
              ),
            ),
            'LimeA should restore the chat window',
          );
          await page.waitForFunction(
            (expected) =>
              globalThis.testEvents.filter(
                (e) => e.type === 'message-stream' && e.status === 'complete',
              ).length === expected,
            firstTurn ? 1 : 2,
          );
        }
        const view = await page.evaluate(() => globalThis.limea.computerRequest({ kind: 'view' }));
        assert.ok(!view.task && !view.pending && !view.prompt);
        const events = await page.evaluate(() => JSON.stringify(globalThis.testEvents));
        checkNoScreenshots(events);
        assert.ok(!events.includes('Lime desktop peer'));
        const db = (await readdir(profile, { recursive: true })).find((p) =>
          p.endsWith('limea.sqlite'),
        );
        assert.ok(db);
        for (const suffix of ['', '-wal']) {
          const bytes = await readFile(join(profile, db + suffix)).catch(() => null);
          if (bytes) {
            checkNoScreenshots(bytes);
            assert.ok(!bytes.includes('Lime desktop peer'));
          }
        }
        assert.deepEqual(errors, []);
        console.log(
          directAnswer
            ? 'PASS: notes across reads, direct answer, automatic release, original chat restored, no extra summary or dialogs'
            : releaseAfterRead
              ? 'PASS: explicit release, one summary with earlier facts and no screenshots, original chat restored'
              : 'PASS: one grant, full screen, two real windows, click, W, Unicode, wait, release, private projection, zero extra dialogs',
        );
        return;
      }
      const single = page.getByRole('button', { name: '仅一个窗口', exact: true });
      if (await single.count()) await single.click();
      await page.getByRole('button', { name: '启用电脑控制' }).click();
      const target = page.getByRole('button', { name: /LimeFixture.exe/ });
      await target.click();
      for (const shortcut of ['Ctrl+Alt+Shift+F12', 'Ctrl+Alt+Shift+F10']) {
        const fallback = page.getByLabel('备用停止快捷键');
        if (!(await fallback.count())) break;
        await fallback.selectOption(shortcut);
        await page.waitForTimeout(250);
      }
      if (visual) {
        const game = page.getByLabel(/纯视觉与前台键鼠/);
        assert.ok(await game.isEnabled(), 'requires an image capable model');
        await game.check();
      } else await page.getByRole('checkbox', { name: '允许常规操作' }).check();
      const grant = page.getByRole('button', {
        name: requestMode ? '授权并继续' : full ? '授权本轮' : '用于本轮',
        exact: true,
      });
      if (full) {
        const content = await page.getByRole('dialog').innerText();
        assert.match(content, /127\.0\.0\.1/);
        assert.doesNotMatch(content, /fixture-local-only|F8/);
        assert.match(content, /完全访问/);
        const spoof = await grant.evaluate(async (button) => {
          try {
            await globalThis.limea.computerRequest(JSON.parse(button.dataset.computerChoice));
            return false;
          } catch {
            return true;
          }
        });
        assert.ok(spoof, 'selection via renderer without a click cannot grant access');
      }
      if (process.argv.includes('--change-route')) {
        await configure('http://localhost:' + server.address().port);
        await grant.click();
        await page.getByText('模型连接已变更，请刷新窗口列表后重新选择。').waitFor();
        const view = await page.evaluate(() => globalThis.limea.computerRequest({ kind: 'view' }));
        assert.ok(!view.selection && !view.task);
        assert.deepEqual(await app.evaluate(() => globalThis.desktopTestPrompts), []);
        assert.equal(round, 0);
        await page.getByRole('dialog').getByText('取消', { exact: true }).click();
        await page.waitForTimeout(650);
        console.log(
          'PASS: changing providers between display and authorization invalidates the picker',
        );
        return;
      }
      await grant.click();
      if (!requestMode) {
        await page.locator('.computer-chip').waitFor();
        await editor.fill('LimeComputerCheck');
        await page.waitForTimeout(350);
        await editor.press('Enter');
      }
      if (visual) {
        await page.waitForFunction(async () =>
          (await globalThis.limea.computerRequest({ kind: 'view' })).task?.events.some((e) =>
            e.includes('手动切到目标窗口'),
          ),
        );
        if (process.argv.includes('--grant-only')) {
          assert.ok(full);
          assert.deepEqual(await app.evaluate(() => globalThis.desktopTestPrompts), []);
          await page
            .locator('.computer-bar')
            .getByRole('button', { name: '停止', exact: true })
            .click();
          await page.waitForFunction(
            async () => !(await globalThis.limea.computerRequest({ kind: 'view' })).task,
          );
          await page.waitForTimeout(1000);
          await page.getByRole('button', { name: /^新建会话/ }).click();
          await page
            .getByText('工作会话就绪', { exact: true })
            .first()
            .waitFor({ state: 'hidden' });
          await page.waitForTimeout(500);
          assert.equal(round, 0);
          console.log(
            'PASS: one visual picker grant, zero native dialogs, stopped before changing foreground or sending input',
          );
          return;
        }
        console.log('waiting for fixture foreground');
        assert.ok(Number.isSafeInteger(pid));
        const probe = windowProbe();
        const target = probe.inspect(Number(id));
        assert.equal(target.pid, pid);
        if (!probe.foreground(target)) {
          // Let only our own verified fixture request focus while the test app is foreground.
          await app.evaluate(({ app, BrowserWindow }, child) => {
            if (!BrowserWindow.getFocusedWindow()) throw Error('Test app lost foreground');
            const req = process
              .getBuiltinModule('module')
              .createRequire(app.getAppPath() + '/package.json');
            const user = req('koffi').load('user32.dll');
            if (!user.func('int AllowSetForegroundWindow(uint32_t)')(child))
              throw Error('Fixture foreground handoff denied');
          }, pid);
          await writeFile(join(dir, 'focus.txt'), '');
        }
        await page.getByText('电脑任务完成', { exact: true }).first().waitFor({ timeout: 30000 });
        assert.deepEqual(
          await app.evaluate(() => globalThis.desktopTestPrompts),
          full ? [] : ['允许本轮电脑控制？'],
        );
        if (full) {
          assert.equal(await app.evaluate(() => globalThis.testF8), 0);
          for (const file of ['move.txt', 'key.txt'])
            assert.equal(await readFile(join(dir, file), 'utf8'), 'hit');
        } else assert.equal(await app.evaluate(() => globalThis.testOverlayCount), 2);
        assert.equal(await readFile(join(dir, 'click.txt'), 'utf8'), 'hit');
        await assertIndicators(false);
        assert.equal(round, endRound + 1);
        checkNoScreenshots(await page.evaluate(() => JSON.stringify(globalThis.testEvents)));
        const db = (await readdir(profile, { recursive: true })).find((p) =>
          p.endsWith('limea.sqlite'),
        );
        assert.ok(db);
        for (const suffix of ['', '-wal']) {
          const bytes = await readFile(join(profile, db + suffix)).catch(() => null);
          if (bytes) checkNoScreenshots(bytes);
        }
        assert.deepEqual(errors, []);
        console.log(
          full
            ? 'PASS: one task authorization, zero F8, real move, click, W and four distinct screenshots, release'
            : 'PASS: request, image projection, two nonactivating approval windows, physical canvas click, recapture, private release',
        );
        await page.waitForTimeout(1200);
        return;
      }
      await page
        .getByText('请核对目标应用中的结果，是否符合预期？', { exact: true })
        .first()
        .waitFor();
      if (full && (stopTask || downgrade)) {
        const active = await page.evaluate(
          async () => (await globalThis.limea.computerRequest({ kind: 'view' })).task,
        );
        assert.ok(active?.continuous);
        if (downgrade) {
          const updated = await page.evaluate(
            (sessionId) => globalThis.limea.setPermission({ sessionId, mode: 'request' }),
            active.sessionId,
          );
          assert.equal(updated.permissionMode, 'request');
        } else
          await page
            .locator('.computer-bar')
            .getByRole('button', { name: '停止', exact: true })
            .click();
        await page.waitForFunction(
          async () => !(await globalThis.limea.computerRequest({ kind: 'view' })).task,
        );
        await page.waitForTimeout(1000);
        const view = await page.evaluate(() => globalThis.limea.computerRequest({ kind: 'view' }));
        assert.ok(!view.task && !view.selection && !view.prompt && !view.pending);
        assert.deepEqual(await app.evaluate(() => globalThis.desktopTestPrompts), []);
        assert.equal(round, 3);
        assert.deepEqual(errors, []);
        console.log(
          downgrade
            ? 'PASS: full to request immediately revokes active control'
            : 'PASS: stop revokes active control and prevents further rounds',
        );
        return;
      }
      // 提问期间暂停：问题仍然有效，回答后保持暂停，由用户继续。
      await page.locator('.computer-bar').getByText('暂停并接管').click();
      await page.locator('textarea[id^="ask-custom-"]').fill('结果无误');
      await page.getByRole('button', { name: '提交', exact: true }).click();
      await page.waitForTimeout(1000);
      assert.equal(round, 3);
      await page.locator('.computer-bar').getByText('继续').click();
      await page.getByText('电脑任务完成', { exact: true }).first().waitFor({ timeout: 26000 });
      const prompts = await app.evaluate(() => globalThis.desktopTestPrompts);
      assert.deepEqual(
        prompts,
        full ? [] : ['允许本轮电脑控制？', '允许这一步操作？', '允许本轮电脑控制？'],
      );
      const events = await page.evaluate(() => JSON.stringify(globalThis.testEvents));
      assert.ok(!events.includes(secret));
      assert.ok(!events.includes('Lime fixture'));
      await page.waitForFunction(
        (expected) =>
          globalThis.testEvents.filter(
            (e) => e.type === 'message-stream' && e.status === 'complete',
          ).length >= expected,
        firstTurn ? 1 : 2,
      );
      await page.waitForTimeout(750);
      const db = (await readdir(profile, { recursive: true })).find((p) =>
        p.endsWith('limea.sqlite'),
      );
      assert.ok(db);
      for (const suffix of ['', '-wal']) {
        const data = await readFile(join(profile, db + suffix)).catch(() => null);
        if (data) {
          assert.ok(!data.includes(Buffer.from(secret)));
          assert.ok(!data.includes(Buffer.from('Lime fixture')));
        }
      }
      assert.equal(round, 5);
      assert.deepEqual(errors, []);
      console.log(
        'PASS: picker, gesture, authorization, tools, UIA, private streaming, pause/resume during Ask, release and final answer, native dialogs:',
        prompts.length,
      );
    },
    visual,
    visual,
    desktop,
  );
} catch (error) {
  if (page) {
    console.log(
      'test error',
      await page
        .evaluate(
          async () => (await globalThis.limea.computerRequest({ kind: 'view' })).task?.events,
        )
        .catch(() => []),
      errors,
      await app.evaluate(() => globalThis.desktopTestPrompts).catch(() => null),
    );
    console.log(
      await page
        .evaluate(() =>
          globalThis.testEvents
            ?.slice(-6)
            .map((e) => [e.type, e.status, e.code, e.errorCode, e.message?.errorCode]),
        )
        .catch(() => []),
    );
  }
  throw error;
} finally {
  hold.resolve();
  if (desktop && page)
    await page.evaluate(() => globalThis.limea.computerRequest({ kind: 'stop' })).catch(() => {});
  await app?.close();
  const [exitCode] = applicationExit ? await applicationExit : [0];
  console.log('exit', exitCode);
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  assert.equal(exitCode, 0, 'Electron must shut down cleanly');
}
