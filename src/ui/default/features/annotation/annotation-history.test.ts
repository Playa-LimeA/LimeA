import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { restoreDocument } from './annotation-history.ts';
import type {
  AnnotationDocument,
  AnnotationItem,
} from '../../../../shared/contracts/image-annotation.ts';

const item = (index: number, note?: string): AnnotationItem => ({
  id: randomUUID(),
  index,
  createdAt: index,
  kind: 'rect',
  box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
  ...(note === undefined ? {} : { note }),
});

const document = (items: AnnotationItem[]): AnnotationDocument => ({
  version: 1,
  target: { messageId: 'assistant-1', source: 'draft.png' },
  nextIndex: Math.max(1, ...items.map((value) => value.index + 1)),
  image: { width: 800, height: 600 },
  items,
});

test('撤销不回退编号计数器：删掉 #3 后再画仍从 #4 开始', () => {
  const first = item(1);
  const second = item(2);
  const third = item(3);
  const current = document([first, second, third]);
  const beforeThird = document([first, second]);

  const restored = restoreDocument(current, beforeThird);
  assert.equal(restored.nextIndex, 4);
  assert.deepEqual(
    restored.items.map((value) => value.index),
    [1, 2],
  );
});

test('撤销保留仍存在的条目上更新的备注', () => {
  const first = item(1);
  const second = item(2);
  const current = document([{ ...first, note: '最新备注' }, second]);
  const beforeSecond = document([{ ...first, note: '旧备注' }]);

  const restored = restoreDocument(current, beforeSecond);
  assert.equal(restored.items.length, 1);
  assert.equal(restored.items[0]!.note, '最新备注');
});

test('备注被清空后撤销，不会把旧备注带回来', () => {
  const original = item(1, '旧备注');
  const cleared = { ...original, note: '' };
  const restored = restoreDocument(document([cleared]), document([original]));
  assert.equal(restored.items[0]!.note, '');
});

test('重做同样保留备注并维持编号单调', () => {
  const first = item(1);
  const second = item(2, '重做后仍在');
  const current = document([first]);
  const target = document([first, second]);

  const restored = restoreDocument(current, target);
  assert.equal(restored.nextIndex, 3);
  assert.equal(restored.items[1]!.note, '重做后仍在');
});
