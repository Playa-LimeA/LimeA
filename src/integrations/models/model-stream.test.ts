import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { protocolStream, textMessages } from '../../../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../../../tests/fixtures/read-protocol-stream.ts';
import { tool, type ModelMessage } from 'ai';
import { z } from 'zod';
import { createModelBinding, getOfferingsOfProvider, streamModelText } from './index.ts';
import type { ModelConnection, ModelTextEvent } from './index.ts';

// 判别属性是共享联合，Extract 需按成员的完整联合整体提取；filter/find 不做收窄，
// 在消费点断言到对应成员，运行时谓词保持不变。
type TextDeltaEvent = Extract<ModelTextEvent, { type: 'text-delta' | 'reasoning-delta' }>;
type LabeledEvent = Extract<
  ModelTextEvent,
  { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end' }
>;
type FinishEvent = Extract<ModelTextEvent, { type: 'finish' }>;

const offering = required(
  getOfferingsOfProvider('deepseek').find((record) => record.lifecycle === 'active'),
);
const connection: ModelConnection = {
  offeringId: offering.id,
  apiKey: 'test-only-key',
  settings: { maxOutputTokens: 128 },
};
const messages: ModelMessage[] = [{ role: 'user', content: '流式测试' }];
const encoder = new TextEncoder();

/** 目录查询返回可选值，用例要求命中后再继续断言。 */
function required<T>(value: T | undefined, message?: string): T {
  assert.ok(value, message);
  return value;
}

/** 流事件的末项一定存在，便于终态断言。 */
function last(events: ModelTextEvent[]): ModelTextEvent {
  return required(events.at(-1));
}

function frame(
  delta: Record<string, unknown> | null,
  finishReason: string | null = null,
  usage?: Record<string, unknown>,
) {
  return `data: ${JSON.stringify({
    id: 'test-stream',
    object: 'chat.completion.chunk',
    created: 1,
    model: offering.apiModelId,
    choices: delta === null ? [] : [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  })}\n\n`;
}

// 经过真实供应商的 SSE 和 UTF-8 解析，不替换 SDK 的流事件。
function response(
  text: string,
  {
    fragmentSize = 7,
    stalled = false,
    signal,
  }: { fragmentSize?: number; stalled?: boolean; signal?: AbortSignal | null | undefined } = {},
) {
  const bytes = encoder.encode(text);
  let offset = 0;
  let removeAbort = () => {};
  return new Response(
    new ReadableStream({
      start(controller) {
        if (!signal) return;
        const onAbort = () => controller.error(signal.reason);
        if (signal.aborted) onAbort();
        else {
          signal.addEventListener('abort', onAbort, { once: true });
          removeAbort = () => signal.removeEventListener('abort', onAbort);
        }
      },
      pull(controller) {
        if (offset < bytes.length) {
          controller.enqueue(bytes.slice(offset, offset + fragmentSize));
          offset += fragmentSize;
        } else if (!stalled) {
          removeAbort();
          controller.close();
        }
      },
      cancel() {
        removeAbort();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

async function collect(request: Parameters<typeof streamModelText>[0]): Promise<ModelTextEvent[]> {
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Array.fromAsync(streamModelText(request)),
      new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('调用未按时结束')), 2_000);
      }),
    ]);
  } finally {
    clearTimeout(watchdog);
  }
}

