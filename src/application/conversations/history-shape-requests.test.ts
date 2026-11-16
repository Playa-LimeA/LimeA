import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createChatService } from './chat-service.ts';
import { createCommandAuthorization } from './command-authorization.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';

const sse = (type: string | null, value: unknown) =>
  `${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(value)}\n\n`;

/** 普通文本 + 一次响应里的两个本地读文件调用，三种协议的线上格式。 */
function textAndTwoCalls(protocol: string, paths: [string, string]): string {
  const lead = '先读两个文件。';
  const args = paths.map((path) => JSON.stringify({ file_path: path }));
  if (protocol === 'chat-completions') {
    const frame = (delta: unknown, finish_reason: string | null = null) =>
      sse(null, {
        id: 'two-calls',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test',
        choices: [{ index: 0, delta, finish_reason }],
      });
    return (
      frame({ role: 'assistant', content: lead }) +
      args
        .map((value, index) =>
          frame({
            tool_calls: [
              {
                index,
                id: `call-${index}`,
                type: 'function',
                function: { name: 'Read', arguments: value },
              },
            ],
          }),
        )
        .join('') +
      frame({}, 'tool_calls') +
      'data: [DONE]\n\n'
    );
  }
  if (protocol === 'anthropic') {
    const block = (index: number, start: unknown, delta: unknown) =>
      sse('content_block_start', { type: 'content_block_start', index, content_block: start }) +
      sse('content_block_delta', { type: 'content_block_delta', index, delta }) +
      sse('content_block_stop', { type: 'content_block_stop', index });
    return (
      sse('message_start', {
        type: 'message_start',
        message: {
          id: 'two-calls',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      }) +
      block(0, { type: 'text', text: '' }, { type: 'text_delta', text: lead }) +
      args
        .map((value, index) =>
          block(
            index + 1,
            { type: 'tool_use', id: `call-${index}`, name: 'Read', input: {} },
            { type: 'input_json_delta', partial_json: value },
          ),
        )
        .join('') +
      sse('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 20 },
      }) +
      sse('message_stop', { type: 'message_stop' })
    );
  }
  const message = {
    id: 'msg-lead',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: lead, annotations: [] }],
  };
  const calls = args.map((value, index) => ({
    id: `fc-${index}`,
    type: 'function_call',
    call_id: `call-${index}`,
    name: 'Read',
    arguments: value,
    status: 'completed',
  }));
  const item = (output_index: number, value: Record<string, unknown>) =>
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      output_index,
      item: { ...value, status: 'in_progress', ...('content' in value ? { content: [] } : {}) },
    }) +
    (value['type'] === 'message'
      ? sse('response.output_text.delta', {
          type: 'response.output_text.delta',
          item_id: value['id'],
          output_index,
          content_index: 0,
          delta: lead,
        })
      : '') +
    sse('response.output_item.done', {
      type: 'response.output_item.done',
      output_index,
      item: value,
    });
  return (
    sse('response.created', {
      type: 'response.created',
      response: {
        id: 'two-calls',
        object: 'response',
        created_at: 1,
        model: 'test',
        status: 'in_progress',
        output: [],
      },
    }) +
    [message, ...calls].map((value, index) => item(index, value)).join('') +
    sse('response.completed', {
      type: 'response.completed',
      response: {
        id: 'two-calls',
        object: 'response',
        created_at: 1,
        model: 'test',
        status: 'completed',
        output: [message, ...calls],
        usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      },
    })
  );
}

type Body = {
  messages?: { role: string; content: unknown }[];
  input?: Record<string, unknown>[];
};
/** 把请求体摊平成有序条目，Anthropic 再细分到内容块，便于比较公共前缀。 */
function entries(protocol: string, body: Body): string[] {
  if (protocol === 'responses') return (body.input ?? []).map((item) => JSON.stringify(item));
  return (body.messages ?? []).flatMap((message) =>
    protocol === 'anthropic' && Array.isArray(message.content)
      ? message.content.map((block) => `${message.role}:${JSON.stringify(block)}`)
      : [`${message.role}:${JSON.stringify(message.content)}`],
  );
}

