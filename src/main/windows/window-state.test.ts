import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SavedWindowState, WindowBounds } from './window-placement.ts';
import { resolveWindowPlacement } from './window-placement.ts';
import { createWindowStateStore } from './window-state-store.ts';

const primary: WindowBounds = { x: 0, y: 0, width: 1920, height: 1040 };
const state = (bounds: WindowBounds, isMaximized = false): SavedWindowState => ({
  version: 1,
  bounds,
  isMaximized,
});

test('首次打开按可用工作区比例居中，超大屏默认尺寸有上限', () => {
  assert.deepEqual(resolveWindowPlacement(undefined, [primary], primary), {
    bounds: { x: 115, y: 52, width: 1690, height: 936 },
    minWidth: 840,
    minHeight: 560,
    isMaximized: false,
  });
  const large = { x: 1920, y: 40, width: 3840, height: 2120 };
  assert.deepEqual(resolveWindowPlacement(undefined, [large], large).bounds, {
    x: 2840,
    y: 500,
    width: 2000,
    height: 1200,
  });
});

test('小屏幕最小尺寸随工作区收缩，重启不会放大已保存的小窗口', () => {
  const small = { x: -600, y: 24, width: 600, height: 480 };
  const placement = resolveWindowPlacement(undefined, [small], small);
  assert.deepEqual(placement, {
    bounds: { x: -584, y: 40, width: 568, height: 448 },
    minWidth: 568,
    minHeight: 448,
    isMaximized: false,
  });
  assert.deepEqual(resolveWindowPlacement(state(placement.bounds), [small], small), placement);
});

test('恢复用户尺寸和位置，不再使用首次启动比例或上限', () => {
  const secondary = { x: -2560, y: -300, width: 2560, height: 1440 };
  const saved = state({ x: -2480, y: -220, width: 2300, height: 1250 }, true);
  const placement = resolveWindowPlacement(saved, [primary, secondary], primary);
  assert.deepEqual(placement.bounds, saved.bounds);
  assert.equal(placement.isMaximized, true);
});

test('屏幕缩小或任务栏变化后修正边界，断开显示器后在主屏居中', () => {
  const partiallyVisible = state({ x: 1850, y: 1000, width: 1000, height: 700 });
  assert.deepEqual(resolveWindowPlacement(partiallyVisible, [primary], primary).bounds, {
    x: 920,
    y: 340,
    width: 1000,
    height: 700,
  });
  const disconnected = state({ x: -2500, y: -100, width: 2300, height: 1400 }, true);
  const placement = resolveWindowPlacement(disconnected, [primary], primary);
  assert.deepEqual(placement.bounds, { x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(placement.isMaximized, true);
});

test('窗口状态退出时写完最新值，重启读取，保存不保留外部对象引用', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-window-state-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'settings', 'window-state.json');
  const errors: unknown[] = [];
  const store = createWindowStateStore(filePath, (error) => errors.push(error));
  assert.equal(await store.read(), undefined);
  const normal = state({ x: 20, y: 40, width: 1000, height: 700 });
  store.save(normal);
  normal.bounds.x = 999;
  const restored = createWindowStateStore(filePath, (error) => errors.push(error));
  await store.flush();
  const firstRead = await restored.read();
  assert.ok(firstRead);
  assert.equal(firstRead.bounds.x, 20);
  store.save(state({ x: 50, y: 80, width: 1200, height: 800 }));
  const earlierWrite = store.flush();
  const latest = state({ x: -1000, y: 80, width: 1000, height: 700 }, true);
  store.save(latest);
  await Promise.all([earlierWrite, store.dispose(), store.dispose()]);
  store.save(normal);
  assert.deepEqual(await restored.read(), latest);
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), latest);
  assert.deepEqual(await readdir(join(directory, 'settings')), ['window-state.json']);
  assert.deepEqual(errors, []);
});

test('损坏、无效或未来版本的窗口偏好回退，不阻断启动；写失败保持旧文件可读', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-window-state-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'window-state.json');
  const errors: unknown[] = [];
  const store = createWindowStateStore(filePath, (error) => errors.push(error));
  for (const invalid of [
    '{',
    JSON.stringify({ version: 2 }),
    JSON.stringify(state({ ...primary, width: 0 })),
    JSON.stringify(state({ ...primary, x: 1.5 })),
  ]) {
    await writeFile(filePath, invalid);
    assert.equal(await store.read(), undefined);
  }
  assert.equal(errors.length, 4);
  const valid = state({ x: 30, y: 50, width: 1000, height: 700 });
  store.save(valid);
  await store.flush();
  // 用非空目录阻止临时文件写入，核对原文件没有被截断。
  await mkdir(`${filePath}.tmp`);
  await writeFile(join(`${filePath}.tmp`, 'blocker'), 'x');
  store.save(state(primary));
  await store.dispose();
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), valid);
  assert.ok(errors.length > 4);
});
