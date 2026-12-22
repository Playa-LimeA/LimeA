import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createPrivateModel } from './private-model.ts';
import type { ModelDriver } from '../ports/model-driver.ts';
import sharp from 'sharp';
import { DEFAULT_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';

const request = {
  inheritCharacter: false,
  prompt: '私密词库',
  outputSchema: {
    type: 'object',
    properties: { word: { type: 'string' } },
    required: ['word'],
    additionalProperties: false,
  },
};
test('私有请求使用独立消息和受限工具，忽略推理，仅纠正一次无效输出', async () => {
  let count = 0;
  const driver: ModelDriver = {
    async *stream(input) {
      assert.equal(input.messages[0]!.role, 'user');
      assert.equal(input.messages.length, ++count);
      assert.deepEqual(input.privateTask, { inheritCharacter: false });
      assert.equal(input.exclusiveTools, true);
      assert.equal(input.tools?.length, 1);
      yield { type: 'reasoning-delta', id: 'secret', delta: '不要把它带到聊天或结果里' };
      if (count === 1) yield { type: 'text-delta', delta: '让我想想' };
      else
        yield {
          type: 'tool-call',
          id: 'result',
          name: input.tools![0]!.name,
          input: { word: '苹果' },
        };
      yield { type: 'finish' };
    },
  };
  const result = await createPrivateModel(driver, new AbortController().signal).request(request);
  assert.deepEqual(result, { value: { word: '苹果' }, usage: [] });
  assert.equal(count, 2);
});
test('按步登记的任务遇到无效输出不会自行发送第二次', async () => {
  let calls = 0;
  const driver: ModelDriver = {
    async *stream() {
      calls++;
      yield { type: 'text-delta', delta: '无效回答' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  };
  const model = createPrivateModel(driver, new AbortController().signal, 5000, {
    singleAttempt: true,
  });
  await assert.rejects(model.request(request), /private-model-invalid-result/);
  assert.equal(calls, 1);
});
test('失败、不完整和截断的私有请求不返回部分结果', async () => {
  for (const ending of ['error', 'incomplete', 'length']) {
    const driver: ModelDriver = {
      async *stream() {
        yield { type: 'text-delta', delta: '{"word":"苹果"}' };
        if (ending === 'error') yield { type: 'error', code: 'request-failed' };
        if (ending === 'length') yield { type: 'finish', finishReason: 'length' };
      },
    };
    await assert.rejects(createPrivateModel(driver, new AbortController().signal).request(request));
  }
});
test('私有请求不并发，取消后不能接纳迟到结果，已撤销的工具不能再调用', async () => {
  const controller = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const driver: ModelDriver = {
    async *stream() {
      await gate;
      yield { type: 'text-delta', delta: '{"word":"苹果"}' };
      yield { type: 'finish' };
    },
  };
  const model = createPrivateModel(driver, controller.signal);
  const pending = model.request(request);
  const rejected = assert.rejects(pending);
  await tick();
  await assert.rejects(model.request(request), /private-model-busy/);
  controller.abort();
  release();
  await rejected;
  await assert.rejects(model.request(request));
});
test('无图片能力或伪造图片不能发往模型', async () => {
  const driver: ModelDriver = {
    async *stream() {
      yield { type: 'error', code: 'request-failed' };
      assert.fail('must not send');
    },
  };
  const input = {
    ...request,
    image: { dataUrl: 'data:image/png;base64,AAAA', width: 800, height: 600 },
  };
  await assert.rejects(
    createPrivateModel(driver, new AbortController().signal).request(input),
    /image-unsupported/,
  );
  await assert.rejects(
    createPrivateModel(
      { ...driver, imageInputSupported: true },
      new AbortController().signal,
    ).request(input),
    /invalid-image/,
  );
});
test('不同画面使用不同上传缓存标识，上传失败回退内联图片', async () => {
  const ids: string[] = [];
  const driver: ModelDriver = {
    imageInputSupported: true,
    imageRoute: {
      policy: DEFAULT_IMAGE_REQUEST_POLICY,
      async resolveFiles(images) {
        ids.push(images[0]!.variantId);
        throw new Error('files unsupported');
      },
    },
    async *stream(input) {
      const user = input.messages[0]!;
      assert.equal(user.role, 'user');
      assert.ok(Array.isArray(user.content));
      const file = user.content.find((part) => part.type === 'file');
      assert.ok(file && file.data instanceof Uint8Array);
      yield { type: 'text-delta', delta: '{"word":"苹果"}' };
      yield { type: 'finish' };
    },
  };
  const model = createPrivateModel(driver, new AbortController().signal);
  for (const background of ['white', 'black']) {
    const data = await sharp({ create: { width: 8, height: 8, channels: 3, background } })
      .png()
      .toBuffer();
    await model.request({
      ...request,
      image: { dataUrl: `data:image/png;base64,${data.toString('base64')}`, width: 8, height: 8 },
    });
  }
  assert.notEqual(ids[0], ids[1]);
  assert.match(ids[0]!, /^sha256:[0-9a-f]{64}$/);
});
test('空闲时限：持续有推理增量就一直等，静默超时才中止，总时限仍然生效', async () => {
  const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  const thinking = (beats: number, gapMs: number): ModelDriver => ({
    async *stream(input) {
      for (let index = 0; index < beats; index++) {
        await wait(gapMs, input.signal!);
        yield { type: 'reasoning-delta', id: 'r', delta: '…' };
      }
      yield {
        type: 'tool-call',
        id: 'result',
        name: input.tools![0]!.name,
        input: { word: '苹果' },
      };
      yield { type: 'finish' };
    },
  });
  // 总共约 200 毫秒的思考，远超 60 毫秒的空闲时限，但每 20 毫秒都有数据。
  const long = await createPrivateModel(thinking(10, 20), new AbortController().signal, 5_000, {
    idleTimeoutMs: 60,
  }).request(request);
  assert.deepEqual(long.value, { word: '苹果' });

  await assert.rejects(
    createPrivateModel(thinking(1, 500), new AbortController().signal, 5_000, {
      idleTimeoutMs: 60,
    }).request(request),
    { message: 'private-model-idle-timeout' },
  );

  await assert.rejects(
    createPrivateModel(thinking(50, 20), new AbortController().signal, 150, {
      idleTimeoutMs: 60,
    }).request(request),
    (error: Error) => error.message !== 'private-model-idle-timeout',
  );

  const parent = new AbortController();
  const pending = createPrivateModel(thinking(1, 500), parent.signal, 5_000, {
    idleTimeoutMs: 400,
  }).request(request);
  setTimeout(() => parent.abort(), 30);
  await assert.rejects(pending, (error: Error) => error.message !== 'private-model-idle-timeout');
});