function assertTerminal(events: ModelTextEvent[], expected: ModelTextEvent) {
  const terminal = events.filter((event) => ['finish', 'error', 'aborted'].includes(event.type));
  assert.deepEqual(terminal, [expected]);
  assert.deepEqual(last(events), expected);
}

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(`${protocol}：工具参数在响应结束前到达，诊断不阻塞分块`, { timeout: 5000 }, async () => {
    const offering = getOfferingsOfProvider('minimax-cn').find(
      (item) => item.apiModelId === 'MiniMax-M3',
    );
    const frames = readProtocolStream(protocol, { file_path: 'src/notes.txt' }).split('\n\n');
    const split =
      frames.findIndex((frame) =>
        frame.includes(
          protocol === 'chat-completions'
            ? 'tool_calls'
            : protocol === 'anthropic'
              ? 'partial_json'
              : 'response.function_call_arguments.delta',
        ),
      ) + 1;
    assert.ok(split > 0);
    let release;
    let cancelled = false;
    const binding = createModelBinding(
      { ...connection, offeringId: offering.id, protocol, baseURL: 'http://127.0.0.1:8181/v1' },
      {
        fetch: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(frames.slice(0, split).join('\n\n') + '\n\n'));
                release = () => {
                  if (cancelled) return;
                  controller.enqueue(encoder.encode(frames.slice(split).join('\n\n')));
                  controller.close();
                };
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      },
    );
    const deltaReady = Promise.withResolvers<void>();
    const events = [];
    const collecting = (async () => {
      for await (const event of streamModelText({
        binding,
        messages,
        bufferPrelude: true,
        tools: { Read: tool({ inputSchema: z.object({ file_path: z.string() }) }) },
        onDiagnostic: () => {},
      })) {
        events.push(event);
        if (event.type === 'tool-input-delta') deltaReady.resolve();
      }
    })();
    let watchdog;
    try {
      await Promise.race([
        deltaReady.promise,
        new Promise((_, reject) => {
          watchdog = setTimeout(() => reject(new Error('工具参数等待完整响应才被释放')), 1000);
        }),
      ]);
      assert.ok(events.some((event) => event.type === 'tool-input-start'));
      assert.ok(!events.some((event) => event.type === 'tool-call'));
    } finally {
      clearTimeout(watchdog);
      release?.();
      await collecting;
    }
    assert.deepEqual(events.find((event) => event.type === 'tool-call').input, {
      file_path: 'src/notes.txt',
    });
    assert.equal(events.at(-1).type, 'finish');
  });
}

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(`${protocol}：真实 SDK 编码历史、认证和预算，解码中文分片与终态`, async () => {
    const record = getOfferingsOfProvider('minimax-cn').find(
      (value) => value.apiModelId === 'MiniMax-M3',
    );
    assert.ok(record);
    let request;
    const binding = createModelBinding(
      {
        offeringId: record.id,
        protocol,
        apiKey: 'protocol-test-only',
        baseURL: 'http://127.0.0.1:8181/custom/',
        settings: { maxOutputTokens: 128 },
      },
      {
        fetch: async (url, init) => {
          request = {
            url: String(url),
            headers: new Headers(init.headers),
            body: JSON.parse(init.body),
          };
          return response(protocolStream(protocol, { model: record.apiModelId }), {
            fragmentSize: 1,
          });
        },
      },
    );
    const history: ModelMessage[] = [
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '前轮答案' },
      { role: 'user', content: '继续' },
    ];
    const events = await collect({ binding, messages: history, instructions: '测试指令' });
    assert.equal(
      request.url,
      `http://127.0.0.1:8181/custom/${protocol === 'anthropic' ? 'messages' : protocol === 'responses' ? 'responses' : 'chat/completions'}`,
    );
    assert.equal(
      protocol === 'anthropic'
        ? request.headers.get('x-api-key')
        : request.headers.get('authorization'),
      protocol === 'anthropic' ? 'protocol-test-only' : 'Bearer protocol-test-only',
    );
    assert.equal(request.body.model, record.apiModelId);
    assert.equal(request.body.stream, true);
    assert.equal(request.body[protocol === 'responses' ? 'max_output_tokens' : 'max_tokens'], 128);
    assert.deepEqual(
      textMessages(request.body, protocol),
      protocol === 'anthropic' ? history : [{ role: 'system', content: '测试指令' }, ...history],
    );
    if (protocol === 'anthropic')
      assert.equal(request.body.system.map((part) => part.text).join(''), '测试指令');
    if (protocol === 'responses') {
      assert.equal(request.body.store, false);
      assert.equal(request.body.previous_response_id, undefined);
      assert.equal(request.body.conversation, undefined);
    }
    assert.equal(
      (events.filter((event) => event.type === 'text-delta') as TextDeltaEvent[])
        .map((event) => event.delta)
        .join(''),
      '你好🌱',
    );
    const final = events.at(-1) as FinishEvent;
    assert.equal(final.type, 'finish');
    assert.equal(final.finishReason, 'stop');
    assert.equal(final.usage.inputTokens, 10);
    assert.equal(final.usage.outputTokens, 3);
    assert.equal(final.usage.totalTokens, 13);
    assert.equal(
      events.filter((event) => ['finish', 'error', 'aborted'].includes(event.type)).length,
      1,
    );
  });

  test(`${protocol}：认证错误不重试或泄露正文，取消和超时保留片段`, async () => {
    let calls = 0;
    const config = { ...connection, protocol, baseURL: 'http://127.0.0.1:8181/v1' };
    const failed = await collect({
      binding: createModelBinding(config, {
        fetch: async () => {
          calls += 1;
          return Response.json(
            { error: { type: 'authentication_error', message: 'private-response-secret' } },
            { status: 401 },
          );
        },
      }),
      messages,
    });
    assert.equal(calls, 1);
    assertTerminal(failed, { type: 'error', code: 'api-error', statusCode: 401 });
    assert.ok(!JSON.stringify(failed).includes('private-response-secret'));
    for (const reason of ['cancelled', 'timeout'] as const) {
      const controller = new AbortController();
      const binding = createModelBinding(config, {
        fetch: async (_url, init) =>
          response(protocolStream(protocol, { chunks: ['保留片段'], finish: false }), {
            stalled: true,
            signal: init.signal,
          }),
      });
      const timer = reason === 'cancelled' ? setTimeout(() => controller.abort(), 40) : undefined;
      try {
        const events = await collect({
          binding,
          messages,
          signal: controller.signal,
          timeoutMs: reason === 'timeout' ? 40 : 1_000,
        });
        assert.ok(
          events.some((event) => event.type === 'text-delta' && event.delta === '保留片段'),
        );
        assertTerminal(events, { type: 'aborted', reason });
      } finally {
        clearTimeout(timer);
      }
    }
  });

  test(`${protocol}：缺少协议终态的断流不能把部分回答标为完成`, async () => {
    const binding = createModelBinding(
      { ...connection, protocol, baseURL: 'http://localhost:8123/v1' },
      {
        fetch: async () =>
          response(protocolStream(protocol, { chunks: ['部分回答'], finish: false })),
      },
    );
    const events = await collect({ binding, messages });
    assert.ok(events.some((event) => event.type === 'text-delta' && event.delta === '部分回答'));
    assert.equal(events.at(-1).type, 'error');
    assert.equal(
      events.some((event) => event.type === 'finish'),
      false,
    );
    if (protocol !== 'chat-completions') {
      const ending = events.at(-1);
      assert.equal(ending.type, 'error');
      if (ending.type !== 'error') return;
      assert.equal(ending.finishReason, 'interrupted');
      assert.equal(ending.usage?.totalTokens, null);
      assert.equal(ending.rawFinishReason, undefined);
      assert.equal('responseMessages' in ending, false);
    }
  });
}

