import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../bootstrap/model-driver.ts';
import { createRunController, type RunEvent } from '../../harness/index.ts';
import type { RunStore } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

type Block = { type: string; text?: string; cache_control?: unknown; [key: string]: unknown };
interface AnthropicBody {
  system?: Block[];
  tools?: Block[];
  messages: { role: string; content: string | Block[] }[];
}
type Finished = Extract<RunEvent, { type: 'run-finished' | 'run-unconfirmed' }>;

const sse = (type: string, value: unknown) => `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;

/** 一次响应里同时返回两个读文件调用，验证同轮续传的前缀一致。 */
function twoToolCalls(): string {
  const call = (index: number, id: string, path: string) =>
    sse('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id, name: 'Read', input: {} },
    }) +
    sse('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: path }) },
    }) +
    sse('content_block_stop', { type: 'content_block_stop', index });
  return (
    sse('message_start', {
      type: 'message_start',
      message: {
        id: 'local',
        type: 'message',
        role: 'assistant',
        model: 'local-test',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    }) +
    call(0, 'toolu_a', 'a.md') +
    call(1, 'toolu_b', 'b.md') +
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 5 },
    }) +
    sse('message_stop', { type: 'message_stop' })
  );
}

const blocks = (body: AnthropicBody) =>
  body.messages.flatMap((message, messageIndex) =>
    (typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content
    ).map((block) => ({ messageIndex, block })),
  );
const marked = (body: AnthropicBody) => [
  ...(body.system ?? []).filter((block) => block.cache_control),
  ...(body.tools ?? []).filter((block) => block.cache_control),
  ...blocks(body)
    .map(({ block }) => block)
    .filter((block) => block.cache_control),
];
const withoutMarks = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (key, child: unknown) =>
    key === 'cache_control' ? undefined : child,
  );

const anthropic = getOfferingsOfProvider('anthropic').find(
  (record) => record.apiModelId === 'claude-fable-5-1',
);
const deepseek = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
);

test('提示缓存断点只在官方渠道放在运行时提示之前，同轮续传前缀一致，其余请求不加标记', async () => {
  assert.ok(anthropic && deepseek);
  const directory = await mkdtemp(join(tmpdir(), 'limea-prompt-cache-'));
  await writeFile(join(directory, 'a.md'), 'alpha');
  await writeFile(join(directory, 'b.md'), 'beta');
  const database = await openDatabase({
    databasePath: join(directory, 'driver.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(database.store).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, database.store, args),
    ]),
  ) as unknown as RunStore & ToolStore;
  const history: ModelMessage[] = [
    { role: 'user', content: '上一轮问题' },
    { role: 'assistant', content: [{ type: 'text', text: '上一轮回答' }] },
  ];
  let notices = 0;
  const run = async (
    name: string,
    options: {
      offeringId: string;
      baseURL?: string;
      promptCache?: boolean;
      variant?: 'side-chat';
      replies: string[];
    },
  ): Promise<AnthropicBody[]> => {
    const requests: AnthropicBody[] = [];
    const model = await createModelDriver(
      {
        offeringId: options.offeringId,
        apiKey: 'prompt-cache-test-only',
        protocol: 'anthropic',
        ...(options.baseURL ? { baseURL: options.baseURL } : {}),
        settings: { maxOutputTokens: 256 },
      },
      undefined,
      {
        ...(options.promptCache === undefined ? {} : { promptCache: options.promptCache }),
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)) as AnthropicBody);
          const reply = options.replies[Math.min(requests.length, options.replies.length) - 1]!;
          return new Response(reply, { headers: { 'content-type': 'text/event-stream' } });
        },
      },
      { ...DEFAULT_USER_PROFILE, replyLanguage: 'zh-CN' },
      undefined,
      undefined,
      undefined,
      undefined,
      'work',
      options.variant,
    );
    const terminal = Promise.withResolvers<Finished>();
    const controller = createRunController({
      store,
      tools: {
        definitions: [createReadTool(createFileReader())],
        store,
        // 模拟真实装配：每步重新生成、精确到秒的设备时间提示。
        modelContext: async () => [
          { role: 'user', content: `Runtime notice (not from the user): tick ${++notices}` },
        ],
      },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          terminal.resolve(event);
      },
    });
    database.store.createSession({ sessionId: name, title: name });
    try {
      await controller.start({
        sessionId: name,
        requestKey: name,
        content: '读一下两个文件',
        modelRef: options.offeringId,
        loadHistory: async () => history,
        model,
        workspaceRoot: directory,
        permissionMode: 'full',
      });
      assert.equal((await terminal.promise).type, 'run-finished', name);
    } finally {
      await controller.dispose();
    }
    return requests;
  };
  try {
    // 官方渠道 + 开关开启：两步运行，每步一个断点，都不在运行时提示上。
    const official = await run('official', {
      offeringId: anthropic.id,
      promptCache: true,
      replies: [twoToolCalls(), protocolStream('anthropic')],
    });
    assert.equal(official.length, 2);
    for (const [index, body] of official.entries()) {
      assert.equal(marked(body).length, 1, `第 ${index + 1} 步只放一个断点`);
      const all = blocks(body);
      const notice = all.findIndex(({ block }) => String(block.text).startsWith('Runtime notice'));
      const breakpoint = all.findIndex(({ block }) => block.cache_control);
      assert.ok(
        notice > 0 && breakpoint === notice - 1,
        `第 ${index + 1} 步断点紧挨运行时提示之前`,
      );
      assert.deepEqual(all[breakpoint]!.block.cache_control, { type: 'ephemeral' });
    }
    // 第一步断点在本轮问题上；第二步断点在工具结果上。
    const [first, second] = official as [AnthropicBody, AnthropicBody];
    const firstBreakpoint = blocks(first).find(({ block }) => block.cache_control)!;
    assert.equal(firstBreakpoint.block.text, '读一下两个文件');
    assert.equal(
      blocks(second).find(({ block }) => block.cache_control)!.block.type,
      'tool_result',
    );
    // 同轮续传：第一步断点之前（含断点块）的内容，与第二步对应位置逐字节一致。
    const prefixLength = blocks(first).indexOf(firstBreakpoint) + 1;
    assert.deepEqual(
      withoutMarks(blocks(second).slice(0, prefixLength)),
      withoutMarks(blocks(first).slice(0, prefixLength)),
    );
    assert.deepEqual(withoutMarks(second.system), withoutMarks(first.system));
    assert.deepEqual(withoutMarks(second.tools), withoutMarks(first.tools));

    // 以下请求都不加标记。
    const unmarked: [string, Parameters<typeof run>[1]][] = [
      ['default-off', { offeringId: anthropic.id, replies: [protocolStream('anthropic')] }],
      [
        'custom-url',
        {
          offeringId: anthropic.id,
          promptCache: true,
          baseURL: 'http://127.0.0.1:8199/proxy',
          replies: [protocolStream('anthropic')],
        },
      ],
      [
        'compatible-vendor',
        { offeringId: deepseek.id, promptCache: true, replies: [protocolStream('anthropic')] },
      ],
      [
        'side-chat',
        {
          offeringId: anthropic.id,
          promptCache: true,
          variant: 'side-chat',
          replies: [protocolStream('anthropic')],
        },
      ],
    ];
    for (const [name, options] of unmarked) {
      const requests = await run(name, options);
      assert.ok(requests.length > 0, name);
      for (const body of requests) assert.deepEqual(marked(body), [], `${name} 不带缓存标记`);
    }
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
