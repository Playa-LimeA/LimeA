import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createController } from './controller.ts';
import {
  computerSchemas,
  desktopRequest,
  type ComputerTool,
} from '../../shared/contracts/computer-use.ts';
import { observation, parseControls, pointFor, prepareAction } from './observation.ts';
import type { PointerMark } from './pointer.ts';
import type { Native, NativeWindow } from './native.ts';

const target = {
  id: 11,
  pid: 71,
  title: 'Fixture',
  exe: 'fixture.exe',
  label: 'Fixture',
  dpi: 96,
  start: '3',
  geometry: 'sample',
};
const tree =
  '- [1/12] Button "Run" patterns=["Invoke"] bounds=[3,10,100,25]\n- [1/15] Edit focused valueWritable=true "Notes" = "" patterns=["Value"] bounds=[0,60,100,24]';
const state = {
  tree,
  snapshotId: 'a',
  windowId: '11',
  appHandle: 'h',
  windows: [],
  focusedWindowId: '11',
  truncated: false,
};
const selection = {
  target,
  sessionId: 's',
  ticket: 'once',
  actions: true,
  screenshots: false,
  expires: Date.now() + 60000,
};
async function fixture(
  screenshots = false,
  visual = false,
  game = false,
  permissionMode: PermissionMode = 'auto',
  write = true,
  pickerGrant?: string,
) {
  const ctx = {
    expired: false,
    prepares: 0,
    commits: 0,
    exits: 0,
    switchDuringRead: false,
    approvals: 0,
    actions: 0,
    frames: 0,
    invalidChild: false,
    foreground: true,
    held: false,
    obscured: false,
    tick: 1,
    preflight: () => {},
    prepare: () => {},
    ready: async (): Promise<void> => {},
    readHook: () => {},
    details: [] as string[],
    methods: [] as string[],
    armed: [] as boolean[],
    glows: [] as { signal: AbortSignal; id?: number }[],
    marks: [] as (PointerMark | 'ready')[],
    marker: [] as (number | undefined)[],
    confirm: () => {},
    frame: undefined as Awaited<ReturnType<NativeWindow['screenshot']>> | undefined,
    tree,
    alive: true,
    beforeApproval: () => {},
    onDispatch: () => {},
    approve: true,
    broken: false,
    route: true,
    disposals: 0,
  };
  const nativeWin: NativeWindow = {
    async read() {
      ctx.readHook();
      if (ctx.switchDuringRead) ctx.route = false;
      return { ...state, tree: ctx.tree };
    },
    async screenshot() {
      ctx.frames++;
      if (ctx.frame) return ctx.frame;
      throw Error('not allowed');
    },
    async system(_method, _args, _signal, check) {
      ctx.preflight();
      check();
      ctx.methods.push(_method);
      ctx.actions++;
      ctx.onDispatch();
    },
    async act(method, args) {
      ctx.actions++;
      ctx.onDispatch();
      if (ctx.broken) throw Error('no response');
      if (method === 'setValue') ctx.tree = tree.replace('= ""', '= "' + String(args.value) + '"');
      return null;
    },
  };
  const native: Native = {
    ready: () => ctx.ready(),
    async bind() {
      return nativeWin;
    },
    done: new Promise(() => {}),
    async dispose() {
      ctx.disposals++;
    },
  };
  const controller = createController(
    {
      glow: (signal, window) =>
        ctx.glows.push({ signal, ...(window && window !== 'desktop' ? { id: window.id } : {}) }),
      pointer: (mark) => ctx.marks.push(mark),
      stopShortcut: 'Ctrl+Alt+Shift+Escape',
      probe: {
        verify() {
          if (!ctx.alive) throw Error('gone');
        },
        foreground: () => ctx.foreground,
        guard() {
          if (!ctx.foreground || ctx.obscured) throw Error('not a match');
        },
        held: () => ctx.held,
        pointer: () => '',
        inputTick: () => ctx.tick,
        validateFrame() {},
        scroll() {
          if (ctx.invalidChild) throw Error('invalid child');
          ctx.actions++;
          ctx.onDispatch();
        },
        list: () => [],
        inspect: () => target,
        idle: () => true,
      },
      confirm: async (_d, _p, _t, _s, approve) => {
        ctx.confirm();
        return approve ? approve() : ctx.tick;
      },
      openGame: async (_t, signal, continuous) => {
        ctx.armed.push(continuous);
        signal.addEventListener('abort', () => ctx.exits++);
        return {
          async prepare(_plan, marker) {
            ctx.marker.push(marker);
            ctx.prepare();
            ctx.prepares++;
            return ctx.tick;
          },
          async commit(beforeInput) {
            if (ctx.expired) throw Error('expired');
            beforeInput();
            ctx.commits++;
            if (ctx.broken) throw Error('lost');
          },
        };
      },
      open: async () => native,
      async ask(_message, detail) {
        ctx.details.push(detail);
        ctx.approvals++;
        ctx.beforeApproval();
        return ctx.approve;
      },
      available: () => true,
      writable: () => true,
      sameRoute: async () => ctx.route,
      invalidate() {},
    },
    {
      kind: 'bind',
      runId: 'r',
      sessionId: 's',
      workspaceId: 'w',
      requestKey: 'q',
      ticket: 'once',
      vision: true,
      permissionMode,
      route: 'local',
    },
    {
      ...selection,
      actions: write,
      target: { ...target, game },
      screenshots,
      visual,
      ...(pickerGrant ? { pickerGrant } : {}),
    },
  );
  await controller.start();
  const call = (
    name: ComputerTool,
    input: unknown,
    epoch = 1,
    executionId: string = randomUUID(),
  ) => controller.request({ runId: 'r', kind: 'tool', name, input, epoch, executionId });
  const read = async () => {
    const result = await call('ComputerRead', {});
    assert.ok(result.observation);
    return { action: 'setValue', ref: 'e2', text: '更新', observationId: result.observation.id };
  };
  return { controller, ctx, call, read };
}
test('等待回应不按接管处理，也不计空闲超时', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { controller: c, ctx, call, read } = await fixture(false, false, false, 'full');
  await read();
  await c.request({ kind: 'suspend', runId: 'r' });
  ctx.tick++;
  c.monitor();
  c.pause('主窗口已最小化', true);
  t.mock.timers.tick(400000);
  assert.ok(!c.task.paused && !c.expired());
  await c.request({ kind: 'unsuspend', runId: 'r' });
  assert.ok(!c.task.paused && !c.closed());
  assert.ok((await call('ComputerRead', {})).observation);
  await c.request({ kind: 'busy', runId: 'r' });
  t.mock.timers.tick(400000);
  assert.ok(!c.expired());
  await c.request({ kind: 'idle', runId: 'r' });
  t.mock.timers.tick(400000);
  assert.ok(c.expired());
  c.stop(false);
});
test('回应后目标迟迟不在前台只转为暂停，不取消本轮', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { controller: c, ctx } = await fixture(true, true, false, 'full');
  await c.request({ kind: 'suspend', runId: 'r' });
  ctx.foreground = false;
  const resumed = c.request({ kind: 'unsuspend', runId: 'r' });
  t.mock.timers.tick(46000);
  await resumed;
  assert.ok(c.task.paused && !c.closed());
  c.stop(false);
});
test('电脑控制拒绝任意方法、路径、混合定位、越界和敏感窗口', async () => {
  const observationId = randomUUID();
  for (const input of [
    { action: 'exec', script: 'run' },
    { action: 'click', x: 1, y: 2, ref: 'e1' },
    { action: 'scroll', x: 1, y: 1, lines: 12 },
    { action: 'setValue', ref: 'e2', text: '\n' },
    { action: 'pressKey', ref: 'e1', key: 'Ctrl+R' },
    { action: 'invoke', ref: 'e1', windowId: 'other' },
  ])
    assert.equal(computerSchemas.ComputerAct.safeParse({ observationId, ...input }).success, false);
  assert.throws(() => parseControls(tree + ' 密码'));
  assert.throws(() => parseControls(tree + ' isPassword=true'));
  assert.equal(parseControls(tree.replace('focused ', 'offscreen=true ')).length, 1);
  assert.equal(parseControls(tree.replace('focused ', 'offscreen ')).length, 1);
  assert.equal(parseControls(tree.replace('focused ', 'disabled ')).length, 1);
  assert.deepEqual(pointFor(49, 49, 50, 50, 100, 100), { x: 99, y: 99 });
  assert.throws(() => pointFor(50, 1, 50, 20, 100, 40));
  const s = await observation(state);
  assert.equal(
    prepareAction({ action: 'setValue', observationId: s.data.id, ref: 'e2', text: 'note' }, s)
      .automatic,
    false,
  );
  assert.equal(
    prepareAction({ action: 'pressKey', key: 'left', observationId: s.data.id, ref: 'e2' }, s).args
      .key,
    'left',
  );
  assert.throws(() =>
    prepareAction({ action: 'pressKey', key: 'left', observationId: s.data.id, ref: 'e1' }, s),
  );
  const dangerous = await observation({ ...state, tree: tree.replace('Run', '支付') }).catch(
    () => null,
  );
  assert.equal(dangerous, null);
  const submit = await observation({ ...state, tree: tree.replace('Run', '保存') });
  assert.throws(() =>
    prepareAction({ action: 'invoke', observationId: submit.data.id, ref: 'e1' }, submit),
  );
  const blank = await sharp({
    create: { width: 120, height: 100, channels: 3, background: 'black' },
  })
    .png()
    .toBuffer();
  await assert.rejects(
    observation(state, {
      mimeType: 'image/png',
      coordinateSpace: 'window-pixels',
      pixelWidth: 120,
      pixelHeight: 100,
      windowId: '11',
      bounds: { x: 0, y: 0, width: 120, height: 100 },
      data: blank.toString('base64'),
    }),
  );
});
test('只读授权禁止画面，拒绝写入后本轮不得换参数重试', async () => {
  const { controller, ctx, call, read } = await fixture();
  assert.equal((await call('ComputerScreenshot', {})).result.outcome, 'not-sent');
  assert.equal(ctx.frames, 0);
  const input = await read();
  ctx.approve = false;
  assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent');
  assert.equal((await call('ComputerAct', await read())).result.outcome, 'not-sent');
  assert.equal(ctx.actions, 0);
  assert.equal(ctx.approvals, 2);
  controller.stop(false);
});
test('暂停废弃旧观察，等待恢复后重新绑定，停止即释放', async () => {
  const { controller, ctx, call, read } = await fixture();
  const input = await read();
  controller.pause();
  assert.equal(controller.task.summary, undefined);
  assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent');
  const gate = controller.request({ kind: 'gate', runId: 'r' });
  await controller.resume({ ...selection, target: { ...target, label: 'Other' } });
  assert.equal(controller.task.label, 'Other');
  assert.equal((await gate).epoch, 2);
  assert.equal((await call('ComputerAct', input, 2)).result.outcome, 'not-sent');
  assert.equal(ctx.actions, 0);
  controller.stop(true);
  controller.stop(false);
  assert.equal(ctx.disposals, 1);
  await assert.rejects(call('ComputerRead', {}));
});
test('发送前复核窗口、控件与模型路由，变化均不操作', async () => {
  for (const reason of ['window', 'state', 'route']) {
    const { controller, ctx, call, read } = await fixture();
    const input = await read();
    if (reason === 'window') ctx.alive = false;
    else if (reason === 'route') ctx.switchDuringRead = true;
    else ctx.tree = tree.replace('Notes', 'Altered');
    assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent');
    assert.equal(ctx.actions, 0);
    controller.stop(false);
  }
});
test('单次执行、写后回读及断连结果未知', async () => {
  for (const broken of [false, true]) {
    const { controller, ctx, call, read } = await fixture();
    ctx.broken = broken;
    const input = await read();
    const result = await call('ComputerAct', input, 1, 'unique');
    assert.equal(ctx.actions, 1);
    assert.equal(result.result.outcome, broken ? 'unknown' : 'responded');
    if (broken) {
      assert.ok(controller.closed());
      await assert.rejects(call('ComputerAct', input));
    } else {
      assert.ok(result.observation?.text.includes('更新'));
      assert.equal((await call('ComputerAct', input, 1, 'unique')).result.outcome, 'not-sent');
    }
    assert.equal(ctx.actions, 1);
    controller.stop(false);
  }
});

