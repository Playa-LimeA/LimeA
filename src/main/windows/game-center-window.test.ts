import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { BrowserWindow } from 'electron';
import { createGameCenterWindow } from './game-center-window.ts';
import type { WindowPlacement } from './window-placement.ts';

const workArea = { x: 0, y: 0, width: 1920, height: 1080 };

class FakeWindow extends EventEmitter {
  readonly webContents = new EventEmitter();
  destroyed = false;
  visible = false;
  minimized = false;
  maximized = false;
  focusCount = 0;
  bounds: WindowPlacement['bounds'];
  constructor(bounds: WindowPlacement['bounds']) {
    super();
    this.bounds = bounds;
  }
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
  isMaximized = () => this.maximized;
  getNormalBounds = () => ({ ...this.bounds });
  show = () => {
    this.visible = true;
    this.emit('show');
  };
  focus = () => {
    this.focusCount++;
  };
  restore = () => {
    this.minimized = false;
    this.emit('restore');
  };
  maximize = () => {
    this.maximized = true;
    this.emit('maximize');
  };
  close = () => {
    this.emit('close');
    this.destroy();
  };
  destroy = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.emit('closed');
  };
}

async function setup(options: { load?: (window: FakeWindow) => Promise<void> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-game-center-'));
  const created: FakeWindow[] = [];
  let quitting = false;
  const stateFilePath = join(directory, 'game-center-window-state.json');
  const gameCenter = createGameCenterWindow({
    isQuitting: () => quitting,
    stateFilePath,
    onStateError: (error) => assert.fail(String(error)),
    async createWindow(placement) {
      const window = new FakeWindow(placement.bounds);
      created.push(window);
      return window as unknown as BrowserWindow;
    },
    async loadWindow(window) {
      const fake = window as unknown as FakeWindow;
      await options.load?.(fake);
      fake.emit('ready-to-show');
    },
    readWorkAreas: () => ({ displays: [workArea], primary: workArea }),
  });
  return {
    gameCenter,
    created,
    stateFilePath,
    quit: () => {
      quitting = true;
    },
    async cleanup() {
      await gameCenter.dispose();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('只创建一个窗口，再次打开时恢复并聚焦', async () => {
  const context = await setup();
  try {
    await context.gameCenter.openOrFocus();
    const [window] = context.created;
    assert.ok(window);
    assert.equal(window.visible, true);
    window.minimized = true;
    await context.gameCenter.openOrFocus();
    assert.equal(context.created.length, 1);
    assert.equal(window.minimized, false);
    assert.equal(window.focusCount, 2);
  } finally {
    await context.cleanup();
  }
});

test('并发打开只创建一个窗口', async () => {
  const gate = Promise.withResolvers<void>();
  const context = await setup({ load: () => gate.promise });
  try {
    const first = context.gameCenter.openOrFocus();
    const second = context.gameCenter.openOrFocus();
    gate.resolve();
    await Promise.all([first, second]);
    assert.equal(context.created.length, 1);
  } finally {
    await context.cleanup();
  }
});

test('加载失败时销毁半成品窗口，之后可以重试', async () => {
  let attempts = 0;
  const context = await setup({
    async load() {
      attempts++;
      if (attempts === 1) throw new Error('load failed');
    },
  });
  try {
    await assert.rejects(context.gameCenter.openOrFocus(), /load failed/);
    assert.equal(context.created[0]?.destroyed, true);
    assert.equal(context.gameCenter.getWindow(), undefined);
    await context.gameCenter.openOrFocus();
    assert.equal(context.created.length, 2);
    assert.equal(context.created[1]?.visible, true);
  } finally {
    await context.cleanup();
  }
});

test('渲染进程崩溃后销毁窗口，再次打开时重建', async () => {
  const context = await setup();
  try {
    await context.gameCenter.openOrFocus();
    context.created[0]?.webContents.emit('render-process-gone');
    assert.equal(context.created[0]?.destroyed, true);
    assert.equal(context.gameCenter.getWindow(), undefined);
    await context.gameCenter.openOrFocus();
    assert.equal(context.created.length, 2);
  } finally {
    await context.cleanup();
  }
});

test('关闭后释放窗口并记住尺寸，重新打开时沿用', async () => {
  const context = await setup();
  try {
    await context.gameCenter.openOrFocus();
    const first = context.created[0];
    assert.ok(first);
    first.bounds = { x: 100, y: 80, width: 1000, height: 700 };
    first.emit('resize');
    first.close();
    assert.equal(context.gameCenter.getWindow(), undefined);
    assert.deepEqual(context.gameCenter.getWindowState(), { isMaximized: false, isVisible: false });
    await context.gameCenter.openOrFocus();
    assert.deepEqual(context.created[1]?.bounds, { x: 100, y: 80, width: 1000, height: 700 });
    const saved = JSON.parse(await readFile(context.stateFilePath, 'utf8')) as unknown;
    assert.deepEqual(saved, {
      version: 1,
      bounds: { x: 100, y: 80, width: 1000, height: 700 },
      isMaximized: false,
    });
  } finally {
    await context.cleanup();
  }
});

test('退出中不再打开窗口，dispose 销毁现有窗口', async () => {
  const context = await setup();
  try {
    await context.gameCenter.openOrFocus();
    await context.gameCenter.dispose();
    assert.equal(context.created[0]?.destroyed, true);
    context.quit();
    await context.gameCenter.openOrFocus();
    assert.equal(context.created.length, 1);
  } finally {
    await context.cleanup();
  }
});
