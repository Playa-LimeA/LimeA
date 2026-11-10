import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnnotationSaver } from './annotation-saver.ts';
import type { AnnotationDocument } from '../../../../shared/contracts/image-annotation';

const document = (note: string): AnnotationDocument => ({
  version: 1,
  target: { messageId: 'assistant-1', source: 'draft.png' },
  nextIndex: 1,
  image: { width: 800, height: 600 },
  items: [
    {
      id: '3f1c2f9e-0000-4000-8000-000000000001',
      index: 1,
      createdAt: 1,
      kind: 'rect',
      box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      note,
    },
  ],
});

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

test('连续保存按顺序执行，最后一次文档生效', async () => {
  const saved: string[] = [];
  const gates = [deferred(), deferred()];
  const saver = createAnnotationSaver({
    save: async (value) => {
      const gate = gates[saved.length]!;
      saved.push(value.items[0]!.note ?? '');
      await gate.promise;
    },
    delay: 0,
  });
  saver.set(document('第一次'));
  const first = saver.flush();
  saver.set(document('第二次'));
  const second = saver.flush();
  gates[0]!.resolve();
  await first;
  gates[1]!.resolve();
  assert.equal(await second, true);
  assert.deepEqual(saved, ['第一次', '第二次']);
  assert.equal(saver.isDirty(), false);
});

test('保存失败保留 dirty，flush 返回 false，重试后恢复', async () => {
  let attempts = 0;
  const saver = createAnnotationSaver({
    save: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('boom');
    },
    delay: 0,
  });
  saver.set(document('失败'));
  assert.equal(await saver.flush(), false);
  assert.equal(saver.isDirty(), true);
  assert.equal(await saver.flush(), true);
  assert.equal(saver.isDirty(), false);
  assert.equal(attempts, 2);
});

test('dirty 状态下并发 flush 只保存一次，两个调用拿到同一结果', async () => {
  let calls = 0;
  const gate = deferred();
  const saver = createAnnotationSaver({
    save: async () => {
      calls += 1;
      await gate.promise;
    },
    delay: 0,
  });
  saver.set(document('一次'));
  const first = saver.flush();
  const second = saver.flush();
  gate.resolve();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(calls, 1);
});

test('旧文档保存失败后新文档保存成功，dirty 归零', async () => {
  let calls = 0;
  const first = deferred();
  const saver = createAnnotationSaver({
    save: async () => {
      calls += 1;
      if (calls === 1) await first.promise;
    },
    delay: 0,
  });
  saver.set(document('旧'));
  const failing = saver.flush();
  saver.set(document('新'));
  const succeeding = saver.flush();
  first.reject(new Error('old failed'));
  assert.equal(await failing, false);
  assert.equal(await succeeding, true);
  assert.equal(saver.isDirty(), false);
});

test('没有新编辑时 flush 等待在途保存并反映真实结果', async () => {
  const gate = deferred();
  const saver = createAnnotationSaver({
    save: () => gate.promise,
    delay: 0,
  });
  saver.set(document('在途'));
  const inFlight = saver.flush();
  // 此时 dirty 已在入队时清掉，关闭动作不应立刻返回 true。
  const closed = saver.flush();
  gate.reject(new Error('disk full'));
  assert.equal(await inFlight, false);
  assert.equal(await closed, false);
  assert.equal(saver.isDirty(), true);
});
