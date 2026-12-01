import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import test from 'node:test';
import type { SpeechOperationContext } from '@limea/plugin-api';
import {
  MIMO_ENDPOINT,
  MIMO_MAX_REFERENCE_BYTES,
  MIMO_PROVIDER_ID,
  MIMO_REFERENCE_FIELD,
} from '../../shared/contracts/mimo-speech.ts';
import { SPEECH_MAX_AUDIO_BYTES } from '../../shared/contracts/speech.ts';
import { createMimoChannel, mimoDescriptor } from './mimo-channel.ts';

const referenceId = 'a9dcaf9f-e02f-47ae-86e5-deab24854b02';
const input = {
  text: '你好，这是一条试听。',
  streaming: true,
  onChunk: () => assert.fail('MiMo 音色复刻应返回完整音频'),
};

const sampleWav = Buffer.alloc(46);
sampleWav.write('RIFF', 0);
sampleWav.writeUInt32LE(38, 4);
sampleWav.write('WAVEfmt ', 8);
sampleWav.writeUInt32LE(16, 16);
sampleWav.writeUInt16LE(1, 20);
sampleWav.writeUInt16LE(1, 22);
sampleWav.writeUInt32LE(24_000, 24);
sampleWav.writeUInt32LE(48_000, 28);
sampleWav.writeUInt16LE(2, 32);
sampleWav.writeUInt16LE(16, 34);
sampleWav.write('data', 36);
sampleWav.writeUInt32LE(2, 40);

function operationContext(
  sample: { name: string; bytes: Uint8Array } = { name: 'reference.wav', bytes: sampleWav },
  signal = new AbortController().signal,
): SpeechOperationContext {
  return {
    signal,
    configuration: {
      configurationId: 'mimo-test-config',
      schemaVersion: 1,
      revision: 1,
      options: { [MIMO_REFERENCE_FIELD]: referenceId },
      credentials: { apiKey: true },
    },
    credentials: {
      async get(name) {
        assert.equal(name, 'apiKey');
        return 'local-test-key';
      },
    },
    files: {
      async read(reference) {
        assert.equal(reference, referenceId);
        return sample;
      },
    },
    reportProgress: () => {},
  };
}

function audioResponse(data = sampleWav.toString('base64'), finishReason = 'stop') {
  return Response.json({
    choices: [{ finish_reason: finishReason, message: { audio: { data } } }],
  });
}

