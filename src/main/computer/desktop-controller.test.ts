import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import {
  canSelectComputerWindow,
  computerStartMode,
  desktopRequest,
  desktopSchemas,
  computerSchemas,
  type ComputerTool,
} from '../../shared/contracts/computer-use.ts';
import { ACCENT_COLORS } from '../../shared/contracts/appearance.ts';
import { glowAccent, glowShape, glowSlice, glowWindowBounds } from './glow.ts';
import { createDesktopController } from './desktop-controller.ts';
import { isMasked, obscure, scaleDesktop, type DesktopFrame } from './desktop-frame.ts';
import { desktopPoint, dispatchGroup, inputGroup } from './desktop-input.ts';
import { pointerLayout, pointerSize, type PointerMark } from './pointer.ts';
import type { WindowTarget } from './windows.ts';

test('旧设置默认保留启动确认、隐藏范围选择，免确认只在启用的完全访问桌面生效', () => {
  const original = {
    kind: 'settings',
    enabled: true,
    shortcut: 'Ctrl+Alt+Shift+F10',
    screenshots: true,
    actions: false,
  };
  const prefs = desktopRequest.parse(original);
  assert.equal(prefs.kind, 'settings');
  assert.deepEqual(prefs, { ...original, confirmBeforeControl: true, allowWindowSelection: false });
  assert.equal(computerStartMode(prefs, true, true).kind, 'confirm');
  assert.equal(computerStartMode({ ...prefs, enabled: false }, true, true).kind, 'confirm');
  assert.equal(computerStartMode(prefs, true, false).kind, 'unavailable');
  assert.equal(computerStartMode(prefs, false, true).kind, 'unavailable');
  const picker = { ...prefs, allowWindowSelection: true };
  assert.ok(canSelectComputerWindow(picker));
  assert.equal(computerStartMode(picker, true, true).kind, 'confirm');
  assert.equal(computerStartMode(picker, false, true).kind, 'window');
  assert.equal(computerStartMode(picker, true, false).kind, 'window');
  for (const choice of [prefs, picker]) {
    const direct = { ...choice, confirmBeforeControl: false };
    assert.equal(canSelectComputerWindow(direct), false);
    assert.equal(computerStartMode(direct, true, true).kind, 'direct');
    assert.equal(computerStartMode(direct, false, true).kind, 'unavailable');
    assert.equal(computerStartMode(direct, true, false).kind, 'unavailable');
    assert.equal(computerStartMode({ ...direct, enabled: false }, true, true).kind, 'unavailable');
  }
});

test('预选桌面只能传会话，不能从渲染端指定权限、连接或授权来源', () => {
  const input = { kind: 'prepare-desktop', sessionId: 's' };
  assert.deepEqual(desktopRequest.parse(input), input);
  for (const patch of [
    { sessionId: '' },
    { permissionMode: 'full' },
    { actions: true },
    { desktop: true },
    { grant: { source: 'settings', route: 'local' } },
    { route: 'local' },
  ])
    assert.equal(desktopRequest.safeParse({ ...input, ...patch }).success, false);
});

