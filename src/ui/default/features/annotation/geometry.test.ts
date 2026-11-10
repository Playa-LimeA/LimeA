import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boxFromPoints,
  clampRatio,
  hitTest,
  nextAnnotationIndex,
  pointToRatio,
} from './geometry.ts';

test('指针坐标按显示尺寸归一，越界与非法值收口到 0..1', () => {
  assert.deepEqual(pointToRatio({ x: 200, y: 150 }, { width: 800, height: 600 }), {
    x: 0.25,
    y: 0.25,
  });
  assert.deepEqual(pointToRatio({ x: 900, y: -20 }, { width: 800, height: 600 }), {
    x: 1,
    y: 0,
  });
  assert.deepEqual(pointToRatio({ x: 10, y: 10 }, { width: 0, height: 0 }), { x: 1, y: 1 });
  assert.equal(clampRatio(Number.NaN), 0);
  assert.equal(clampRatio(Number.POSITIVE_INFINITY), 1);
});

test('两个角点归一成左上角与宽高，反方向拖拽结果一致', () => {
  const forward = boxFromPoints({ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.7 });
  const backward = boxFromPoints({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.3 });
  assert.deepEqual(forward, { x: 0.2, y: 0.3, width: 0.4, height: 0.4 });
  assert.deepEqual(backward, forward);
  const clamped = boxFromPoints({ x: -0.5, y: 0.9 }, { x: 1.4, y: 1.2 });
  assert.deepEqual(clamped, { x: 0, y: 0.9, width: 1, height: 0.1 });
});

test('编号取最大值加一，删除后的空洞不复用', () => {
  assert.equal(nextAnnotationIndex([]), 1);
  assert.equal(nextAnnotationIndex([{ index: 1 }]), 2);
  assert.equal(nextAnnotationIndex([{ index: 1 }, { index: 4 }]), 5);
  assert.equal(nextAnnotationIndex([{ index: 3 }, { index: 2 }]), 4);
});

test('点击命中最上层框，框外返回空', () => {
  const items = [
    { id: 'a', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    { id: 'b', box: { x: 0.15, y: 0.15, width: 0.3, height: 0.3 } },
  ];
  assert.equal(hitTest({ x: 0.2, y: 0.2 }, items), 'b');
  assert.equal(hitTest({ x: 0.4, y: 0.4 }, items), 'b');
  assert.equal(hitTest({ x: 0.9, y: 0.9 }, items), null);
});
