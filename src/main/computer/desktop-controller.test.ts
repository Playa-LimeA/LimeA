import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import {
  desktopSchemas,
  computerSchemas,
  type ComputerTool,
} from '../../shared/contracts/computer-use.ts';
import { createDesktopController } from './desktop-controller.ts';
import { isMasked, obscure, scaleDesktop, type DesktopFrame } from './desktop-frame.ts';
import { desktopPoint, dispatchGroup, inputGroup } from './desktop-input.ts';
import type { WindowTarget } from './windows.ts';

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
  pickerGrant: 'local',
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
    { pickerGrant: '' },
    { actions: false },
    { screenshots: false },
    { visual: false },
    { layout: 'changed' },
  ])
    await assert.rejects(
      createDesktopController(options, bind, { ...selection, ...patch }).start(),
    );
  assert.equal(state.sample + state.bars, 0);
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
test('签名游戏仅首次输入启动助手，授权后重采，不重放旧点，断开后重建', async () => {
  const { state: s, controller: c, call } = await fixture();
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
