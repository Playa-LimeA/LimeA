import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import { createKnowledgeContext } from './knowledge-context.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import {
  KNOWLEDGE_GUIDANCE_PREFIX,
  KNOWLEDGE_WORKING_SET_BYTES,
  knowledgeMessageBytes,
  remainingKnowledgeBudgetBytes,
  knowledgeContextFailure,
} from '../../shared/knowledge-context-budget.ts';
import {
  knowledgeReadInputSchema,
  type KnowledgeToolResult,
} from '../../shared/contracts/tools/knowledge.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { historicalToolObservation } from '../conversations/history-observations.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';

test('失败和未知知识写入的大参数可归档回查，跨轮不被96KiB永久阻断', async () => {
  const context = createKnowledgeContext({} as KnowledgeStore);
  const messages: ModelMessage[] = [];
  for (let i = 0; i < 3; i++) {
    messages.push({
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolName: 'KnowledgeWritePage',
          toolCallId: `call_${i}`,
          input: {
            action: 'stage',
            baseId: 'base',
            taskId: 'task',
            operationKey: `operation_${i}`,
            candidates: [{ content: 'x'.repeat(39000), citationIds: ['invalid'] }],
          },
        },
      ],
    });
    messages.push({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName: 'KnowledgeWritePage',
          toolCallId: `call_${i}`,
          output: {
            type: 'error-text',
            value: `knowledge-citation-invalid [knowledge-execution:execution_${i}]`,
          },
        },
      ],
    });
  }
  const original = JSON.stringify(messages);
  assert.ok(knowledgeMessageBytes(messages) > KNOWLEDGE_WORKING_SET_BYTES);
  const projected = await context.project('new_run', messages);
  assert.ok(knowledgeMessageBytes(projected) < 10000);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(projected[i * 2 + 1], messages[i * 2 + 1]);
    assert.ok(JSON.stringify(projected[i * 2]).includes(`execution_${i}`));
    assert.ok(JSON.stringify(projected[i * 2]).includes('不表示草稿已保存'));
  }
  assert.equal(JSON.stringify(messages), original);
  const unknown = await historicalToolObservation(
    { getQuestion: async () => null },
    {
      name: 'KnowledgeWritePage',
      executionId: 'unknown_execution',
      callId: 'call',
      runId: 'old_run',
      status: 'unknown',
      input: { baseId: 'base', candidates: [{ content: 'x'.repeat(48000) }] },
    } as unknown as ToolExecution,
    '',
  );
  assert.ok(JSON.stringify(unknown).includes('unknown_execution'));
  assert.ok(JSON.stringify(unknown).includes('effects remain uncertain'));
  assert.ok(Buffer.byteLength(JSON.stringify(unknown)) < 3000);
});

function toolResult(result: KnowledgeToolResult, id = 'call'): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: id,
        toolName: result.tool,
        output: { type: 'text', value: JSON.stringify(result) },
      },
    ],
  };
}
const readResult = (id: string, content: string): KnowledgeToolResult => ({
  type: 'knowledge',
  tool: 'KnowledgeRead',
  action: 'source',
  summary: '实际读取',
  receiptId: id,
  content,
});
const unpack = (m: ModelMessage) =>
  JSON.parse(
    (m.content as { output: { value: string } }[])[0]!.output.value,
  ) as KnowledgeToolResult;

test('知识预算：当前无任务读取不被静默归档，正文、搜索、输入和附加指导共同计入96KiB', async () => {
  const context = createKnowledgeContext({
    getKnowledgeReceipt: async (receiptId) => ({
      receiptId,
      runId: 'run',
      taskId: null,
      ranges: [],
    }),
  } as unknown as KnowledgeStore);
  const messages = Array.from({ length: 20 }, (_, i) =>
    toolResult(readResult('receipt' + i, 'a'.repeat(8000)), 'call' + i),
  );
  const projected = await context.project('run', messages);
  assert.equal(projected.map(unpack).filter((r) => r.archived).length, 0);
  assert.equal(
    projected.map(unpack).reduce((n, r) => n + Buffer.byteLength(r.content ?? ''), 0),
    160000,
  );
  assert.equal(remainingKnowledgeBudgetBytes({ messages: projected }), 0);
  assert.equal(
    knowledgeContextFailure({ messages: projected }),
    'knowledge-context-budget-exhausted',
  );
  const input: ModelMessage = {
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: 'write',
        toolName: 'KnowledgeWritePage',
        input: { candidates: [{ content: '中'.repeat(4000) }] },
      },
    ],
  };
  const search = toolResult({
    type: 'knowledge',
    tool: 'KnowledgeSearch',
    action: 'search',
    summary: '命中',
    data: { items: [{ excerpt: '中'.repeat(1000) }] },
  });
  const guide: ModelMessage = { role: 'user', content: KNOWLEDGE_GUIDANCE_PREFIX + 'local scope' };
  assert.ok(knowledgeMessageBytes([input]) > 12000);
  assert.ok(knowledgeMessageBytes([search]) > 3000);
  assert.ok(knowledgeMessageBytes([guide]) > 0);
  assert.equal(knowledgeMessageBytes([{ role: 'user', content: '普通文字' }]), 0);
});