const first: WindowTarget = {
  id: 12,
  pid: 30,
  start: '13',
  title: 'fixture',
  label: 'fixture',
  exe: 'test.exe',
  dpi: 96,
  geometry: '',
};
const other = { ...first, id: 13, title: 'peer', label: 'peer' };
const bind = {
  kind: 'bind',
  sessionId: 's',
  runId: 'r',
  workspaceId: 'w',
  requestKey: 'q',
  route: 'local',
  ticket: 'grant',
  vision: true,
  permissionMode: 'full',
} as const;
const selection = {
  desktop: true,
  sessionId: 's',
  ticket: 'grant',
  grant: { source: 'picker', route: 'local' },
  layout: 'layout',
  screenshots: true,
  visual: true,
  actions: true,
  expires: Date.now() + 60000,
} as const;
const frame: DesktopFrame = {
  at: 0,
  data: { id: randomUUID(), text: '', image: { width: 1600, height: 600, data: '' } },
  windows: [first, other],
  bounds: { x: -1600, y: -800, width: 3200, height: 1200 },
  foreground: 12,
  focus: 12,
  masks: [],
};
type Params = Parameters<typeof createDesktopController>;
async function fixture() {
  const png = await sharp({
    create: { width: 120, height: 96, channels: 3, background: '#ffe041' },
  })
    .png()
    .toBuffer();
  const state = {
    layout: 'layout',
    live: true,
    ready: true,
    route: true,
    normal: true,
    foreground: first,
    windows: [first, other],
    sample: 0,
    calls: 0,
    bars: 0,
    opens: 0,
    stops: 0,
    brokerStops: 0,
    commits: 0,
    tick: 1,
    masked: false,
    blocked: false,
    failed: false,
    onSample: () => {},
    onRoute: () => {},
    end: other,
    deliver: true,
    gameVerified: true,
    paused: false,
    revealed: [] as boolean[],
  };
  const options: Params[0] = {
    open: async () => ({
      ready: async () => {},
      dispose: async () => {
        state.stops++;
      },
      done: new Promise(() => {}),
    }),
    probe: {
      normalDesktop: () => state.normal,
      inputTick: () => state.tick,
      idle: () => true,
      held: () => false,
      guard: () => {},
      atPoint: (x) => (state.blocked ? undefined : x > 60 ? state.end : state.foreground),
      activeInput: () => ({ target: state.foreground, focused: state.foreground.id }),
      foregroundId: () => state.foreground.id,
      activate: (t) => {
        state.foreground = t;
        state.tick++;
        return true;
      },
    },
    capture: async () => {
      state.sample++;
      state.onSample();
      return {
        ...frame,
        at: Date.now(),
        foreground: state.foreground.id,
        focus: state.foreground.id,
        windows: [...state.windows],
        bounds: { x: 0, y: 0, width: 120, height: 96 },
        masks: state.masked ? [{ x: 0, y: 0, width: 15, height: 15 }] : [],
        data: {
          id: randomUUID(),
          text: 'private',
          image: { width: 120, height: 96, data: png.toString('base64') },
        },
      };
    },
    input: () => {
      state.calls++;
      state.tick++;
      if (!state.deliver) throw Error('partial');
      return true;
    },
    bar: () => {
      state.bars++;
      return {
        show: async () => {},
        live: () => state.live,
        dispose: () => {
          state.live = false;
        },
        pause: (v) => {
          state.paused = v;
        },
        reveal: (v) => {
          state.revealed.push(v);
        },
      };
    },
    layout: () => state.layout,
    writable: () => state.ready,
    sameRoute: async () => {
      state.onRoute();
      return state.route;
    },
    verifyGame: async () => state.gameVerified,
    openGame: async (_, signal) => {
      state.opens++;
      signal.addEventListener('abort', () => {
        state.brokerStops++;
      });
      return {
        prepare: async () => {
          if (state.failed) throw Error('closed');
          return state.tick;
        },
        commit: async (before) => {
          before();
          state.commits++;
          state.tick++;
        },
      };
    },
    invalidate: () => {},
  };
  const controller = createDesktopController(options, bind, selection);
  const call = (
    input: unknown,
    name: ComputerTool = 'ComputerAct',
    epoch = 1,
    executionId: string = randomUUID(),
  ) => controller.request({ kind: 'tool', runId: 'r', name, input, epoch, executionId });
  return { controller, state, call, options };
}
test('仅真实的本轮完全访问、模型与显示器授权可开启整个桌面', async () => {
  const { options, state } = await fixture();
  let glows = 0;
  options.glow = () => glows++;
  for (const patch of [
    { permissionMode: 'auto' as const },
    { permissionMode: 'request' as const },
    { vision: false },
    { ticket: 'wrong' },
    { route: 'else' },
  ]) {
    await assert.rejects(
      createDesktopController(options, { ...bind, ...patch }, selection).start(),
    );
  }
  for (const patch of [
    { grant: { source: 'picker' as const, route: '' } },
    { grant: { source: 'settings' as const, route: 'different' } },
    { actions: false },
    { screenshots: false },
    { visual: false },
    { layout: 'changed' },
  ])
    await assert.rejects(
      createDesktopController(options, bind, { ...selection, ...patch }).start(),
    );
  assert.equal(state.sample + state.bars, 0);
  assert.equal(glows, 0);
  assert.ok(
    !computerSchemas.ComputerAct.safeParse({
      action: 'invoke',
      ref: 'w1',
      observationId: randomUUID(),
    }).success,
  );
});
test('首图随授权返回，切窗不暂停，旧观察与重复执行 ID 均不派发，结束后释放', async () => {
  const { controller: c, state: s, call } = await fixture();
  const a = await c.start();
  assert.ok(a.desktop && a.observation?.image);
  const b = await call({ action: 'invoke', ref: 'w2', observationId: a.observation.id });
  assert.equal(s.foreground.id, other.id);
  assert.equal(b.result.outcome, 'responded');
  assert.ok(b.observation && b.observation.id !== a.observation.id);
  const stale = await call({ action: 'pressKey', key: 'w', observationId: a.observation.id });
  assert.equal(stale.result.outcome, 'not-sent');
  const key = { action: 'pressKey', key: 'w', observationId: stale.observation!.id };
  assert.equal((await call(key, 'ComputerAct', 1, 'write')).result.outcome, 'responded');
  await call(key, 'ComputerAct', 1, 'write');
  assert.equal(s.calls, 1);
  await call({ action: 'release' }, 'ComputerControl');
  assert.ok(c.closed() && !c.task.image && !s.live);
  assert.equal(s.stops, 1);
  await assert.rejects(call({}, 'ComputerScreenshot'));
});
test('本机接管丢弃旧动作，等待继续可取消，停止后无新截图', async () => {
  const { controller: c, state: s, call } = await fixture();
  const a = await c.start();
  s.tick++;
  c.monitor();
  assert.ok(s.paused && c.task.paused && !c.task.image);
  const gate = c.request({ kind: 'gate', runId: 'r' });
  await c.resume();
  assert.equal((await gate).epoch, 2);
  assert.equal(
    (await call({ action: 'click', x: 1, y: 1, observationId: a.observation!.id })).result.outcome,
    'not-sent',
  );
  const wait = call({ timeoutMs: 8000 }, 'ComputerWait', 2);
  await new Promise((r) => setTimeout(r, 15));
  c.stop(true);
  assert.equal((await wait).result.outcome, 'not-sent');
  assert.equal(s.calls, 0);
  assert.equal(s.sample, 1);
});
test('等待回应时露出主窗且不按接管处理，回应后自动恢复', async () => {
  const { controller: c, state: s, call } = await fixture();
  await c.start();
  await c.request({ kind: 'suspend', runId: 'r' });
  s.tick++;
  c.monitor();
  assert.ok(!c.task.paused && !c.task.image);
  assert.equal((await call({}, 'ComputerScreenshot')).result.outcome, 'not-sent');
  const gate = c.request({ kind: 'gate', runId: 'r' });
  await c.request({ kind: 'unsuspend', runId: 'r' });
  assert.equal((await gate).epoch, 1);
  assert.deepEqual(s.revealed, [true, false]);
  assert.equal((await call({}, 'ComputerScreenshot')).result.outcome, 'observed');
  c.stop(false);
});
test('走气泡时主窗保持收起，转回主窗后回应完再收起，停止触发结束信号', async () => {
  const { controller: c, state: s } = await fixture();
  await c.start();
  await c.request({ kind: 'suspend', runId: 'r', bubble: true });
  await c.request({ kind: 'unsuspend', runId: 'r' });
  assert.deepEqual(s.revealed, []);
  await c.request({ kind: 'reveal', runId: 'r' });
  assert.deepEqual(s.revealed, []);
  await c.request({ kind: 'suspend', runId: 'r', bubble: true });
  await c.request({ kind: 'reveal', runId: 'r' });
  await c.request({ kind: 'unsuspend', runId: 'r' });
  assert.deepEqual(s.revealed, [true, false]);
  c.pause();
  assert.ok(!c.ended.aborted);
  c.stop(true);
  assert.ok(c.ended.aborted);
});
test('等待回应期间的暂停在回应后保持，由用户继续', async () => {
  const { controller: c, state: s } = await fixture();
  await c.start();
  await c.request({ kind: 'suspend', runId: 'r' });
  c.pause();
  await c.resume();
  assert.ok(c.task.paused);
  await c.request({ kind: 'unsuspend', runId: 'r' });
  assert.ok(c.task.paused && !c.closed());
  assert.deepEqual(s.revealed, [true]);
  await c.resume();
  assert.ok(!c.task.paused);
  assert.deepEqual(s.revealed, [true, false]);
  c.stop(false);
});
test('悬浮条丢失、显示器或模型变更、锁屏、急停失效都终止控制', async () => {
  for (const patch of [
    { live: false },
    { layout: 'new' },
    { normal: false },
    { ready: false },
    { route: false },
  ]) {
    const { controller: c, state: s, call } = await fixture();
    await c.start();
    Object.assign(s, patch);
    await call({}, 'ComputerScreenshot').catch(() => {});
    assert.ok(c.closed() && !s.live && !c.task.image);
    assert.equal(s.sample, 1);
  }
});
test('遮蔽区域、自身或遮挡目标、拖放终点变化不能误派发', async () => {
  for (const kind of ['covered', 'self', 'drop']) {
    const { state: s, controller: c, call } = await fixture();
    s.masked = kind === 'covered';
    s.blocked = kind === 'self';
    const a = await c.start();
    let routes = 0;
    if (kind === 'drop')
      s.onRoute = () => {
        if (++routes === 2) s.end = { ...other, start: 'new' };
      };
    const r = await call({
      action: 'mouseMove',
      x: 8,
      y: 9,
      endX: 91,
      endY: 68,
      observationId: a.observation!.id,
    });
    assert.equal(r.result.outcome, 'not-sent');
    assert.equal(s.calls, 0);
    c.stop(false);
  }
});
test('控制光晕跟随六种预设和自定义重点色，手账切换不丢色', () => {
  for (const { id, primary } of ACCENT_COLORS) {
    assert.equal(
      glowAccent({ colorScheme: 'dark', accentColorId: id, customAccentColor: '#ffffff' }),
      primary,
    );
  }
  for (const colorScheme of ['dark', 'light', 'scrapbook'] as const) {
    assert.equal(
      glowAccent({ colorScheme, accentColorId: 'custom', customAccentColor: '#71B9e0' }),
      '#71B9e0',
    );
    assert.equal(
      glowAccent({ colorScheme, accentColorId: 'custom', customAccentColor: 'red;opacity:0' }),
      '#adeb78',
    );
  }
});