test('长文本按完整值回读，不将相同前缀当作写入成功', async () => {
  const { controller, call, read } = await fixture();
  const text = '货'.repeat(500);
  const result = await call('ComputerAct', { ...(await read()), text });
  assert.equal(result.result.outcome, 'responded');
  assert.ok(result.observation?.text.includes(text));
  const extra = await observation({ ...state, tree: tree.replace('= ""', '= "' + text + '1"') });
  assert.notEqual(extra.all.find((e) => e.name === 'Notes')?.value, text);
  controller.stop(false);
});
test('单窗口图像校验真实尺寸，负坐标缩放定位且画面变动后不派发', async () => {
  const { controller, call, ctx } = await fixture(true);
  async function frame(color: string) {
    const data = await sharp({
      create: { width: 2880, height: 1800, channels: 3, background: color },
    })
      .composite([
        {
          input: { create: { width: 200, height: 200, channels: 3, background: 'red' } },
          left: 80,
          top: 120,
        },
      ])
      .png()
      .toBuffer();
    return {
      mimeType: 'image/png' as const,
      coordinateSpace: 'window-pixels' as const,
      pixelWidth: 2880,
      pixelHeight: 1800,
      windowId: '11',
      bounds: { x: -200, y: -100, width: 2880, height: 1800 },
      data: data.toString('base64'),
    };
  }
  ctx.frame = await frame('white');
  const snap = await observation(state, ctx.frame);
  const incorrect = { ...ctx.frame, pixelWidth: 500, bounds: { ...ctx.frame.bounds, width: 500 } };
  await assert.rejects(observation(state, incorrect));
  const click = { action: 'click' as const, observationId: snap.data.id, x: 110, y: 60 };
  assert.deepEqual(prepareAction(click, snap).args, { x: 221, y: 121 });
  const shot = await call('ComputerScreenshot', {});
  assert.equal(shot.observation?.image?.width, 1440);
  assert.equal(shot.observation?.image?.height, 900);
  ctx.frame = await frame('blue');
  const result = await call('ComputerAct', { ...click, observationId: shot.observation?.id });
  assert.equal(result.result.outcome, 'not-sent');
  assert.equal(ctx.frames, 2);
  assert.equal(ctx.actions, 0);
  controller.pause();
  assert.equal(controller.task.image, undefined);
  controller.stop(false);
});

