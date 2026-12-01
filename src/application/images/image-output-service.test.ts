import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
import type { ImageOutputRecord, ImageOutputStore } from '../ports/image-generation-store.ts';
import type { ImageOutputFiles } from '../ports/image-output-files.ts';
import { createImageOutputService } from './image-output-service.ts';

const target = { root: '/fixture', rootIdentity: '1:2', path: 'images/cover.png' };
const bytes = Buffer.from('original image');
const digest = createHash('sha256').update(bytes).digest('hex');
const signal = new AbortController().signal;

function fixture() {
  const input = { executionId: randomUUID(), sessionId: 'session', messageId: 'message' };
  const image: ImageReadResult = {
    type: 'image-reference',
    imageRefId: input.executionId,
    filePath: 'generated:' + input.executionId,
    sizeBytes: 300,
    sha256: 'a'.repeat(64),
    mediaType: 'image/png',
    width: 50,
    height: 32,
  };
  const state: { record?: ImageOutputRecord; staged: boolean; writes: number } = {
    staged: false,
    writes: 0,
  };
  const store: ImageOutputStore = {
    async stageImageOutput({ sourceDigest, target }) {
      state.record = { target, sourceDigest, status: 'ready' };
      return true;
    },
    async readImageOutput() {
      return state.record ? { ...state.record } : null;
    },
    async claimImageOutput(_id, status) {
      if (state.record?.status !== status) return false;
      state.record.status = 'writing';
      return true;
    },
    async setImageOutputDigest(_id, outputDigest) {
      if (state.record?.status !== 'writing') return false;
      state.record.outputDigest = outputDigest;
      return true;
    },
    async finishImageOutput({ from, status }) {
      if (state.record?.status !== from) return false;
      state.record.status = status;
      return true;
    },
    async imageOutputSourceRetained() {
      return true;
    },
  };
  const files: ImageOutputFiles = {
    async plan() {
      return target;
    },
    async checkDestination() {},
    async stage() {
      state.staged = true;
    },
    async hasSource() {
      return state.staged;
    },
    async prepare(_id, sourceDigest) {
      assert.equal(sourceDigest, digest);
      assert.equal(state.staged, true);
      return { bytes, digest };
    },
    async write() {
      state.writes++;
    },
    async matches(_target, outputDigest) {
      return outputDigest === digest && state.writes === 1;
    },
    async discard() {
      state.staged = false;
    },
    async prune() {},
  };
  return {
    state,
    files,
    store,
    input,
    image,
    output: createImageOutputService(store, files, async () => target.root),
  };
}

test('写入后数据库确认失败时在线核对，不会卡在保存中或重复写入', async () => {
  const { output, store, state, input, image } = fixture();
  const finish = store.finishImageOutput;
  store.finishImageOutput = async (update) => {
    if (update.from === 'writing' && update.status === 'saved') throw new Error('unavailable');
    return finish(update);
  };
  assert.equal((await output.afterGeneration(target, image, bytes, signal)).status, 'unknown');
  assert.equal(state.record?.status, 'writing');
  assert.deepEqual(await output.status(input), {
    path: target.path,
    status: 'saved',
    canRetry: false,
  });
  assert.equal((await output.retry(input)).status, 'saved');
  assert.equal(state.writes, 1);
  assert.equal(state.staged, false);
});

test('图库回执先于暂存原图登记，缺少原图时界面和后端均不提供重试', async () => {
  const { output, files, state, input, image } = fixture();
  files.stage = async () => {
    assert.equal(state.record?.status, 'ready');
    assert.equal(state.record?.sourceDigest, digest);
    throw new Error('staging failed');
  };
  assert.equal((await output.afterGeneration(target, image, bytes, signal)).status, 'failed');
  const expected = { path: target.path, status: 'failed', canRetry: false };
  assert.deepEqual(await output.status(input), expected);
  assert.deepEqual(await output.retry(input), expected);
  assert.equal(state.writes, 0);
});

test('原图已暂存时可重试，状态核对和并发重试会等首个持有者完成', async () => {
  const { output, files, state, input } = fixture();
  state.record = { target, sourceDigest: digest, status: 'ready' };
  state.staged = true;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const write = files.write;
  files.write = async (...args) => {
    started.resolve();
    await release.promise;
    return write(...args);
  };
  assert.equal((await output.status(input))?.canRetry, true);
  const first = output.retry(input);
  await started.promise;
  const status = output.status(input);
  const second = output.retry(input);
  await Promise.resolve();
  const whileWriting = state.record.status;
  release.resolve();
  assert.equal(whileWriting, 'writing');
  const outputs = await Promise.all([first, status, second]);
  assert.deepEqual(
    outputs.map((item) => item?.status),
    ['saved', 'saved', 'saved'],
  );
  assert.equal(state.writes, 1);
});

test('并发重试共享失败结果，下一次独立重试才再次写入', async () => {
  const { output, files, state, input } = fixture();
  state.record = { target, sourceDigest: digest, status: 'failed' };
  state.staged = true;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const write = files.write;
  let attempts = 0;
  files.write = async (...args) => {
    attempts++;
    if (attempts === 1) {
      started.resolve();
      await release.promise;
      throw new Error('workspace temporarily unavailable');
    }
    return write(...args);
  };
  const first = output.retry(input);
  await started.promise;
  const second = output.retry(input);
  release.resolve();
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((item) => item.status),
    ['failed', 'failed'],
  );
  assert.equal(attempts, 1);
  assert.equal((await output.retry(input)).status, 'saved');
  assert.equal(attempts, 2);
});
