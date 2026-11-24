import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';
import { createMiniMaxProvider } from './minimax.ts';
import { DEFAULT_SPEECH_CONFIG } from '../../shared/contracts/speech.ts';
import { markdownToSpeechText } from './markdown-to-speech-text.ts';
import { enhanceMiniMaxText } from './minimax-vocal-enhancer.ts';

async function server(t: test.TestContext, run: (socket: WebSocket) => void) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  wss.on('connection', (socket, req) => {
    assert.equal(req.headers.authorization, 'Bearer local-test-key');
    run(socket);
  });
  await once(wss, 'listening');
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
  const address = wss.address();
  assert.ok(address && typeof address !== 'string');
  return createMiniMaxProvider({ socketUrl: 'ws://127.0.0.1:' + address.port, timeoutMs: 500 });
}
const input = (signal = new AbortController().signal) => ({
  config: { ...DEFAULT_SPEECH_CONFIG, voiceId: 'test-voice' },
  text: '你好',
  apiKey: 'local-test-key',
  signal,
  onChunk: (_chunk: Uint8Array) => {},
});

test('音色查询按官方全量接口读取三类音色，没有名称时保留稳定音色 ID', async () => {
  const provider = createMiniMaxProvider({
    fetch: (async (url, options) => {
      assert.equal(url, 'https://api.minimax.cn/v1/get_voice');
      assert.deepEqual(JSON.parse(String(options?.body)), { voice_type: 'all' });
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer list-test-key');
      assert.equal(new Headers(options?.headers).get('Content-Type'), 'application/json');
      return Response.json({
        system_voice: [
          {
            voice_id: 'system-one',
            voice_name: '沉稳男声',
            description: ['普通话'],
            created_time: '1970-01-01',
          },
        ],
        voice_cloning: [{ voice_id: 'cloned-one', description: [] }],
        voice_generation: [{ voice_id: 'generated-one' }],
        base_resp: { status_code: 0 },
      });
    }) as typeof fetch,
  });
  const voices = await provider.listVoices({
    apiKey: 'list-test-key',
    signal: new AbortController().signal,
  });
  assert.deepEqual(
    voices.map((v) => [v.providerId, v.voiceId, v.name, v.kind]),
    [
      ['limea.minimax', 'system-one', '沉稳男声', 'system'],
      ['limea.minimax', 'cloned-one', 'cloned-one', 'cloned'],
      ['limea.minimax', 'generated-one', 'generated-one', 'generated'],
    ],
  );
  assert.deepEqual(voices[0].description, ['普通话']);
  assert.equal(voices[1].createdTime, null);
});

test('音色查询不把异常、缺失字段和重复标识当成有效空列表', async () => {
  let response: unknown = { base_resp: { status_code: 1004 } };
  const provider = createMiniMaxProvider({
    fetch: (async () => Response.json(response)) as typeof fetch,
  });
  const args = { apiKey: 'list-test-key', signal: new AbortController().signal };
  await assert.rejects(provider.listVoices(args), { code: 'minimax-1004' });
  response = { base_resp: { status_code: 0 } };
  await assert.rejects(provider.listVoices(args), { code: 'speech-invalid-response' });
  response = {
    system_voice: [{ voice_id: 'same' }, { voice_id: 'same' }],
    base_resp: { status_code: 0 },
  };
  await assert.rejects(provider.listVoices(args), { code: 'speech-invalid-response' });
  response = {
    system_voice: [],
    voice_cloning: [],
    voice_generation: [],
    base_resp: { status_code: 0 },
  };
  assert.deepEqual(await provider.listVoices(args), []);
});

test('MiniMax 真实本机连接按握手顺序发送配置、文本，保留全部音频分块', async (t) => {
  const events: string[] = [];
  const provider = await server(t, (socket) => {
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      events.push(msg.event);
      if (msg.event === 'task_start') {
        assert.equal(msg.voice_setting.voice_id, 'test-voice');
        assert.equal(msg.audio_setting.format, 'mp3');
        socket.send(JSON.stringify({ event: 'task_started' }));
      } else if (msg.event === 'task_continue') {
        assert.equal(msg.text, '你好');
        socket.send(JSON.stringify({ data: { audio: '0102' } }));
        socket.send(JSON.stringify({ data: { audio: '0304' }, is_final: true }));
      }
    });
    socket.send(JSON.stringify({ event: 'connected_success' }));
  });
  const chunks: number[][] = [];
  const audio = await provider.synthesize({
    ...input(),
    onChunk: (value) => chunks.push([...value]),
  });
  assert.deepEqual([...audio], [1, 2, 3, 4]);
  assert.deepEqual(chunks, [
    [1, 2],
    [3, 4],
  ]);
  assert.deepEqual(events.slice(0, 2), ['task_start', 'task_continue']);
});

test('MiniMax 错误优先于 final，不能把被拒的响应当成功音频', async (t) => {
  const provider = await server(t, (socket) =>
    socket.send(
      JSON.stringify({
        is_final: true,
        data: { audio: '01' },
        base_resp: { status_code: 1008, status_msg: 'secret server message' },
      }),
    ),
  );
  await assert.rejects(provider.synthesize(input()), { code: 'minimax-1008' });
});