test('审批中停止不派发，派发后停止保留未知状态，均不重发', async () => {
  for (const before of [true, false]) {
    const { controller, ctx, call, read } = await fixture();
    const input = await read();
    if (before) ctx.beforeApproval = () => controller.stop(true);
    else ctx.onDispatch = () => controller.stop(true);
    const result = await call('ComputerAct', input);
    assert.equal(result.result.outcome, before ? 'not-sent' : 'unknown');
    assert.equal(ctx.actions, before ? 0 : 1);
    assert.equal(ctx.disposals, 1);
    await assert.rejects(call('ComputerAct', input));
  }
});
test('等待文字变化后更新引用，超时不触发写入', async () => {
  const { controller, ctx, call, read } = await fixture();
  const prior = await read();
  ctx.tree = tree.replace('= ""', '= "New value"');
  const after = await call('ComputerWait', {
    keyword: 'Notes',
    condition: 'changes',
    timeoutMs: 250,
  });
  assert.ok(after.observation?.text.includes('New value'));
  assert.notEqual(after.observation?.id, prior.observationId);
  const expired = await call('ComputerWait', {
    keyword: 'missing',
    condition: 'appears',
    timeoutMs: 250,
  });
  assert.match(expired.result.content, /超时/);
  assert.equal(ctx.actions, 0);
  controller.stop(true);
});