for (const protocol of ['anthropic', 'responses'] as const)
  for (const reason of ['cancelled', 'timeout'] as const)
    test(`${protocol} 断流终态消费前${reason}优先，不转为协议失败`, async () => {
      const controller = new AbortController();
      const binding = createModelBinding(
        { ...connection, protocol },
        {
          fetch: async () =>
            response(protocolStream(protocol, { chunks: ['保留内容'], finish: false })),
        },
      );
      const events: ModelTextEvent[] = [];
      for await (const event of streamModelText({
        binding,
        messages,
        signal: controller.signal,
        timeoutMs: 100,
      })) {
        events.push(event);
        if (event.type === 'text-delta') {
          if (reason === 'cancelled') controller.abort();
          else await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      assertTerminal(events, { type: 'aborted', reason });
    });

test('真实验证命令遇到无协议终态的本地响应返回失败退出码', { timeout: 10000 }, async () => {
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    requests++;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(protocolStream('chat-completions', { chunks: ['部分回答'], finish: false }));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../../../scripts/smoke-model-stream.mjs', import.meta.url))],
      {
        windowsHide: true,
        timeout: 8000,
        env: {
          ...process.env,
          DEEPSEEK_API_KEY: 'test-only',
          DEEPSEEK_MODEL: offering.apiModelId,
          DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
        },
      },
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 1, output);
    assert.equal(requests, 1);
    assert.match(output, /部分回答/);
    assert.match(output, /invalid-response/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

for (const offeringId of ['minimax-cn-coding-plan/MiniMax-M3.1-Flash', 'deepseek/deepseek-flash']) {
  test(`${offeringId}：Responses 原始思考正文按顺序完整解码，不改变无状态请求`, async () => {
    const captured: Record<string, unknown>[] = [];
    const reasoning = ['先核实中文🌱', '再确认结论'];
    const binding = createModelBinding(
      { ...connection, offeringId, protocol: 'responses', baseURL: 'http://localhost:8123/v1' },
      {
        fetch: async (_url, init) => {
          captured.push(JSON.parse(init.body));
          return response(
            protocolStream('responses', { reasoning, reasoningFormat: 'text', chunks: ['答案'] }),
            { fragmentSize: 1 },
          );
        },
      },
    );
    const tools = { Read: tool({ inputSchema: z.object({ file_path: z.string() }) }) };
    const events = await collect({ binding, messages, tools });
    const deltas = events.filter((event) => event.type === 'reasoning-delta') as TextDeltaEvent[];
    assert.deepEqual(
      deltas.map((event) => event.delta),
      reasoning,
    );
    assert.equal(events.filter((event) => event.type === 'reasoning-start').length, 1);
    assert.equal(events.filter((event) => event.type === 'reasoning-end').length, 1);
    assert.ok(events.some((event) => event.type === 'text-delta' && event.delta === '答案'));
    const finish = last(events) as FinishEvent;
    assert.equal(finish.type, 'finish');
    assert.ok(finish.responseMessages?.length);
    assert.equal(captured[0].store, false);
    assert.equal(captured[0].previous_response_id, undefined);
    assert.equal(captured[0].conversation, undefined);
  });
}

test('Responses 原始思考的半截流仍可取消，不能伪造正常结束', async () => {
  const controller = new AbortController();
  const binding = createModelBinding(
    { ...connection, offeringId: 'deepseek/deepseek-flash', protocol: 'responses' },
    {
      fetch: async (_url, init) =>
        response(
          protocolStream('responses', {
            reasoning: '尚未完成的推理',
            reasoningFormat: 'text',
            chunks: [],
            finish: false,
          }),
          { fragmentSize: 1, stalled: true, signal: init.signal },
        ),
    },
  );
  const events: ModelTextEvent[] = [];
  for await (const event of streamModelText({ binding, messages, signal: controller.signal })) {
    events.push(event);
    if (event.type === 'reasoning-delta') controller.abort();
  }
  assert.ok(events.some((event) => event.type === 'reasoning-delta'));
  assertTerminal(events, { type: 'aborted', reason: 'cancelled' });
});

test('分段协议与中文字符由 SDK 解析，正文、推理和最终用量只报告一次', async () => {
  let request;
  const usage = {
    prompt_tokens: 10,
    completion_tokens: 8,
    total_tokens: 18,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens_details: { reasoning_tokens: 5 },
  };
  const binding = createModelBinding(connection, {
    fetch: async (_url, init) => {
      request = JSON.parse(init.body);
      return response(
        frame({ role: 'assistant', reasoning_content: '先想一想' }) +
          frame({ content: '你' }) +
          frame({ content: '好🌱' }) +
          frame({}, 'stop') +
          frame(null, null, usage) +
          'data: [DONE]\n\n',
        { fragmentSize: 1 },
      );
    },
  });
  const events = await collect({ binding, messages, instructions: '测试指令' });
  assert.equal(request.model, offering.apiModelId);
  assert.equal(request.stream, true);
  assert.deepEqual(request.stream_options, { include_usage: true });
  assert.equal(request.max_tokens, 128);
  assert.deepEqual(request.messages, [{ role: 'system', content: '测试指令' }, ...messages]);
  assert.equal(events[0].type, 'start');
  assert.deepEqual(
    (events.filter((event) => event.type === 'text-delta') as TextDeltaEvent[]).map(
      (event) => event.delta,
    ),
    ['你', '好🌱'],
  );
  assert.deepEqual(
    (events.filter((event) => event.type === 'reasoning-delta') as TextDeltaEvent[]).map(
      (event) => event.delta,
    ),
    ['先想一想'],
  );
  for (const kind of ['text', 'reasoning'] as const) {
    const start = events.find((event) => event.type === `${kind}-start`) as LabeledEvent;
    assert.ok(start);
    assert.equal(
      (events.find((event) => event.type === `${kind}-end`) as LabeledEvent).id,
      start.id,
    );
    assert.ok(
      (events.filter((event) => event.type === `${kind}-delta`) as TextDeltaEvent[]).every(
        (event) => event.id === start.id,
      ),
    );
  }
  assertTerminal(events, {
    type: 'finish',
    finishReason: 'stop',
    rawFinishReason: 'stop',
    usage: {
      inputTokens: 10,
      outputTokens: 8,
      totalTokens: 18,
      reasoningTokens: 5,
      cacheReadTokens: 4,
      cacheWriteTokens: null,
    },
  });
});

test('输出预算耗尽保留 length 原因，供应商缺失用量保持未知', async () => {
  const binding = createModelBinding(connection, {
    fetch: async () => response(frame({ content: '未完' }) + frame({}, 'length')),
  });
  const events = await collect({ binding, messages });
  assertTerminal(events, {
    type: 'finish',
    finishReason: 'length',
    rawFinishReason: 'length',
    usage: {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    },
  });
});

test('认证或服务失败只请求一次，错误事件不带密钥和供应商正文', async (context) => {
  const consoleError = context.mock.method(console, 'error', () => {});
  const secret = 'test-secret-do-not-echo';
  for (const status of [401, 503]) {
    let requests = 0;
    const binding = createModelBinding(connection, {
      fetch: async () => {
        requests += 1;
        return Response.json({ error: { message: secret, type: 'test' } }, { status });
      },
    });
    const events = await collect({ binding, messages });
    assert.equal(requests, 1);
    assertTerminal(events, { type: 'error', code: 'api-error', statusCode: status });
    assert.ok(!JSON.stringify(events).includes(secret));
    assert.ok(!JSON.stringify(events).includes(connection.apiKey));
  }
  assert.equal(consoleError.mock.calls.length, 0, 'SDK 原始错误不能绕过安全诊断直接打印');
});

test('流内错误保留已收到的正文，不重试也不报告完成', async () => {
  let requests = 0;
  const binding = createModelBinding(connection, {
    fetch: async () => {
      requests += 1;
      return response(
        frame({ content: '已收到' }) + 'data: {"error":{"message":"test-secret-do-not-echo"}}\n\n',
      );
    },
  });
  const events = await collect({ binding, messages });
  assert.equal(requests, 1);
  assert.deepEqual(
    (events.filter((event) => event.type === 'text-delta') as TextDeltaEvent[]).map(
      (event) => event.delta,
    ),
    ['已收到'],
  );
  assertTerminal(events, { type: 'error', code: 'request-failed' });
  assert.ok(!JSON.stringify(events).includes('test-secret-do-not-echo'));
});

test('连接被截断而没有结束原因时不能把部分正文当作完成', async () => {
  const binding = createModelBinding(connection, {
    fetch: async () => response(frame({ content: '只有一半' })),
  });
  const events = await collect({ binding, messages });
  assert.ok(events.some((event) => event.type === 'text-delta' && event.delta === '只有一半'));
  assertTerminal(events, { type: 'error', code: 'invalid-response' });
});

test('用户取消会中断正在读取的响应，保留此前的正文', { timeout: 5_000 }, async () => {
  const controller = new AbortController();
  let fetchSignal;
  const binding = createModelBinding(connection, {
    fetch: async (_url, init) => {
      fetchSignal = init.signal;
      return response(frame({ content: '已收到' }), { stalled: true, signal: init.signal });
    },
  });
  const events = [];
  for await (const event of streamModelText({ binding, messages, signal: controller.signal })) {
    events.push(event);
    if (event.type === 'text-delta') controller.abort(new Error('用户原因中可能包含敏感值'));
  }
  assert.equal(fetchSignal.aborted, true);
  assertTerminal(events, { type: 'aborted', reason: 'cancelled' });
  assert.ok(!JSON.stringify(events).includes('敏感值'));
});

test('总时限包含等待正文，超时会中断网络流', async () => {
  let fetchSignal;
  const binding = createModelBinding(connection, {
    fetch: async (_url, init) => {
      fetchSignal = init.signal;
      return response('', { stalled: true, signal: init.signal });
    },
  });
  const events = await collect({ binding, messages, timeoutMs: 30 });
  assert.equal(fetchSignal.aborted, true);
  assertTerminal(events, { type: 'aborted', reason: 'timeout' });
});

test('连接前已经取消或关闭流式能力时不会发送请求', async () => {
  let requests = 0;
  const binding = createModelBinding(connection, {
    fetch: async () => {
      requests += 1;
      throw new Error('不应请求');
    },
  });
  assert.deepEqual(await collect({ binding, messages, signal: AbortSignal.abort('不传播原因') }), [
    { type: 'aborted', reason: 'cancelled' },
  ]);
  const disabled = createModelBinding({ ...connection, userDisabled: ['streaming'] });
  assert.deepEqual(await collect({ binding: disabled, messages }), [
    { type: 'error', code: 'streaming-unavailable' },
  ]);
  assert.equal(requests, 0);
});

test('消费方提前退出迭代也会取消底层请求', { timeout: 5_000 }, async () => {
  let fetchSignal;
  const binding = createModelBinding(connection, {
    fetch: async (_url, init) => {
      fetchSignal = init.signal;
      return response(frame({ content: '已收到' }), { stalled: true, signal: init.signal });
    },
  });
  for await (const event of streamModelText({ binding, messages })) {
    if (event.type === 'text-delta') break;
  }
  assert.equal(fetchSignal.aborted, true);
});

test('模型意外返回工具调用时明确失败，不执行或吞掉工具', async () => {
  const binding = createModelBinding(connection, {
    fetch: async () =>
      response(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call-1',
              type: 'function',
              function: { name: 'write_file', arguments: '{"path":"a.txt"}' },
            },
          ],
        }) + frame({}, 'tool_calls'),
      ),
  });
  const events = await collect({ binding, messages });
  assertTerminal(events, { type: 'error', code: 'unexpected-output' });
});