test('知识投影：检查点归档与旧轮get/搜索概要保持调用配对、未决事实和回查位置', async () => {
  const range = { versionId: 'v', extractionId: 'e', blockId: 'b', start: 0, end: 100 };
  const context = createKnowledgeContext({
    getKnowledgeReceipt: async (receiptId) => ({
      receiptId,
      runId: 'run',
      taskId: 'task',
      ranges: [range],
    }),
    listKnowledgeCheckpoints: async () => ({ items: [{ ranges: [range] }], nextCursor: null }),
  } as unknown as KnowledgeStore);
  const read = toolResult(readResult('receipt', 'x'.repeat(8000)));
  const stage: ModelMessage = {
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: 'stage',
        toolName: 'KnowledgeWritePage',
        input: { action: 'stage', candidates: [{ content: 'candidate'.repeat(500) }] },
      },
    ],
  };
  const current = toolResult(
    {
      type: 'knowledge',
      tool: 'KnowledgeWritePage',
      action: 'stage',
      summary: '草稿已保存',
      runId: 'run',
      data: { changeSetId: 'change', status: 'draft' },
    },
    'stage',
  );
  const old = toolResult(
    {
      type: 'knowledge',
      tool: 'KnowledgeWritePage',
      action: 'get',
      summary: '旧候选',
      runId: 'old',
      content: 'body'.repeat(2000),
      data: { changeSetId: 'change', pageId: 'page', status: 'conflict' },
    },
    'old-get',
  );
  const search = toolResult(
    {
      type: 'knowledge',
      tool: 'KnowledgeTask',
      action: 'get',
      runId: 'old',
      summary: '存在未知操作',
      data: {
        taskId: 'task',
        changes: [{ changeSetId: 'unknown-op', status: 'unknown', note: 'n'.repeat(4000) }],
      },
    },
    'status',
  );
  const failure: ModelMessage = {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'unknown',
        toolName: 'KnowledgeWritePage',
        output: { type: 'error-text', value: 'tool-result-unknown: 核对原执行记录' },
      },
    ],
  };
  const original = JSON.stringify([read, stage, current, old, search, failure]);
  const result = await context.project('run', [read, stage, current, old, search, failure]);
  assert.equal(unpack(result[0]!).archived, true);
  assert.equal(unpack(result[0]!).receiptId, 'receipt');
  assert.ok(JSON.stringify(result[1]).includes('Persisted candidate body archived'));
  assert.equal(unpack(result[3]!).content, undefined);
  assert.match(unpack(result[3]!).summary, /KnowledgeWritePage get/);
  assert.equal((unpack(result[3]!).data as { changeSetId: string }).changeSetId, 'change');
  assert.ok(Buffer.byteLength(JSON.stringify(unpack(result[4]!).data)) < 2000);
  assert.equal((unpack(result[4]!).data as { states: { unknown: number } }).states.unknown, 1);
  assert.deepEqual(result[5], failure);
  assert.equal(JSON.stringify([read, stage, current, old, search, failure]), original);
});

test('知识预算：保守模型窗口包含输出预留与附加内容，普通轮保留原行为', () => {
  const messages: ModelMessage[] = [toolResult(readResult('r', 'a'.repeat(1000)))];
  const largeWindow = remainingKnowledgeBudgetBytes({
    messages,
    contextWindow: 10000,
    outputReserve: 1000,
  });
  const smallWindow = remainingKnowledgeBudgetBytes({
    messages,
    contextWindow: 1000,
    outputReserve: 500,
  });
  assert.ok(smallWindow < largeWindow);
  assert.equal(
    remainingKnowledgeBudgetBytes({
      messages,
      contextWindow: 1000,
      outputReserve: 500,
      observedTokens: 900,
    }),
    0,
  );
  assert.equal(
    knowledgeContextFailure({ messages, contextWindow: 1000, outputReserve: 500, toolTokens: 500 }),
    'knowledge-context-window-exhausted',
  );
  assert.equal(
    knowledgeContextFailure({
      messages: [{ role: 'user', content: 'x'.repeat(100000) }],
      contextWindow: 10,
      outputReserve: 5,
    }),
    null,
  );
});