test('滚动未投递、已投递失联和连续无变化分别处理', async () => {
  const png = await sharp({ create: { width: 120, height: 100, channels: 3, background: 'white' } })
    .composite([
      {
        input: { create: { width: 30, height: 15, channels: 3, background: 'blue' } },
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
  for (const mode of ['blocked', 'lost', 'unchanged']) {
    const { controller, ctx, call } = await fixture(true);
    ctx.tree = '- [1/88] List "Rows" bounds=[0,0,120,100]';
    ctx.frame = {
      mimeType: 'image/png',
      coordinateSpace: 'window-pixels',
      pixelWidth: 120,
      pixelHeight: 100,
      windowId: '11',
      bounds: { x: 0, y: 0, width: 120, height: 100 },
      data: png.toString('base64'),
    };
    ctx.invalidChild = mode === 'blocked';
    if (mode === 'lost')
      ctx.onDispatch = () => {
        ctx.alive = false;
      };
    const scroll = async () => {
      const { observation } = await call('ComputerScreenshot', {});
      assert.ok(observation?.image);
      return (
        await call('ComputerAct', {
          action: 'scroll',
          x: 8,
          y: 9,
          lines: 1,
          observationId: observation.id,
        })
      ).result.outcome;
    };
    if (mode === 'unchanged') {
      assert.deepEqual(
        ctx.glows.map((g) => g.id),
        [target.id],
      );
      assert.equal(await scroll(), 'responded');
      assert.equal(await scroll(), 'responded');
      assert.equal(controller.task.actions, false);
      assert.deepEqual(
        ctx.glows.map((g) => g.id),
        [target.id, undefined],
      );
      assert.equal(ctx.glows[0]!.signal, ctx.glows[1]!.signal);
      assert.equal(await scroll(), 'not-sent');
      assert.equal(ctx.actions, 2);
      assert.equal(ctx.approvals, 1);
    } else {
      assert.equal(await scroll(), mode === 'blocked' ? 'not-sent' : 'unknown');
      assert.equal(ctx.actions, mode === 'blocked' ? 0 : 1);
    }
    assert.deepEqual(
      ctx.marks,
      mode === 'unchanged'
        ? Array(2).fill({ gesture: 'down', point: { x: 8, y: 9 }, windowId: 11 })
        : [],
    );
    controller.stop(true);
  }
});

async function canvas(game = false, mode: PermissionMode = 'auto') {
  const test = await fixture(true, true, game, mode);
  const data = await sharp({
    create: { width: 200, height: 120, channels: 3, background: 'white' },
  })
    .composite([
      {
        input: { create: { width: 50, height: 35, channels: 3, background: 'red' } },
        left: 2,
        top: 9,
      },
    ])
    .png()
    .toBuffer();
  test.ctx.frame = {
    mimeType: 'image/png',
    pixelWidth: 200,
    pixelHeight: 120,
    windowId: '11',
    coordinateSpace: 'window-pixels',
    bounds: { x: -300, y: 20, width: 200, height: 120 },
    data: data.toString('base64'),
  };
  test.ctx.tree = '';
  const screenshot = await test.call('ComputerScreenshot', {});
  assert.ok(screenshot.observation?.image);
  const input = { action: 'click', x: 18, y: 28, observationId: screenshot.observation.id };
  return { ...test, input };
}
test('纯视觉无需控件，系统操作单次确认，旧图和敏感窗口不可用', async () => {
  const { controller, ctx, input, call } = await canvas();
  let confirmed = 0;
  ctx.confirm = () => {
    confirmed++;
  };
  const response = await call('ComputerAct', input);
  assert.equal(response.result.outcome, 'responded');
  assert.ok(response.observation?.image);
  assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent');
  assert.equal(confirmed, 1);
  assert.equal(ctx.actions, 1);
  ctx.tree = 'Edit Password';
  assert.equal((await call('ComputerScreenshot', {})).result.outcome, 'not-sent');
  controller.stop(true);
});
test('前台、遮挡、按住修饰键、干预、模型变更和急停均会拦住纯视觉派发', async () => {
  for (const reason of ['focus', 'cover', 'held', 'tick', 'stop', 'route', 'pixels']) {
    const { controller, ctx, input, call } = await canvas();
    if (reason === 'pixels') {
      const blue = await sharp(Buffer.from(ctx.frame!.data, 'base64'))
        .negate({ alpha: false })
        .png()
        .toBuffer();
      ctx.confirm = () => {
        ctx.frame!.data = blue.toString('base64');
      };
    }
    if (reason === 'route')
      ctx.confirm = () => {
        ctx.route = false;
      };
    ctx.preflight = () => {
      if (reason === 'focus') ctx.foreground = false;
      if (reason === 'cover') ctx.obscured = true;
      if (reason === 'held') ctx.held = true;
      if (reason === 'tick') ctx.tick++;
      if (reason === 'stop') controller.stop(true);
    };
    assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent', reason);
    assert.equal(ctx.actions, 0, reason);
    controller.stop(true);
  }
});
test('普通授权不能使用前台动作或游戏键，视觉窗口离开前台即暂停', async () => {
  const { controller, ctx, read, call } = await fixture();
  const value = await read();
  assert.equal(
    (
      await call('ComputerAct', {
        action: 'pressKey',
        key: 'w',
        ref: value.ref,
        observationId: value.observationId,
      })
    ).result.outcome,
    'not-sent',
  );
  assert.equal(ctx.actions, 0);
  controller.stop(true);
  const game = await canvas();
  game.ctx.foreground = false;
  game.controller.monitor();
  assert.ok(game.controller.task.paused);
  assert.equal(game.controller.task.image, undefined);
  game.controller.stop(true);
});

test('模型等待期间发生真实输入，旧画面失效且不得重新采样', async () => {
  const { ctx, call, controller } = await canvas();
  ctx.tick++;
  const count = ctx.frames;
  assert.equal((await call('ComputerScreenshot', {})).result.outcome, 'not-sent');
  assert.ok(controller.task.paused);
  assert.equal(ctx.frames, count);
  assert.equal(controller.task.image, undefined);
  controller.stop(true);
});
test('游戏助手要求单独的纯视觉许可，二次校验失败不提交，结果未知不降级重试', async () => {
  await assert.rejects(fixture(true, false, true), /单独授权/);
  for (const reason of ['success', 'route', 'lost', 'expired']) {
    const { ctx, controller, input, call } = await canvas(true);
    if (reason === 'route')
      ctx.confirm = () => {
        ctx.route = false;
      };
    if (reason === 'expired') ctx.expired = true;
    if (reason === 'lost') ctx.broken = true;
    const result = await call('ComputerAct', input);
    assert.equal(
      result.result.outcome,
      reason === 'success' ? 'responded' : reason === 'lost' ? 'unknown' : 'not-sent',
    );
    assert.equal(ctx.prepares, 1);
    assert.equal(ctx.commits, reason === 'route' || reason === 'expired' ? 0 : 1);
    assert.equal(ctx.actions, 0);
    controller.stop(true);
    assert.equal(ctx.exits, 1);
  }
});

test('完全访问视觉任务一次同意，连续移动、点击和按键，操作后只用新图', async () => {
  const { ctx, controller, input, call } = await canvas(false, 'full');
  ctx.confirm = () => assert.fail('不应注册逐步确认');
  ctx.onDispatch = () => ctx.tick++;
  assert.equal(controller.task.continuous, true);
  assert.match(ctx.details[0]!, /完全访问/);
  assert.doesNotMatch(ctx.details[0]!, /F8/);
  let observationId = input.observationId;
  for (const step of [
    { action: 'mouseMove', x: 10, y: 24 },
    { action: 'click', x: 11, y: 26 },
    { action: 'pressKey', key: 'w' },
  ]) {
    const result = await call('ComputerAct', { ...step, observationId });
    assert.equal(result.result.outcome, 'responded');
    assert.ok(result.observation?.image);
    assert.notEqual(result.observation.id, observationId);
    observationId = result.observation.id;
    controller.monitor();
    assert.equal(controller.task.paused, false);
  }
  assert.deepEqual(ctx.methods, ['mouseMove', 'click', 'pressKey']);
  assert.deepEqual(ctx.marks, [
    { gesture: 'move', point: { x: -290, y: 44 }, windowId: 11 },
    { gesture: 'click', point: { x: -289, y: 46 }, windowId: 11 },
  ]);
  assert.equal(ctx.approvals, 1);
  assert.equal(ctx.frames, 7);
  assert.equal((await call('ComputerControl', { action: 'release' })).result.outcome, 'observed');
  assert.ok(controller.closed());
  await assert.rejects(call('ComputerAct', input));
});

test('完全访问不复用过时的画面，变化后交回新截图，不按原坐标点击', async () => {
  const { ctx, controller, input, call } = await canvas(true, 'full');
  ctx.frame!.data = (
    await sharp(Buffer.from(ctx.frame!.data, 'base64')).negate({ alpha: false }).png().toBuffer()
  ).toString('base64');
  const skipped = await call('ComputerAct', input);
  assert.equal(skipped.result.outcome, 'not-sent');
  assert.ok(skipped.observation?.image);
  assert.notEqual(skipped.observation.id, input.observationId);
  assert.equal(ctx.prepares, 0);
  assert.equal(controller.task.paused, false);
  assert.equal(
    (await call('ComputerAct', { ...input, observationId: skipped.observation.id })).result.outcome,
    'responded',
  );
  assert.equal(ctx.commits, 1);
  assert.deepEqual(ctx.marks, [{ gesture: 'click', point: { x: -282, y: 48 }, windowId: 11 }]);
  controller.stop(true);
});

test('完全访问游戏助手不等待 F8，准备或派发前被干预、失去焦点、急停、过期均不派发', async () => {
  for (const reason of [
    'success',
    'prepare',
    'focus',
    'cover',
    'held',
    'stop',
    'expired',
    'route',
    'lost',
  ]) {
    const { ctx, controller, input, call } = await canvas(true, 'full');
    assert.deepEqual(ctx.armed, [true]);
    ctx.confirm = () => assert.fail('不应逐步确认');
    if (reason === 'route') ctx.route = false;
    ctx.prepare = () => {
      if (reason === 'prepare') ctx.tick++;
      if (reason === 'focus') ctx.foreground = false;
      if (reason === 'cover') ctx.obscured = true;
      if (reason === 'held') ctx.held = true;
      if (reason === 'stop') controller.stop(true);
      if (reason === 'expired') ctx.expired = true;
      if (reason === 'lost') ctx.broken = true;
    };
    const result = await call('ComputerAct', input);
    const sent = reason === 'success' || reason === 'lost';
    assert.equal(
      result.result.outcome,
      reason === 'lost' ? 'unknown' : sent ? 'responded' : 'not-sent',
      reason,
    );
    assert.deepEqual(ctx.marker, reason === 'route' ? [] : [1], reason);
    assert.equal(ctx.commits, sent ? 1 : 0, reason);
    assert.equal(ctx.actions, 0);
    controller.stop(true);
    assert.equal(ctx.exits, 1);
  }
});

test('完全访问仍限制只读，原样恢复不弹窗，同窗更换操作范围必须重新授权', async () => {
  const { ctx, controller, read, call } = await fixture(true, false, false, 'full', false);
  assert.equal(ctx.glows.length, 0);
  assert.equal(controller.task.continuous, false);
  assert.equal((await call('ComputerAct', await read())).result.outcome, 'not-sent');
  assert.equal(ctx.actions, 0);
  controller.pause();
  await controller.resume({ ...selection, screenshots: true });
  assert.deepEqual(
    ctx.glows.map((g) => g.id),
    [target.id],
  );
  assert.equal(ctx.approvals, 2);
  assert.equal(controller.task.continuous, true);
  controller.pause();
  assert.ok(ctx.glows[0]!.signal.aborted);
  await controller.resume();
  assert.ok(!ctx.glows[1]!.signal.aborted);
  assert.equal(ctx.approvals, 2);
  controller.pause();
  await controller.resume({ ...selection, screenshots: true, visual: true });
  assert.equal(ctx.approvals, 3);
  assert.ok(controller.task.visual);
  assert.ok(!controller.task.image);
  controller.stop(false);
  assert.ok(ctx.glows.every((g) => g.signal.aborted));
});

test('完全访问普通控件仍拒绝敏感操作，发现上次观察后本机输入即暂停', async () => {
  for (const reason of ['changed', 'interrupted', 'dangerous', 'success']) {
    const { ctx, controller, call } = await fixture(false, false, false, 'full');
    if (reason === 'dangerous') ctx.tree = tree.replace('Run', '保存');
    const state = await call('ComputerRead', {});
    if (reason === 'changed') ctx.tick++;
    if (reason === 'interrupted') ctx.readHook = () => ctx.tick++;
    const action = await call('ComputerAct', {
      action: 'invoke',
      ref: 'e1',
      observationId: state.observation!.id,
    });
    assert.equal(ctx.approvals, 1, reason);
    assert.equal(action.result.outcome, reason === 'success' ? 'responded' : 'not-sent', reason);
    assert.equal(ctx.actions, reason === 'success' ? 1 : 0);
    if (reason === 'success') assert.ok(controller.task.actions);
    if (reason === 'dangerous') assert.equal(controller.task.continuous, false);
    if (reason === 'changed' || reason === 'interrupted') assert.ok(controller.task.paused);
    controller.stop(true);
  }
});

test('请求审批和自动审批的真实键鼠仍逐步确认，游戏助手按原模式启动', async () => {
  for (const mode of ['request', 'auto'] as const) {
    const { ctx, controller, input, call } = await canvas(true, mode);
    let count = 0;
    ctx.confirm = () => count++;
    assert.deepEqual(ctx.armed, [false]);
    assert.match(ctx.details[0]!, /F8/);
    assert.equal((await call('ComputerAct', input)).result.outcome, 'responded');
    assert.equal(count, 1);
    assert.deepEqual(ctx.marker, [undefined]);
    controller.stop(true);
  }
});

test('完全访问第 51 步仍按最新截图执行，保持一次授权和一次一条指令', async () => {
  const { ctx, controller, input, call } = await canvas(true, 'full');
  let id = input.observationId;
  for (let index = 1; index <= 51; index++) {
    const next = await call('ComputerAct', {
      ...input,
      action: 'mouseMove',
      x: index,
      observationId: id,
    });
    assert.equal(next.result.outcome, 'responded', 'step ' + index);
    id = next.observation!.id;
  }
  assert.equal(ctx.approvals, 1);
  assert.equal(ctx.commits, 51);
  controller.stop(true);
});

test('电脑控制不能从选窗请求注入完全访问或连续权限', () => {
  const input = {
    kind: 'select',
    sessionId: 's',
    id: randomUUID(),
    screenshots: true,
    actions: true,
    visual: true,
  };
  assert.ok(desktopRequest.safeParse(input).success);
  for (const flags of [{ permissionMode: 'full' }, { full: true }, { continuous: true }]) {
    assert.equal(desktopRequest.safeParse({ ...input, ...flags }).success, false);
  }
});
test('完全访问暂停继续复用同一份授权，旧动作失效，手动停止后禁止派发', async () => {
  const { ctx, controller, input, call } = await canvas(false, 'full');
  ctx.tick++;
  controller.monitor();
  assert.ok(controller.task.paused);
  assert.equal(controller.task.image, undefined);
  await controller.resume();
  assert.equal(ctx.approvals, 1);
  assert.ok(!controller.task.paused);
  assert.equal((await call('ComputerAct', input)).result.outcome, 'not-sent');
  const next = await call('ComputerScreenshot', {}, 2);
  assert.ok(next.observation?.image);
  assert.notEqual(next.observation.id, input.observationId);
  controller.stop(true);
  await assert.rejects(
    call('ComputerAct', { ...input, observationId: next.observation.id }, 2),
    /授权已释放/,
  );
  assert.equal(ctx.actions, 0);
});

test('完全访问恢复就绪前切换会话，不会解锁等待中的模型或重启游戏助手', async () => {
  for (const game of [false, true]) {
    const { controller, ctx } = await canvas(game, 'full');
    controller.pause();
    const waiting = controller.request({ kind: 'gate', runId: 'r' });
    const blocked = assert.rejects(waiting);
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    ctx.ready = async () => {
      started.resolve();
      await ready.promise;
    };
    const resume = controller.resume();
    await started.promise;
    controller.pause('会话已切换');
    assert.ok(controller.closed());
    ready.resolve();
    await Promise.all([blocked, resume]);
    assert.equal(ctx.actions, 0);
    assert.equal(ctx.approvals, 1);
    assert.deepEqual(ctx.armed, game ? [true] : []);
  }
});

test('完全访问在选窗时一次授权，普通窗口、只读和视觉游戏都不重复弹框', async () => {
  for (const mode of ['read', 'write', 'game'] as const) {
    const game = mode === 'game';
    const { ctx, controller } = await fixture(game, game, game, 'full', mode !== 'read', 'local');
    assert.equal(ctx.approvals, 0);
    assert.equal(controller.task.continuous, mode !== 'read');
    assert.deepEqual(ctx.armed, game ? [true] : []);
    controller.pause();
    await controller.resume();
    assert.equal(ctx.approvals, 0);
    controller.pause();
    await controller.resume({ ...selection, pickerGrant: 'local' });
    assert.equal(ctx.approvals, 0);
    assert.equal(controller.task.visual, false);
    controller.stop(true);
  }
});

test('选窗授权绑定接收模型，无法替其他权限档位跳过确认', async () => {
  await assert.rejects(fixture(true, true, true, 'full', true, 'different'), /模型发生变化/);
  for (const permission of ['auto', 'request'] as const) {
    const { ctx, controller } = await fixture(false, false, false, permission, true, 'local');
    assert.equal(ctx.approvals, 1);
    controller.stop(true);
  }
});