test('真实请求入口可离线列目录，缺少凭据时明确退出且不回显无效参数', () => {
  const env = { ...process.env };
  delete env.DEEPSEEK_API_KEY;
  delete env.DEEPSEEK_MODEL;
  const script = new URL('../../../scripts/smoke-model-stream.mjs', import.meta.url);
  const run = (args) =>
    spawnSync(process.execPath, [fileURLToPath(script), ...args], {
      env,
      encoding: 'utf8',
      timeout: 5_000,
    });
  const listed = run(['--list']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.stdout.includes(offering.apiModelId));
  const missing = run([]);
  assert.equal(missing.status, 1);
  assert.ok(missing.stderr.includes('DEEPSEEK_API_KEY'));
  const invalid = run(['--test-secret-do-not-echo']);
  assert.equal(invalid.status, 1);
  assert.ok(!invalid.stderr.includes('test-secret-do-not-echo'));
});

test('收到正文后网络读取失败时保留部分结果，不重发请求', { timeout: 5_000 }, async () => {
  const diagnostics = [];
  let fail;
  let requests = 0;
  const binding = createModelBinding(connection, {
    fetch: async () => {
      requests += 1;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(frame({ content: '已收到' })));
            fail = () => controller.error(new TypeError('test-secret-network-error'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const events = [];
  for await (const event of streamModelText({
    binding,
    messages,
    onDiagnostic: (event, detail) => diagnostics.push({ event, detail }),
  })) {
    events.push(event);
    if (event.type === 'text-delta') fail();
  }
  assert.equal(requests, 1);
  assert.ok(events.some((event) => event.type === 'text-delta' && event.delta === '已收到'));
  assertTerminal(events, { type: 'error', code: 'request-failed' });
  assert.ok(!JSON.stringify(events).includes('test-secret-network-error'));
  assert.ok(diagnostics.some(({ event }) => event === 'sdk.error' || event === 'sdk.catch'));
  assert.ok(diagnostics.some(({ event }) => event === 'sdk.close'));
});

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(
    `${protocol}：插件工具重试沿真实协议发送，思考协议不强制选择`,
    { timeout: 5000 },
    async () => {
      const selected = required(
        getOfferingsOfProvider('minimax-cn').find((item) => item.apiModelId === 'MiniMax-M3'),
      );
      const name = 'plugin_0123456789abcdef_start';
      let wire: Record<string, unknown> = {};
      const binding = createModelBinding(
        { ...connection, offeringId: selected.id, protocol, baseURL: 'http://127.0.0.1:8181/v1' },
        {
          fetch: async (_url, init) => {
            wire = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return response(readProtocolStream(protocol, {}, { name }));
          },
        },
      );
      const events = await collect({
        binding,
        messages,
        instructions: '请调用当前游戏工具。',
        tools: { [name]: tool({ description: '开始游戏', inputSchema: z.object({}) }) },
        toolChoice: { type: 'tool', toolName: name },
      });
      assert.equal(last(events).type, 'finish');
      assert.ok(events.some((event) => event.type === 'tool-call' && event.name === name));
      assert.deepEqual(
        wire.tool_choice,
        protocol === 'anthropic'
          ? { type: 'auto' }
          : protocol === 'responses'
            ? { type: 'function', name }
            : { type: 'function', function: { name } },
      );
    },
  );
}
