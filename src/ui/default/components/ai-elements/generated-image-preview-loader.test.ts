import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createGeneratedImagePreviewLoader,
  MAX_GENERATED_IMAGE_PREVIEWS,
} from './generated-image-preview-loader.ts';

test('同一消息中的预览共享读取，最后一个卸载后释放结果', async () => {
  let reads = 0;
  const load = createGeneratedImagePreviewLoader(async () => `image-${++reads}`);
  const first = load('image')!;
  const duplicate = load('image')!;
  assert.equal(first.result, duplicate.result);
  assert.equal(await first.result, 'image-1');

  first.release();
  const stillMounted = load('image')!;
  assert.equal(await stillMounted.result, 'image-1');
  stillMounted.release();
  duplicate.release();

  const reopened = load('image')!;
  assert.equal(await reopened.result, 'image-2');
  reopened.release();
});

test('在途预览短暂卸载后重挂仍复用请求，其他消息独立读取', async () => {
  const pending = Promise.withResolvers<string>();
  const load = createGeneratedImagePreviewLoader(() => pending.promise);
  const first = load('same-id')!;
  first.release();
  const remounted = load('same-id')!;
  assert.equal(first.result, remounted.result);

  const otherMessage = createGeneratedImagePreviewLoader(async () => 'other');
  const otherPreview = otherMessage('same-id')!;
  assert.equal(await otherPreview.result, 'other');
  pending.resolve('original');
  assert.equal(await remounted.result, 'original');
  remounted.release();
  otherPreview.release();
});

test('失败供已挂载的引用共享，最后一个释放后可以重新读取', async () => {
  let reads = 0;
  const load = createGeneratedImagePreviewLoader(async () => {
    if (++reads === 1) throw new Error('image-reference-missing');
    return 'image';
  });
  const first = load('image')!;
  assert.equal(await first.result, null);
  const duplicate = load('image')!;
  assert.equal(await duplicate.result, null);
  first.release();
  duplicate.release();
  const reopened = load('image')!;
  assert.equal(await reopened.result, 'image');
  reopened.release();
});

test('重复编号也占挂载预算，重复释放只归还一个名额', async () => {
  const load = createGeneratedImagePreviewLoader(async () => 'image');
  const mounted = Array.from({ length: MAX_GENERATED_IMAGE_PREVIEWS }, () => load('same-id')!);
  assert.ok(mounted.every((request) => request.result === mounted[0]!.result));
  assert.equal(load('same-id'), undefined);
  assert.equal(load('different-id'), undefined);

  mounted[0]!.release();
  mounted[0]!.release();
  const newlyMounted = load('different-id')!;
  assert.equal(await newlyMounted.result, 'image');
  assert.equal(load('same-id'), undefined);
  newlyMounted.release();
  for (const request of mounted) request.release();
});

test('无读者的在途请求占用条目预算，结算后归还名额', async () => {
  const pending = Promise.withResolvers<string>();
  const load = createGeneratedImagePreviewLoader(() => pending.promise);
  const requests = Array.from({ length: MAX_GENERATED_IMAGE_PREVIEWS }, (_, id) => {
    const request = load(String(id))!;
    request.release();
    return request;
  });
  assert.equal(load('different-id'), undefined);
  const remounted = load('0')!;
  assert.equal(remounted.result, requests[0]!.result);
  remounted.release();

  pending.resolve('image');
  await Promise.all(requests.map((request) => request.result));
  const newlyMounted = load('different-id')!;
  assert.equal(await newlyMounted.result, 'image');
  newlyMounted.release();
});
