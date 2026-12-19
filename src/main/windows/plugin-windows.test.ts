import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { BrowserWindow, WebContents } from 'electron';
import { createPluginWindows } from './plugin-windows.ts';
import type { PluginWindowRequest } from '../../shared/contracts/plugin-windows.ts';
import type { WindowBounds } from './window-placement.ts';

class WindowStub extends EventEmitter {
  contents = new EventEmitter();
  webContents = Object.assign(this.contents, {
    send: (_channel: string, event: string) => this.emit(event),
    isDestroyed: () => this.destroyed,
  });
  visible = false;
  destroyed = false;
  focuses = 0;
  bounds: WindowBounds;
  constructor(bounds: WindowBounds) {
    super();
    this.bounds = bounds;
  }
  isMinimized = () => false;
  isMaximized = () => false;
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  getNormalBounds = () => this.bounds;
  setBounds = (bounds: WindowBounds) => {
    this.bounds = bounds;
  };
  setMinimumSize = () => {};
  loadURL = async () => {};
  hide = () => {
    this.visible = false;
  };
  show = () => {
    this.visible = true;
  };
  focus = () => {
    this.focuses++;
  };
  destroy = () => {
    this.destroyed = true;
    this.emit('closed');
  };
}
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'limea-window-state-'));
  const installationId = randomUUID();
  const request: PluginWindowRequest = {
    pluginId: 'test',
    windowId: 'test.player',
    activationId: randomUUID(),
    language: 'en-US',
    theme: 'dark',
  };
  const display = { x: 0, y: 0, width: 1280, height: 860 };
  const created: WindowStub[] = [];
  const events = new EventEmitter();
  const manager = createPluginWindows({
    root,
    isQuitting: () => false,
    onError: (e) => assert.fail(String(e)),
    areas: () => ({ displays: [display], primary: display }),
    resolve: async (target) => ({
      ...target,
      installationId,
      directory: 'unused',
      name: 'player',
      digest: 'a'.repeat(64),
      descriptor: {
        id: target.windowId,
        title: 'player',
        width: 420,
        height: 300,
        entry: 'ui.mjs',
        resizable: true,
      },
    }),
    create(_binding, placement) {
      const win = new WindowStub(placement.bounds);
      created.push(win);
      queueMicrotask(() => events.emit('created', win));
      return { window: win as unknown as BrowserWindow, dispose: () => {} };
    },
  });
  t.after(async () => {
    await manager.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const open = (input = request) => manager.open(input, () => true);
  const next = async () => {
    const [win] = (await once(events, 'created')) as [WindowStub];
    const instance = manager.owner(win.webContents as unknown as WebContents)!;
    instance.init();
    win.once('dispose', () => instance.disposed());
    return { win, instance };
  };
  return { open, next, manager, request, display, created, root, installationId };
}
test('同一窗口并发打开合并，关闭后恢复布局，卸载清除旧偏好', async (t) => {
  const { open, next, created, manager, display, installationId, root } = await setup(t);
  const both = Promise.all([open(), open()]);
  const { win, instance } = await next();
  assert.equal(win.bounds.width, 420);
  assert.equal(win.visible, false);
  instance.ready(true);
  assert.deepEqual(await both, [
    { ok: true, value: 'opened' },
    { ok: true, value: 'opened' },
  ]);
  assert.deepEqual(await open(), { ok: true, value: 'focused' });
  assert.equal(created.length, 1);
  win.bounds = { x: 350, y: 80, width: 710, height: 450 };
  instance.close();
  await instance.closed;
  const again = open(),
    restored = await next();
  assert.deepEqual(restored.win.bounds, win.bounds);
  restored.instance.ready(true);
  await again;
  display.width = 600;
  manager.fit();
  assert.equal(restored.win.bounds.width, 600);
  assert.equal(restored.win.bounds.x, 0);
  manager.invalidate({ type: 'remove', installationId });
  await manager.dispose();
  assert.deepEqual(await readdir(root), []);
});
test('创建中撤销后立即重启，迟到应答和旧启用撤销不影响新实例', async (t) => {
  const { open, next, manager, request } = await setup(t);
  const first = open(),
    old = await next();
  const change = { type: 'revoke' as const, activationId: request.activationId };
  manager.invalidate(change);
  const second = open({ ...request, activationId: randomUUID() });
  assert.deepEqual(await first, { ok: false, code: 'unavailable' });
  const fresh = await next();
  old.instance.ready(true);
  manager.invalidate(change);
  assert.equal(old.win.destroyed, true);
  fresh.instance.ready(true);
  assert.deepEqual(await second, { ok: true, value: 'opened' });
  assert.equal(fresh.win.visible, true);
  fresh.win.webContents.emit('render-process-gone');
  await fresh.instance.closed;
  assert.equal(fresh.win.destroyed, true);
});
test('创建占用限额，聚焦不占名额，退出阻止再开', async (t) => {
  const { open, next, manager, request } = await setup(t);
  for (let i = 0; i < 8; i++) {
    const opening = open({ ...request, windowId: 'test.' + i });
    const { instance } = await next();
    instance.ready(true);
    assert.equal((await opening).ok, true);
  }
  assert.deepEqual(await open(), { ok: false, code: 'limit-reached' });
  assert.deepEqual(await open({ ...request, windowId: 'test.1' }), { ok: true, value: 'focused' });
  await manager.dispose();
  assert.deepEqual(await open(), { ok: false, code: 'canceled' });
});
test('挂载超时后强制清理，重试拒绝旧实例迟到应答', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open, next } = await setup(t);
  const first = open(),
    old = await next();
  old.win.removeAllListeners('dispose');
  t.mock.timers.tick(15000);
  assert.deepEqual(await first, { ok: false, code: 'load-failed' });
  t.mock.timers.tick(500);
  await old.instance.closed;
  const second = open(),
    fresh = await next();
  old.instance.ready(true);
  old.instance.disposed();
  fresh.instance.ready(true);
  assert.deepEqual(await second, { ok: true, value: 'opened' });
  assert.equal(fresh.win.destroyed, false);
});