async function localServer(t: test.TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('MiMo 通过官方音色复刻端点提交 MP3 和 WAV 样本，返回完整 WAV', async () => {
  assert.equal(mimoDescriptor.id, MIMO_PROVIDER_ID);
  assert.equal(mimoDescriptor.capabilities.streaming, false);
  for (const [name, mediaType] of [
    ['reference.mp3', 'audio/mpeg'],
    ['reference.wav', 'audio/wav'],
  ] as const) {
    const reference = name === 'reference.wav' ? sampleWav : Buffer.from([0x49, 0x44, 0x33]);
    const context = operationContext({ name, bytes: reference });
    const channel = createMimoChannel(async (url, request) => {
      assert.equal(url, `${MIMO_ENDPOINT}/v1/chat/completions`);
      assert.equal(request?.method, 'POST');
      assert.equal(request?.redirect, 'error');
      assert.equal(request?.signal, context.signal);
      const headers = new Headers(request?.headers);
      assert.equal(headers.get('api-key'), 'local-test-key');
      assert.equal(headers.get('Content-Type'), 'application/json');
      assert.deepEqual(JSON.parse(String(request?.body)), {
        model: 'mimo-v2.5-tts-voiceclone',
        messages: [{ role: 'assistant', content: input.text }],
        audio: { format: 'wav', voice: `data:${mediaType};base64,${reference.toString('base64')}` },
        stream: false,
      });
      return audioResponse();
    });
    assert.deepEqual(await channel.synthesize(input, context), { audio: sampleWav, format: 'wav' });
  }
});

test('MiMo 渠道状态由密钥决定，合成还需要有效的已保存样本', async () => {
  const channel = createMimoChannel(async () => assert.fail('不应发出网络请求'));
  const noReference = operationContext();
  noReference.configuration.options = {};
  assert.deepEqual(channel.checkConfig(noReference.configuration), { status: 'ready' });
  assert.deepEqual(channel.validateConfig({ ...noReference.configuration, credentials: {} }), {
    status: 'unconfigured',
  });
  await assert.rejects(channel.synthesize(input, noReference), {
    code: 'speech-reference-invalid',
  });
  await assert.rejects(
    channel.synthesize(input, { ...operationContext(), credentials: { get: async () => null } }),
    { code: 'speech-key-required' },
  );
  for (const sample of [
    { name: 'reference.txt', bytes: sampleWav },
    { name: 'reference.wav', bytes: new Uint8Array(0) },
    { name: 'reference.wav', bytes: new Uint8Array(MIMO_MAX_REFERENCE_BYTES + 1) },
  ]) {
    await assert.rejects(channel.synthesize(input, operationContext(sample)), {
      code: 'speech-reference-invalid',
    });
  }
});

test('MiMo 拒绝重定向，参考音频只发送给原请求地址', async (t) => {
  const attemptedPaths: (string | undefined)[] = [];
  const base = await localServer(t, (request, response) => {
    attemptedPaths.push(request.url);
    request.resume();
    response.writeHead(307, { Location: '/redirected' }).end();
  });
  const channel = createMimoChannel(async (url, request) => {
    assert.equal(url, `${MIMO_ENDPOINT}/v1/chat/completions`);
    return fetch(`${base}/v1/chat/completions`, request);
  });
  await assert.rejects(channel.synthesize(input, operationContext()), {
    code: 'speech-connection-failed',
  });
  assert.deepEqual(attemptedPaths, ['/v1/chat/completions']);
});

test('取消正在读取的 MiMo 响应时保留取消原因，不重发请求', async (t) => {
  const received = Promise.withResolvers<void>();
  let requests = 0;
  const base = await localServer(t, (request, response) => {
    requests += 1;
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' }).write('{');
    received.resolve();
  });
  const controller = new AbortController();
  const reason = new Error('local test stopped reading');
  const channel = createMimoChannel(async (_url, request) => fetch(base, request));
  const pending = channel.synthesize(input, operationContext(undefined, controller.signal));
  await received.promise;
  const rejected = assert.rejects(pending, (error: unknown) => error === reason);
  controller.abort(reason);
  await rejected;
  assert.equal(requests, 1);
});

test('MiMo 错误响应和截断音频不会被当成合成成功', async () => {
  const responses = [
    { response: new Response('供应商鉴权失败', { status: 401 }), code: 'speech-provider-rejected' },
    { response: new Response('供应商内部信息', { status: 500 }), code: 'speech-provider-rejected' },
    { response: audioResponse(undefined, 'content_filter'), code: 'speech-provider-rejected' },
    { response: audioResponse(undefined, 'length'), code: 'speech-provider-rejected' },
    { response: new Response(null, { status: 204 }), code: 'speech-invalid-response' },
    { response: new Response('{'), code: 'speech-invalid-response' },
    { response: Response.json({ choices: [] }), code: 'speech-invalid-response' },
    {
      response: Response.json({ choices: [{ finish_reason: 'stop', message: {} }] }),
      code: 'speech-invalid-response',
    },
    { response: audioResponse(''), code: 'speech-empty-audio' },
    { response: audioResponse('a b-c'), code: 'speech-invalid-response' },
    { response: audioResponse('aGVsbG8='), code: 'speech-invalid-response' },
    {
      response: audioResponse(Buffer.from('RIFF0000WAVE').toString('base64')),
      code: 'speech-invalid-response',
    },
    {
      response: audioResponse(sampleWav.subarray(0, -1).toString('base64')),
      code: 'speech-invalid-response',
    },
  ];
  for (const { response, code } of responses) {
    const channel = createMimoChannel(async () => response);
    await assert.rejects(channel.synthesize(input, operationContext()), { code, message: code });
  }
});

test('MiMo 对声明大小、实际响应体和解码后的音频分别设限', async () => {
  let declaredBodyCancelled = false;
  const declaredOversize = new Response(
    new ReadableStream({
      cancel() {
        declaredBodyCancelled = true;
      },
    }),
    { headers: { 'Content-Length': '99999999' } },
  );
  const declared = createMimoChannel(async () => declaredOversize);
  await assert.rejects(declared.synthesize(input, operationContext()), {
    code: 'speech-response-too-large',
  });
  assert.equal(declaredBodyCancelled, true);

  let actualBodyCancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const actual = createMimoChannel(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(chunk);
          },
          cancel() {
            actualBodyCancelled = true;
          },
        }),
      ),
  );
  await assert.rejects(actual.synthesize(input, operationContext()), {
    code: 'speech-response-too-large',
  });
  assert.equal(actualBodyCancelled, true);

  const decoded = createMimoChannel(async () =>
    audioResponse(Buffer.alloc(SPEECH_MAX_AUDIO_BYTES + 1).toString('base64')),
  );
  await assert.rejects(decoded.synthesize(input, operationContext()), {
    code: 'speech-response-too-large',
  });
});