const offering = getOfferingsOfProvider('deepseek').find(
  (record) => record.apiModelId === 'deepseek-v4-pro',
);

for (const protocol of ['anthropic', 'chat-completions', 'responses'] as const) {
  test(`跨轮历史与轮内续传前缀一致：${protocol}`, { timeout: 30000 }, async (t) => {
    assert.ok(offering);
    const directory = await mkdtemp(join(tmpdir(), 'limea-history-shape-'));
    const paths: [string, string] = [join(directory, 'alpha.md'), join(directory, 'beta.md')];
    await writeFile(paths[0], 'alpha');
    await writeFile(paths[1], 'beta');
    const database = await openDatabase({
      databasePath: join(directory, 'shape.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    const store = database.store as unknown as ConversationStore;
    const bodies: Body[] = [];
    const replies = [
      textAndTwoCalls(protocol, paths),
      protocolStream(protocol, { chunks: ['两份都读完了。'] }),
      protocolStream(protocol, { chunks: ['好。'] }),
    ];
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const commandAuthorization = createCommandAuthorization(store);
    const finished = new Map<string, PromiseWithResolvers<void>>();
    const runs = createRunController({
      store,
      tools: {
        store,
        definitions: [createReadTool(createFileReader())],
        authorize: (run, execution, signal, pending) =>
          permissions.authorize(run, execution, signal, pending),
        modelContext: (run) => commandAuthorization.modelContext(run),
      },
      emit(event) {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.get(event.runId)?.resolve();
      },
    });
    const chat = createChatService({
      conversations: store,
      runs,
      createModelDriver: (connection, level, profile, shell, _runId, _plan, mode, variant) =>
        createModelDriver(
          connection,
          level,
          {
            fetch: async (_url, init) => {
              bodies.push(JSON.parse(String(init?.body)) as Body);
              return new Response(replies[bodies.length - 1], {
                headers: { 'content-type': 'text/event-stream' },
              });
            },
          },
          profile,
          shell,
          undefined,
          undefined,
          undefined,
          mode,
          variant,
        ),
    });
    t.after(async () => {
      await chat.dispose();
      database.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const sessionId = `shape-${protocol}`;
    await store.createSession({ sessionId, title: sessionId });
    database.store.setSessionWorkspace({ sessionId, workspaceRoot: directory });
    for (const [index, content] of ['读两个文件', '谢谢'].entries()) {
      const { run } = await chat.startRun(
        { sessionId, requestKey: `turn-${index}`, content, permissionMode: 'full' },
        {
          offeringId: offering.id,
          apiKey: 'history-shape-test-only',
          protocol,
          baseURL: 'http://127.0.0.1:8199/shape',
          settings: { maxOutputTokens: 256 },
        },
      );
      const done = Promise.withResolvers<void>();
      finished.set(run.runId, done);
      if ((await store.getRun(run.runId))?.status === 'running') await done.promise;
      assert.equal((await store.getRun(run.runId))?.status, 'completed', `第 ${index + 1} 轮`);
    }
    assert.equal(bodies.length, 3, '第 1 轮两步、第 2 轮一步');
    // 第 1 轮第 2 步：历史 + 两个调用及结果 + 本步运行时提示。
    const previous = entries(protocol, bodies[1]!);
    const current = entries(protocol, bodies[2]!);
    const notice = previous.findIndex((entry) => entry.includes('Runtime notice'));
    assert.ok(notice > 0, '上一请求末尾带运行时提示');
    assert.ok(
      previous.slice(notice).every((entry) => entry.includes('Runtime notice')),
      '运行时提示都在末尾',
    );
    assert.deepEqual(
      current.slice(0, notice),
      previous.slice(0, notice),
      '第 2 轮开头逐字节包含第 1 轮除运行时提示外的全部内容',
    );
  });
}
