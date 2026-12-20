import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateServiceImage,
  imageReferenceLimit,
  lookupImageModel,
  normalizeGeminiModelId,
  resolveEditTransport,
} from './image-generation.ts';
import {
  IMAGE_ARK_DEFAULT_ENDPOINT,
  IMAGE_DEFAULT_ENDPOINT,
  IMAGE_GEMINI_DEFAULT_ENDPOINT,
  IMAGE_MINIMAX_DEFAULT_ENDPOINT,
  IMAGE_XAI_DEFAULT_ENDPOINT,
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

for (const status of [401, 402, 429, 500])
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

test('多协议参考图上限、传输方式自动推断与比例/清晰度映射', () => {
  assert.equal(imageReferenceLimit(IMAGE_MINIMAX_DEFAULT_ENDPOINT, 'MiniMax-H3-Image', 'auto'), 16);
  assert.equal(
    imageReferenceLimit(IMAGE_ARK_DEFAULT_ENDPOINT, 'doubao-seedream-5-0-pro', 'auto'),
    10,
  );
  assert.equal(
    imageReferenceLimit(IMAGE_XAI_DEFAULT_ENDPOINT, 'grok-imagine-image-2.0', 'auto'),
    5,
  );
  assert.equal(
    imageReferenceLimit(IMAGE_GEMINI_DEFAULT_ENDPOINT, 'gemini-2.5-flash-image', 'auto', {
      protocol: 'google-gemini',
    }),
    3,
  );
  assert.equal(
    imageReferenceLimit(IMAGE_GEMINI_DEFAULT_ENDPOINT, 'gemini-3-pro-image-preview', 'auto', {
      protocol: 'google-gemini',
    }),
    14,
  );
  assert.equal(imageReferenceLimit(service, 'custom', 'auto', { referenceLimit: 8 }), 0);
  assert.equal(imageReferenceLimit(service, 'custom', 'images', { referenceLimit: 8 }), 8);
  assert.equal(
    imageReferenceLimit(IMAGE_DEFAULT_ENDPOINT, 'gpt-image-1.5', 'text', { referenceLimit: 8 }),
    0,
  );
  assert.equal(
    resolveEditTransport(IMAGE_ARK_DEFAULT_ENDPOINT, 'doubao-seedream-5-0-pro', 'auto'),
    'generations-json',
  );
  assert.equal(
    resolveEditTransport(IMAGE_XAI_DEFAULT_ENDPOINT, 'grok-imagine-image-2.0', 'auto'),
    'edits-json',
  );
  assert.equal(
    resolveEditTransport(IMAGE_MINIMAX_DEFAULT_ENDPOINT, 'MiniMax-H3-Image', 'auto'),
    'edits-multipart',
  );
  assert.equal(normalizeGeminiModelId('models/gemini-2.5-flash-image'), 'gemini-2.5-flash-image');
  assert.equal(normalizeGeminiModelId('models/a/b'), null);
  assert.equal(normalizeGeminiModelId('..'), null);
  assert.equal(generateImageInput.safeParse({ prompt: 'x', aspectRatio: '16:9' }).success, true);
  assert.equal(generateImageInput.safeParse({ prompt: 'x', aspectRatio: '7:5' }).success, false);
});

test('MiniMax H3 编辑表单自动补 b64_json、映射 aspect_ratio/area 并从响应体兜底提取 request_id', async () => {
  const routes: unknown[] = [];
  const bodyRequestIds: string[] = [];
  const options: ImageGenerationRequest = {
    ...request(async (url, init) => {
      assert.equal(String(url), IMAGE_MINIMAX_DEFAULT_ENDPOINT + '/images/edits');
      const form = init?.body as FormData;
      assert.equal(form.get('model'), 'MiniMax-H3-Image');
      assert.equal(form.get('response_format'), 'b64_json');
      assert.equal(form.get('aspect_ratio'), '16:9');
      assert.equal(form.get('area'), '2K');
      assert.equal(form.get('size'), null);
      const file = form.get('image');
      assert.ok(file instanceof Blob);
      assert.equal(file.type, 'image/png');
      return Response.json({
        data: [{ b64_json: Buffer.from(reference).toString('base64') }],
        request_id: 'minimax-trace-001',
      });
    }),
    endpoint: IMAGE_MINIMAX_DEFAULT_ENDPOINT,
    model: 'MiniMax-H3-Image',
    images: [reference],
    aspectRatio: '16:9',
    resolution: '2K',
    beforeSend: async (route) => {
      routes.push(route);
    },
    recordRequestId: async (id) => {
      bodyRequestIds.push(id);
    },
  };
  assert.deepEqual(await generateServiceImage(options), reference);
  assert.deepEqual(routes, ['POST /images/edits']);
  assert.deepEqual(bodyRequestIds, ['minimax-trace-001']);
});

test('Seedream generations-json 与 xAI edits-json 正确编码参考图和尺寸参数', async () => {
  const seedreamRoutes: unknown[] = [];
  const seedreamResult = await generateServiceImage({
    ...request(async (url, init) => {
      assert.equal(String(url), IMAGE_ARK_DEFAULT_ENDPOINT + '/images/generations');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.equal(body.response_format, 'b64_json');
      assert.equal(body.size, '2560x1440');
      assert.equal(typeof body.image, 'string');
      assert.match(String(body.image), /^data:image\/png;base64,/);
      return Response.json({ data: [{ b64_json: Buffer.from(reference).toString('base64') }] });
    }),
    endpoint: IMAGE_ARK_DEFAULT_ENDPOINT,
    model: 'doubao-seedream-5-5-261028',
    images: [reference],
    aspectRatio: '16:9',
    resolution: '4K',
    beforeSend: async (route) => {
      seedreamRoutes.push(route);
    },
  });
  assert.deepEqual(seedreamResult, reference);
  assert.deepEqual(seedreamRoutes, ['POST /images/generations']);

  const xaiResult = await generateServiceImage({
    ...request(async (url, init) => {
      assert.equal(String(url), IMAGE_XAI_DEFAULT_ENDPOINT + '/images/edits');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.equal(body.response_format, 'b64_json');
      assert.equal(body.aspect_ratio, '9:16');
      assert.equal(body.resolution, '2k');
      assert.ok(Array.isArray(body.images));
      assert.equal(body.images.length, 2);
      return Response.json({ data: [{ b64_json: Buffer.from(reference).toString('base64') }] });
    }),
    endpoint: IMAGE_XAI_DEFAULT_ENDPOINT,
    model: 'grok-imagine-image-2.0',
    images: [reference, reference],
    aspectRatio: '9:16',
    resolution: '4K',
  });
  assert.deepEqual(xaiResult, reference);
});

test('Google Gemini 原生协议支持文生图、多图 inlineData 编辑与模型查询', async () => {
  const routes: unknown[] = [];
  const generated = await generateServiceImage({
    ...request(async (url, init) => {
      assert.equal(
        String(url),
        IMAGE_GEMINI_DEFAULT_ENDPOINT + '/models/gemini-3-pro-image-preview:generateContent',
      );
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('x-goog-api-key'), 'offline');
      assert.equal(headers.get('authorization'), null);
      const body = JSON.parse(String(init?.body)) as {
        contents: Array<{ parts: Array<Record<string, unknown>> }>;
        generationConfig: {
          responseModalities: string[];
          imageConfig?: { aspectRatio?: string; imageSize?: string };
        };
      };
      assert.equal(body.contents[0].parts.length, 2);
      assert.deepEqual(body.contents[0].parts[1], {
        inlineData: {
          mimeType: 'image/png',
          data: Buffer.from(reference).toString('base64'),
        },
      });
      assert.deepEqual(body.generationConfig, {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
      });
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: 'done' },
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: Buffer.from(reference).toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      });
    }),
    protocol: 'google-gemini',
    endpoint: IMAGE_GEMINI_DEFAULT_ENDPOINT,
    model: 'models/gemini-3-pro-image-preview',
    images: [reference],
    aspectRatio: '16:9',
    resolution: '2K',
    beforeSend: async (route) => {
      routes.push(route);
    },
  });
  assert.deepEqual(generated, reference);
  assert.deepEqual(routes, ['POST /models/{id}:generateContent']);

  for (const [status, data, expected] of [
    [200, { name: 'models/gemini-3-pro-image-preview' }, 'visible'],
    [200, { name: 'models/other' }, 'invalidResponse'],
    [401, {}, 'unauthorized'],
    [403, {}, 'forbidden'],
    [404, { error: { status: 'NOT_FOUND' } }, 'modelUnavailable'],
    [404, {}, 'lookupUnavailable'],
    [429, { error: { status: 'RESOURCE_EXHAUSTED' } }, 'quotaExceeded'],
    [429, {}, 'rateLimited'],
  ] as const) {
    const result = await lookupImageModel({
      protocol: 'google-gemini',
      endpoint: IMAGE_GEMINI_DEFAULT_ENDPOINT,
      model: 'models/gemini-3-pro-image-preview',
      apiKey: 'offline',
      signal: new AbortController().signal,
      fetch: async (url, init) => {
        assert.equal(
          String(url),
          IMAGE_GEMINI_DEFAULT_ENDPOINT + '/models/gemini-3-pro-image-preview',
        );
        assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'offline');
        return Response.json(data, { status });
      },
    });
    assert.deepEqual(result, { outcome: expected, status });
  }
});