test('单窗光晕只在窗口处于前台且仍通过原操作校验时显示', () => {
  const rect = { x: 200, y: 150, width: 640, height: 480 };
  let foreground = false,
    valid = true,
    reads = 0;
  const probe = {
    foreground: () => foreground,
    verify: (target: WindowTarget) => {
      if (!valid || target !== first) throw Error('窗口、权限或位置已改变');
    },
    frameBounds: () => {
      reads++;
      return rect;
    },
  };
  assert.equal(glowWindowBounds(first, probe), undefined);
  foreground = true;
  valid = false;
  assert.equal(glowWindowBounds(first, probe), undefined);
  assert.equal(reads, 0);
  valid = true;
  assert.deepEqual(glowWindowBounds(first, probe), rect);
});
test('跨屏光晕仅保留自然外边，原生窗口的中心不参与命中', () => {
  const a = { x: -1920, y: -120, width: 1920, height: 1080 };
  const b = { x: 0, y: 0, width: 2560, height: 1440 };
  const window = { x: -620, y: 100, width: 1510, height: 550 };
  const left = glowSlice(a, window)!,
    right = glowSlice(b, window)!;
  assert.deepEqual(left.rect, { x: -620, y: 100, width: 620, height: 550 });
  assert.deepEqual(right.rect, { x: 0, y: 100, width: 890, height: 550 });
  assert.ok(!left.edges.right && !right.edges.left);
  assert.equal(glowSlice(a, b), undefined);
  const inside = (x: number, y: number, r: typeof a) =>
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
  for (const part of [left, right, glowSlice(b, b)!]) {
    const { bands } = glowShape(part.rect, part.edges);
    assert.ok(bands.every((r) => !inside(part.rect.width / 2, part.rect.height / 2, r)));
    assert.ok(bands.some((r) => inside(50, 0, r)));
    assert.equal(
      bands.some((r) => inside(0, 100, r)),
      part.edges.left,
    );
    assert.equal(
      bands.some((r) => inside(part.rect.width - 1, 100, r)),
      part.edges.right,
    );
  }
});

