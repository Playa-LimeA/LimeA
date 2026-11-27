import test from 'node:test';
import assert from 'node:assert/strict';
import { generateServiceImage, imageReferenceLimit, lookupImageModel } from './image-generation.ts';
import {
  IMAGE_DEFAULT_ENDPOINT,
  generateImageInput,
  generateTextImageInput,
  imageConfigSchema,
} from '../../shared/contracts/image-generation.ts';
import type { ImageGenerationRequest } from '../../application/ports/image-generation-provider.ts';

const service = 'https://custom.example/v1';
const reference = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
test('自定义地址及未知模型使用保守参考图能力，工具拒绝路径、网址、批量张数', () => {
  assert.equal(imageReferenceLimit(service, 'gpt-image-1.5', 'auto'), 0);
  assert.equal(imageReferenceLimit(service, 'gpt-image-1.5', 'images'), 1);
  assert.equal(imageReferenceLimit(IMAGE_DEFAULT_ENDPOINT, 'gpt-image-1.5', 'auto'), 16);
  assert.equal(imageReferenceLimit(IMAGE_DEFAULT_ENDPOINT, 'gpt-image-1.5', 'text'), 0);
  for (const referenceImages of [['E:/image.png'], ['https://other.example/a.png']])
    assert.equal(generateImageInput.safeParse({ prompt: 'x', referenceImages }).success, false);
  assert.equal(
    generateTextImageInput.safeParse({ prompt: 'x', referenceImages: [] }).success,
    false,
  );
  assert.equal(generateImageInput.safeParse({ prompt: 'x', n: 2 }).success, false);
  assert.equal(
    generateImageInput.safeParse({ prompt: 'x', useCharacterReferences: true }).success,
    true,
  );
  assert.equal(
    generateImageInput.safeParse({ prompt: 'x', useCharacterReferences: 'E:/image.png' }).success,
    false,
  );
  for (const endpoint of [
    'x',
    'file:///x',
    'https://user:pass@example.com',
    'https://host/v1?key=x',
  ]) {
    assert.equal(
      imageConfigSchema.safeParse({
        enabled: true,
        endpoint,
        model: 'x',
        references: 'auto',
        expectedRevision: 0,
      }).success,
      false,
    );
  }
});

const request = (fetch: typeof globalThis.fetch): ImageGenerationRequest => ({
  endpoint: service,
  model: 'gpt-image-1.5',
  apiKey: 'offline',
  prompt: 'cover',
  signal: new AbortController().signal,
  images: [],
  beforeSend: async () => {},
  received: async () => {},
  fetch,
});
test('查询只读已选模型，区分鉴权、模型不可见、端点不支持以及错误响应', async () => {
  const model = 'vendor/image #2';
  for (const [status, data, expected] of [
    [200, { object: 'model', id: model }, 'visible'],
    [200, { object: 'model', id: 'other' }, 'invalidResponse'],
    [200, 'x'.repeat(65537), 'invalidResponse'],
    [401, {}, 'unauthorized'],
    [403, {}, 'forbidden'],
    [404, { error: { code: 'model_not_found' } }, 'modelUnavailable'],
    [404, '<html>Not Found</html>', 'lookupUnavailable'],
    [405, null, 'lookupUnavailable'],
    [429, { error: { code: 'insufficient_quota' } }, 'quotaExceeded'],
    [429, {}, 'rateLimited'],
    [503, {}, 'serviceError'],
  ] as const) {
    let calls = 0;
    const options = request(async (url, init) => {
      calls++;
      assert.equal(url, service + '/models/vendor%2Fimage%20%232');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.body, undefined);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer offline');
      return typeof data === 'string'
        ? new Response(data, { status })
        : Response.json(data, { status });
    });
    assert.deepEqual(await lookupImageModel({ ...options, model }), { outcome: expected, status });
    assert.equal(calls, 1);
  }
  const noSend = request(async () => {
    throw new Error('unexpected request');
  });
  for (const model of ['.', '..'])
    assert.deepEqual(await lookupImageModel({ ...noSend, model }), {
      outcome: 'lookupUnavailable',
    });
});
test('编辑端点只收到选中的字节，生成请求在准入之前可撤销', async () => {
  let sends = 0;
  const secondReference = Uint8Array.from([...reference, 5]);
  const options = request(async (url, init) => {
    sends++;
    assert.equal(String(url), service + '/images/edits');
    assert.equal(init?.redirect, 'error');
    const body = init?.body as FormData;
    const files = body.getAll('image[]');
    assert.equal(files.length, 2);
    for (const [index, file] of files.entries()) {
      assert.ok(file instanceof Blob);
      assert.deepEqual(
        new Uint8Array(await file.arrayBuffer()),
        [reference, secondReference][index],
      );
    }
    assert.equal(body.get('n'), '1');
    return Response.json({ data: [{ b64_json: Buffer.from(reference).toString('base64') }] });
  });
  assert.deepEqual(
    await generateServiceImage({ ...options, images: [reference, secondReference] }),
    reference,
  );
  await assert.rejects(
    generateServiceImage({
      ...options,
      beforeSend: async () => {
        throw new Error('stale');
      },
    }),
  );
  assert.equal(sends, 1);
});

test('编码响应超限时取消读取，保留明确原因', async () => {
  let chunks = 0;
  const chunk = new Uint8Array(1024 * 1024);
  const options = request(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            chunks++;
            controller.enqueue(chunk);
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
  await assert.rejects(generateServiceImage(options), /image-size-exceeded/);
  assert.ok(chunks < 32);
});

for (const status of [401, 429, 500])
  test('服务错误不触发第二次请求 ' + status, async () => {
    let calls = 0;
    const facts: unknown[] = [];
    const options = request(async () => {
      calls++;
      return Response.json(
        { error: { message: 'fixture', type: 'test', code: 'test', param: null } },
        { status, headers: { 'x-request-id': status === 401 ? 'req-offline-end' : 'req-test' } },
      );
    });
    await assert.rejects(
      generateServiceImage({
        ...options,
        received: async (fact) => {
          facts.push(fact);
        },
      }),
    );
    assert.equal(calls, 1);
    assert.deepEqual(facts, [
      { rejected: status !== 500, status, ...(status === 401 ? {} : { requestId: 'req-test' }) },
    ]);
  });
