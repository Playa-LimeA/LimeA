import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasDocumentSchema } from './canvas.ts';
test('画板文档拒绝重复标识、任意脚本、异常坐标与无限笔画', () => {
  const shape = {
    id: 'a',
    kind: 'line',
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    points: [10, 20, 30, 40],
    color: '#222222',
    fill: 'transparent',
    strokeWidth: 4,
  };
  assert.equal(canvasDocumentSchema.parse({ version: 1, shapes: [shape] }).shapes.length, 1);
  for (const shapes of [
    [shape, shape],
    [{ ...shape, script: 'alert(1)' }],
    [{ ...shape, x: Infinity }],
    [{ ...shape, points: [10] }],
    Array.from({ length: 513 }, (_, i) => ({ ...shape, id: String(i) })),
  ]) {
    assert.equal(canvasDocumentSchema.safeParse({ version: 1, shapes }).success, false);
  }
});

test('填色区域可持久化，拒绝越界、交叠、倒序和过大数据', () => {
  const fill = {
    id: 'fill-1',
    kind: 'fill',
    color: '#ef4444',
    spans: [0, 0, 799, 1, 2, 4, 1, 8, 12, 599, 0, 799],
  };
  const document = { version: 1, shapes: [fill] };
  assert.deepEqual(canvasDocumentSchema.parse(JSON.parse(JSON.stringify(document))), document);
  for (const spans of [
    [],
    [0, 1],
    [600, 0, 1],
    [0, 0, 800],
    [0, 8, 7],
    [1, 0, 5, 0, 0, 5],
    [1, 0, 5, 1, 5, 8],
    [0.5, 0, 1],
    Array(60003).fill(0),
  ]) {
    assert.equal(
      canvasDocumentSchema.safeParse({ version: 1, shapes: [{ ...fill, spans }] }).success,
      false,
    );
  }
  const largeSpans = Array.from({ length: 20000 }, (_, i) => [
    Math.floor(i / 200),
    (i % 200) * 4,
    (i % 200) * 4 + 1,
  ]).flat();
  assert.equal(
    canvasDocumentSchema.safeParse({ version: 1, shapes: [{ ...fill, spans: largeSpans }] })
      .success,
    true,
  );
  assert.equal(
    canvasDocumentSchema.safeParse({
      version: 1,
      shapes: Array.from({ length: 5 }, (_, i) => ({
        ...fill,
        id: `fill-${i}`,
        spans: largeSpans,
      })),
    }).success,
    false,
  );
});