test('桌面光晕随实际授权、暂停、恢复和释放生效，展示失败不打断控制', async () => {
  const { controller: c, options, call } = await fixture();
  const active: AbortSignal[] = [];
  const scopes: unknown[] = [];
  options.glow = (signal, target) => {
    active.push(signal);
    scopes.push(target);
    throw Error('unavailable');
  };
  await c.start();
  assert.ok(!active[0]!.aborted);
  c.pause();
  assert.ok(active[0]!.aborted);
  await c.resume();
  assert.ok(!active[1]!.aborted);
  assert.deepEqual(scopes, ['desktop', 'desktop']);
  await call({ action: 'release' }, 'ComputerControl', 2);
  assert.ok(active[1]!.aborted);
});

test('指针在负坐标副屏和四角翻转，始终对准原落点', () => {
  const bounds = { x: -1920, y: -480, width: 1920, height: 1080 };
  for (const x of [-1920, -1024, -1]) {
    for (const y of [-480, 0, 599]) {
      const layout = pointerLayout({ x, y }, bounds);
      assert.equal(layout.x + layout.anchor.x, x);
      assert.equal(layout.y + layout.anchor.y, y);
      assert.ok(layout.x >= -1920 && layout.x + pointerSize.width <= 0);
      assert.ok(layout.y >= -480 && layout.y + pointerSize.height <= 600);
      assert.equal(layout.leftwards, x === -1);
      assert.equal(layout.below, y === -480);
    }
  }
});

