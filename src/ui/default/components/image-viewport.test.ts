import assert from 'node:assert/strict';
import test from 'node:test';
import {
  centeredImageScroll,
  fitImage,
  imageFrame,
  nearestZoomStop,
  stepImageZoom,
} from './image-viewport.ts';

test('适应窗口保留非档位比例；从适应值向相邻档位缩放', () => {
  assert.equal(fitImage({ width: 1000, height: 1000 }, 542, 900), 0.51);
  assert.equal(nearestZoomStop(0.51), 2);
  assert.equal(stepImageZoom(0.51, 1), 0.75);
  assert.equal(stepImageZoom(0.51, -1), 0.5);
  assert.equal(stepImageZoom(8, 1), 8);
  assert.equal(stepImageZoom(0.1, -1), 0.1);
  assert.equal(stepImageZoom(0.08, -1), 0.08);
  assert.equal(stepImageZoom(0.08, 1), 0.1);
});

test('缩放与抽屉改变视口高度后保持原图中心，边缘按可滚动范围收口', () => {
  const image = { width: 1254, height: 1254 };
  const previous = imageFrame(image, { width: 600, height: 700 }, 1, { left: 250, top: 400 });
  const next = imageFrame(image, { width: 600, height: 430 }, 2);
  const scroll = centeredImageScroll(previous, next);
  const restored = imageFrame(image, { width: 600, height: 430 }, 2, scroll);
  assert.equal(
    (previous.viewportWidth / 2 - previous.x) / previous.scale,
    (restored.viewportWidth / 2 - restored.x) / restored.scale,
  );
  assert.equal(
    (previous.viewportHeight / 2 - previous.y) / previous.scale,
    (restored.viewportHeight / 2 - restored.y) / restored.scale,
  );
  const small = imageFrame(image, { width: 600, height: 430 }, 0.1);
  assert.deepEqual(centeredImageScroll(previous, small), { left: 0, top: 0 });
});

test('800% 大图的帧只描述可见视口，图像坐标可位于视口外', () => {
  const frame = imageFrame({ width: 8192, height: 8192 }, { width: 500, height: 400 }, 8, {
    left: 10000,
    top: 12000,
  });
  assert.equal(frame.viewportWidth, 500);
  assert.equal(frame.viewportHeight, 400);
  assert.equal(frame.width, 65536);
  assert.equal(frame.x, -9984);
});