async function harness(action: (store: ConversationStore, path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-knowledge-budget-'));
  const path = join(dir, 'db.sqlite');
  const database = await openDatabase({
    databasePath: path,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  try {
    await action(database.store as unknown as ConversationStore, path);
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
function controllerFixture(
  store: ConversationStore,
  model: ModelDriver,
  definition: ToolDefinition,
  context: ModelMessage[] = [],
) {
  const finished = Promise.withResolvers<Extract<RunEvent, { type: 'run-finished' }>>();
  const controller = createRunController({
    store,
    emit: (event) => {
      if (event.type === 'run-finished') finished.resolve(event);
    },
    tools: { store, definitions: [definition], modelContext: async () => context },
  });
  return {
    controller,
    finished,
    start: () =>
      controller.start({
        sessionId: 'session',
        requestKey: 'key',
        content: '测试知识',
        modelRef: 'test',
        createSession: true,
        model,
        loadHistory: async () => [],
      }),
  };
}

test('知识预算：同响应多次读取逐次扣额度，最终模型请求不超过96KiB', { timeout: 10000 }, async () =>
  harness(async (store) => {
    const budgets: number[] = [];
    let steps = 0;
    const definition: ToolDefinition = {
      name: 'KnowledgeRead',
      description: 'bounded read',
      inputSchema: knowledgeReadInputSchema,
      async execute(_input, scope) {
        assert.equal(typeof scope.knowledgeBudgetBytes, 'number');
        budgets.push(scope.knowledgeBudgetBytes!);
        return readResult(
          'receipt' + budgets.length,
          'a'.repeat(Math.max(0, Math.min(8000, scope.knowledgeBudgetBytes! - 1024))),
        );
      },
    };
    const model: ModelDriver = {
      toolsSupported: true,
      async *stream(request) {
        assert.ok(knowledgeMessageBytes(request.messages) <= KNOWLEDGE_WORKING_SET_BYTES);
        if (steps++ === 0) {
          for (let i = 0; i < 20; i++)
            yield {
              type: 'tool-call',
              id: 'read' + i,
              name: 'KnowledgeRead',
              input: { target: 'source', baseId: 'base', versionId: 'version' },
            };
          yield { type: 'finish', toolCalls: true };
        } else {
          yield { type: 'text-delta', delta: '已保存读取事实，继续需要新的预算。' };
          yield { type: 'finish' };
        }
      },
    };
    const f = controllerFixture(store, model, definition);
    try {
      await f.start();
      const event = await f.finished.promise;
      assert.equal(event.status, 'failed');
      assert.equal(event.errorCode, 'knowledge-context-budget-exhausted');
      assert.equal(budgets.length, 20);
      assert.ok(budgets[1]! < budgets[0]! - 8000);
      assert.ok(budgets.at(-1)! < 2048);
      assert.equal(steps, 1);
    } finally {
      await f.controller.dispose();
    }
  }),
);

test(
  '知识预算：拼接运行指导后超出窗口时不调用模型，并保存可恢复终态',
  { timeout: 10000 },
  async () =>
    harness(async (store) => {
      let requests = 0;
      const definition: ToolDefinition = {
        name: 'KnowledgeRead',
        description: 'read',
        inputSchema: knowledgeReadInputSchema,
        async execute() {
          return readResult('unused', 'unused');
        },
      };
      const model: ModelDriver = {
        toolsSupported: true,
        contextWindow: 2000,
        contextOutputReserve: 400,
        async *stream() {
          requests++;
          yield { type: 'text-delta', delta: '不应请求' };
          yield { type: 'finish' };
        },
      };
      const f = controllerFixture(store, model, definition, [
        { role: 'user', content: KNOWLEDGE_GUIDANCE_PREFIX + '中'.repeat(4000) },
      ]);
      try {
        const run = await f.start();
        const event = await f.finished.promise;
        assert.equal(requests, 0);
        assert.equal(event.status, 'failed');
        assert.equal(event.errorCode, 'knowledge-context-window-exhausted');
        assert.equal(
          (await store.getRun(run.runId))?.errorCode,
          'knowledge-context-window-exhausted',
        );
      } finally {
        await f.controller.dispose();
      }
    }),
);

test('知识预算：普通无知识轮不新增模型窗口硬拦截', { timeout: 10000 }, async () =>
  harness(async (store) => {
    let requests = 0;
    const definition: ToolDefinition = {
      name: 'KnowledgeRead',
      description: 'read',
      inputSchema: knowledgeReadInputSchema,
      async execute() {
        return readResult('unused', 'unused');
      },
    };
    const model: ModelDriver = {
      toolsSupported: true,
      contextWindow: 100,
      contextOutputReserve: 20,
      async *stream() {
        requests++;
        yield { type: 'text-delta', delta: '普通回答' };
        yield { type: 'finish' };
      },
    };
    const finished = Promise.withResolvers<Extract<RunEvent, { type: 'run-finished' }>>();
    const controller = createRunController({
      store,
      emit: (e) => {
        if (e.type === 'run-finished') finished.resolve(e);
      },
      tools: { store, definitions: [definition] },
    });
    try {
      await controller.start({
        sessionId: 'session',
        requestKey: 'key',
        content: '普通问题',
        modelRef: 'test',
        createSession: true,
        model,
        loadHistory: async () => [{ role: 'user', content: 'ordinary '.repeat(2000) }],
      });
      assert.equal((await finished.promise).status, 'completed');
      assert.equal(requests, 1);
    } finally {
      await controller.dispose();
    }
  }),
);