test('桌面指针只呈现成功派发的动作，接管、恢复和结束同步更换或撤回', async () => {
  const { controller: c, state: s, call, options } = await fixture();
  const marks: (PointerMark | 'ready')[] = [];
  const signals: AbortSignal[] = [];
  options.pointer = (mark, signal) => {
    marks.push(mark);
    signals.push(signal);
  };
  const a = await c.start();
  const click = (observationId: string) => call({ action: 'click', x: 9, y: 9, observationId });
  const hit = await click(a.observation!.id);
  const stale = await click(a.observation!.id);
  s.masked = true;
  const masked = await click(stale.observation!.id);
  s.masked = false;
  assert.equal(hit.result.outcome, 'responded');
  assert.equal(stale.result.outcome, 'not-sent');
  assert.equal(masked.result.outcome, 'not-sent');
  const drag = await call({
    action: 'mouseMove',
    x: 20,
    y: 21,
    endX: 30,
    endY: 33,
    observationId: masked.observation!.id,
  });
  const wheel = await call({
    action: 'scroll',
    x: 28,
    y: 30,
    lines: -2,
    observationId: drag.observation!.id,
  });
  options.input = () => false;
  const blocked = await click(wheel.observation!.id);
  assert.equal(blocked.result.outcome, 'not-sent');
  assert.deepEqual(marks, [
    'ready',
    { gesture: 'click', point: { x: 9, y: 9 } },
    { gesture: 'drag', point: { x: 30, y: 33 } },
    { gesture: 'up', point: { x: 28, y: 30 } },
  ]);
  assert.ok(signals.every((value) => value === signals[0] && !value.aborted));
  s.tick++;
  c.monitor();
  assert.ok(signals[0]!.aborted);
  await c.resume();
  assert.equal(marks.at(-1), 'ready');
  assert.ok(!signals.at(-1)!.aborted);
  await call({ action: 'release' }, 'ComputerControl', 2);
  assert.ok(signals.at(-1)!.aborted);
});

test('绘制指针失败不改变派发结果，也不会重放输入', async () => {
  const { controller: c, state: s, call, options } = await fixture();
  options.pointer = () => {
    throw Error('window failed');
  };
  const a = await c.start();
  const action = { action: 'click', x: 18, y: 20, observationId: a.observation!.id };
  assert.equal((await call(action)).result.outcome, 'responded');
  assert.equal((await call(action)).result.outcome, 'not-sent');
  assert.equal(s.calls, 1);
  c.stop(true);
});

