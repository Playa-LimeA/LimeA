import assert from 'node:assert/strict';
import test from 'node:test';
import { computeHomeLayout, type HomeMetrics } from './home-layout.ts';

const metrics: HomeMetrics = {
  cellWidth: 120,
  cellHeight: 120,
  paddingInline: 40,
  paddingBlock: 20,
  maxColumns: 10,
};

test('宽窗口首页放下全部三个小组件，图标只占剩余格子', () => {
  // 10 列 × 4 行；小组件占 2+4+2 列 × 2 行 = 16 格。
  const layout = computeHomeLayout({ width: 1280, height: 520 }, 30, metrics);
  assert.equal(layout.columns, 10);
  assert.equal(layout.rows, 4);
  assert.deepEqual(
    layout.widgets.map((widget) => widget.id),
    ['clock', 'continue', 'companions'],
  );
  assert.deepEqual(layout.pages, [
    { start: 0, end: 24 },
    { start: 24, end: 30 },
  ]);
});

test('窄窗口跳过放不下的小组件，不压缩图标', () => {
  // 7 列：时钟 2 + 继续 4 = 6，再放同伴 2 会超出。
  const layout = computeHomeLayout({ width: 920, height: 520 }, 3, metrics);
  assert.equal(layout.columns, 7);
  assert.deepEqual(
    layout.widgets.map((widget) => widget.id),
    ['clock', 'continue'],
  );
  assert.deepEqual(layout.pages, [{ start: 0, end: 3 }]);
});

test('五列窗口里“继续游戏”收窄为两列，舍弃排在后面的“一起玩过”', () => {
  const layout = computeHomeLayout({ width: 700, height: 520 }, 3, metrics);
  assert.equal(layout.columns, 5);
  assert.deepEqual(layout.widgets, [
    { id: 'clock', columns: 2 },
    { id: 'continue', columns: 2 },
  ]);
});

test('只容得下两行时不放小组件，保证首页仍有图标', () => {
  const layout = computeHomeLayout({ width: 1280, height: 280 }, 5, metrics);
  assert.equal(layout.rows, 2);
  assert.deepEqual(layout.widgets, []);
  assert.deepEqual(layout.pages, [{ start: 0, end: 5 }]);
});

test('列数少于中号小组件时按可用列数收窄', () => {
  const layout = computeHomeLayout({ width: 420, height: 520 }, 0, metrics);
  assert.equal(layout.columns, 2);
  assert.deepEqual(layout.widgets, [{ id: 'clock', columns: 2 }]);
});

test('没有游戏时仍有一页，供小组件和空状态使用', () => {
  const layout = computeHomeLayout({ width: 1280, height: 520 }, 0, metrics);
  assert.deepEqual(layout.pages, [{ start: 0, end: 0 }]);
});

test('超宽窗口按列数上限排布', () => {
  const layout = computeHomeLayout({ width: 2400, height: 520 }, 3, { ...metrics, maxColumns: 8 });
  assert.equal(layout.columns, 8);
  assert.deepEqual(
    layout.widgets.map((widget) => widget.id),
    ['clock', 'continue', 'companions'],
  );
});

test('图标正好填满一页时不生成空白的下一页', () => {
  const layout = computeHomeLayout({ width: 1280, height: 280 }, 20, metrics);
  assert.equal(layout.columns * layout.rows, 20);
  assert.deepEqual(layout.pages, [{ start: 0, end: 20 }]);
});