test('MiniMax 中断、无效响应和无响应都明确失败', async (t) => {
  const interrupted = await server(t, (socket) => socket.close());
  await assert.rejects(interrupted.synthesize(input()), { code: 'speech-stream-interrupted' });
  const invalid = await server(t, (socket) => socket.send('not json'));
  await assert.rejects(invalid.synthesize(input()), { code: 'speech-invalid-response' });
  const silent = await server(t, () => {});
  await assert.rejects(silent.synthesize(input()), { code: 'speech-timeout' });
});

test('MiniMax 取消会终止真实连接，不等待供应商完成', async (t) => {
  const connected = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const provider = await server(t, (socket) => {
    connected.resolve();
    socket.on('close', () => closed.resolve());
  });
  const controller = new AbortController();
  const synthesis = provider.synthesize(input(controller.signal));
  await connected.promise;
  controller.abort();
  await assert.rejects(synthesis, { code: 'speech-cancelled' });
  await closed.promise;
});

test('上传与复刻复用标准 HTTP 请求，错误不泄露服务端正文', async () => {
  const calls: string[] = [];
  const provider = createMiniMaxProvider({
    fetch: (async (url, options) => {
      calls.push(String(url));
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer local-test-key');
      assert.equal(options?.redirect, 'error');
      if (String(url).endsWith('/upload')) {
        assert.ok(options?.body instanceof FormData);
        assert.equal(options.body.get('purpose'), 'voice_clone');
        return Response.json({ file: { file_id: '1234' }, base_resp: { status_code: 0 } });
      }
      const body = JSON.parse(String(options?.body));
      assert.equal(body.file_id, 1234);
      assert.equal(body.voice_id, 'LimeVoice001');
      return Response.json({ base_resp: { status_code: 0 } });
    }) as typeof fetch,
  });
  const common = { apiKey: 'local-test-key', signal: new AbortController().signal };
  assert.equal(
    await provider.upload({ ...common, audio: Uint8Array.of(1), name: 'voice.wav' }),
    '1234',
  );
  assert.deepEqual(
    await provider.clone({
      ...common,
      requestId: crypto.randomUUID(),
      fileId: '1234',
      voiceId: 'LimeVoice001',
      text: '你好',
      model: 'speech-2.8-turbo',
    }),
    { voiceId: 'LimeVoice001' },
  );
  assert.equal(calls.length, 2);
  await assert.rejects(
    provider.clone({
      ...common,
      requestId: crypto.randomUUID(),
      fileId: '999999999999999999',
      voiceId: 'LimeVoice001',
      text: '你好',
      model: 'speech-2.8-turbo',
    }),
    { code: 'speech-invalid-input' },
  );
});

test('朗读清理不读出代码、图片地址和 Markdown 标记，语气增强开关可关闭', () => {
  const text = markdownToSpeechText(
    '# 你好\n\n这是 **正文**，看[文档](https://secret.example/token)。\n\n![图片](https://private.example/image)\n\n~~~ts\nSECRET_CODE();\n~~~',
  ).text;
  assert.match(text, /你好/);
  assert.match(text, /正文/);
  assert.doesNotMatch(text, /https:|SECRET_CODE|\*\*/);
  assert.equal(enhanceMiniMaxText('哈哈，开始了', { enabled: false }), '哈哈，开始了');
});

test('朗读提示按回复语言使用昵称，空昵称时省略称呼', () => {
  const table = (count: number) =>
    ['| Fruit |', '| --- |', ...Array.from({ length: count }, () => '| Apple |')].join('\n');
  const markdown = [table(5), '~~~js\ncode()\n~~~', '$$\\int x$$', '$$x^2 + 1$$'].join('\n\n');
  assert.equal(
    markdownToSpeechText(markdown, { nickname: ' 小林 ', replyLanguage: 'zh-CN' }).text,
    '小林，请查看下面的表格。 小林，请查看下面的 JavaScript 代码块。 小林，请查看下面的公式。 x 的平方 加 1。',
  );
  assert.equal(
    markdownToSpeechText(markdown, { nickname: 'Alex', replyLanguage: 'en-US' }).text,
    'Alex, please see the table below. Alex, please see the JavaScript code block below. Alex, please see the formula below. x squared plus 1.',
  );
  assert.equal(
    markdownToSpeechText(markdown, { nickname: ' ', replyLanguage: 'en-US' }).text,
    'Please see the table below. Please see the JavaScript code block below. Please see the formula below. x squared plus 1.',
  );
  assert.equal(
    markdownToSpeechText(table(4), { replyLanguage: 'en-US' }).text,
    'Row 1, Fruit is Apple. Row 2, Fruit is Apple. Row 3, Fruit is Apple. Row 4, Fruit is Apple.',
  );
});

test('跟随对话时根据正文选择朗读提示语言，忽略代码块和链接地址', () => {
  const markdown = [
    'See the **example** at https://example.com/中文地址中文地址。',
    '~~~js\n// 代码注释代码注释代码注释代码注释\n~~~',
  ].join('\n\n');
  assert.equal(
    markdownToSpeechText(markdown, { replyLanguage: 'auto' }).text,
    'See the example at a link. Please see the JavaScript code block below.',
  );
  assert.equal(
    markdownToSpeechText('下面是示例\n\n~~~\nlongEnglishIdentifier\n~~~', { replyLanguage: 'auto' })
      .text,
    '下面是示例。 请查看下面的代码块。',
  );
  assert.equal(
    markdownToSpeechText('~~~\ncode()\n~~~', { replyLanguage: 'auto' }).text,
    'Please see the code block below.',
  );
});