test('签名游戏仅首次输入启动助手，授权后重采，不重放旧点，断开后重建', async () => {
  const { state: s, controller: c, call, options } = await fixture();
  const marks: (PointerMark | 'ready')[] = [];
  options.pointer = (mark) => marks.push(mark);
  s.foreground = { ...first, game: true };
  const a = await c.start();
  assert.equal(s.opens, 0);
  const click = (observationId: string) =>
    call({ action: 'click', x: 10, y: 9, count: 1, button: 'left', observationId });
  s.gameVerified = false;
  const verify = await click(a.observation!.id);
  assert.equal(s.opens, 0);
  s.gameVerified = true;
  const ready = await click(verify.observation!.id);
  assert.equal(ready.result.outcome, 'not-sent');
  assert.equal(s.opens, 1);
  assert.equal(s.commits, 0);
  const next = await click(ready.observation!.id);
  assert.equal(next.result.outcome, 'responded');
  assert.equal(s.commits, 1);
  assert.equal(s.opens, 1);
  s.failed = true;
  const lost = await click(next.observation!.id);
  assert.equal(s.brokerStops, 1);
  assert.equal(lost.result.outcome, 'not-sent');
  await click(lost.observation!.id);
  assert.equal(s.opens, 2);
  assert.equal(s.calls, 0);
  c.stop(true);
  assert.equal(s.brokerStops, 2);
  assert.deepEqual(marks, ['ready', { gesture: 'click', point: { x: 10, y: 9 } }]);
});
test('多屏缩放覆盖负坐标、遮挡区域与部分输入的补抬', () => {
  assert.deepEqual(scaleDesktop(frame.bounds), { width: 1600, height: 600 });
  assert.deepEqual(desktopPoint(frame, 0, 0), { x: -1599, y: -799 });
  assert.deepEqual(desktopPoint(frame, 1599, 599), { x: 1599, y: 399 });
  const rgb = Buffer.alloc(1600 * 600 * 3);
  const masks = obscure(rgb, frame.bounds, [{ x: -1600, y: -800, width: 30, height: 20 }]);
  assert.ok(isMasked({ ...frame, masks }, { x: 1, y: 2 }) && rgb[0] === 36);
  assert.equal(rgb.at(-1), 0);
  const id = randomUUID();
  const parse = (action: unknown) => desktopSchemas.ComputerAct.parse(action);
  const group = inputGroup(parse({ action: 'pressKey', key: 'ctrl+a', observationId: id }), frame);
  const sent: Buffer[] = [];
  assert.throws(
    () =>
      dispatchGroup(group, (bytes) => {
        sent.push(bytes);
        return 1;
      }),
    /部分/,
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.readUInt16LE(8), 17);
  assert.equal(sent[1]!.readUInt32LE(12), 2);
  assert.throws(() =>
    parse({ action: 'pressKey', key: 'ctrl+alt+shift+escape', observationId: id }),
  );
  assert.equal(
    inputGroup(parse({ action: 'setValue', text: '测试', observationId: id }), frame).length,
    4,
  );
  assert.equal(
    inputGroup(
      parse({ action: 'click', x: 22, y: 3, button: 'right', count: 2, observationId: id }),
      frame,
    ).length,
    5,
  );
  assert.equal(
    inputGroup(
      parse({ action: 'scroll', x: 22, y: 3, lines: 4, observationId: id }),
      frame,
    )[1]!.record.readInt32LE(16),
    -480,
  );
});
test('首图期间发生鼠标移动只发送稳定后的新图，启动授权不重复', async () => {
  const { state: s, controller: c } = await fixture();
  s.onSample = () => {
    if (s.sample === 1) s.tick++;
  };
  const start = await c.start();
  assert.ok(start.observation?.image && !c.closed());
  assert.equal(s.sample, 2);
  assert.equal(s.bars, 1);
  c.stop(false);
});
test('部分输入返回未知，立即结束且不自动重试', async () => {
  const { state: s, controller: c, call } = await fixture();
  const a = await c.start();
  s.deliver = false;
  const result = await call({ action: 'pressKey', key: 'w', observationId: a.observation!.id });
  assert.equal(result.result.outcome, 'unknown');
  assert.ok(c.closed());
  assert.equal(s.calls, 1);
});
