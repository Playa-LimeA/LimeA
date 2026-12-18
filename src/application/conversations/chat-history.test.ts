import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { z } from 'zod';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { RunControllerOptions } from '../../harness/core/run-types.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  reduceToolResultModelView,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import { createKnowledgeContext } from '../knowledge/knowledge-context.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import { createChatService } from './chat-service.ts';

type ChatOptions = Parameters<typeof createChatService>[0];
type Request = Parameters<ModelDriver['stream']>[0];
const sessionId = 'history';

async function historyFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-chat-history-'));
  const db = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = db.store as unknown as ConversationStore & KnowledgeStore;
  const services: ReturnType<typeof createChatService>[] = [];
  t.after(async () => {
    try {
      for (const chat of services) await chat.dispose();
    } finally {
      db.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  await store.createSession({ sessionId, title: '历史交接测试' });
  db.store.setSessionWorkspace({ sessionId, workspaceRoot: directory });
  async function past(id: string, status: 'completed' | 'cancelled' = 'completed') {
    await store.beginRun({
      sessionId,
      runId: id,
      requestKey: id,
      inputMessageId: id + '-in',
      outputMessageId: id + '-out',
      content: id + '的问题',
    });
    await store.finishRun({ runId: id, revision: 1, content: id + '的回答', status });
  }
  async function start(
    options: Partial<
      Pick<
        ChatOptions,
        | 'conversations'
        | 'runtimeHistory'
        | 'projectToolHistory'
        | 'contextArchive'
        | 'measureHistory'
      >
    > = {},
    driver: ModelDriver = {
      async *stream(input) {
        yield { type: 'text-delta', delta: input.contextSummary ? '已整理的摘要' : '正常回答' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
    tools?: RunControllerOptions['tools'],
    mode: 'standard' | 'index' = 'standard',
  ) {
    const done = Promise.withResolvers<void>();
    const requests: Request[] = [];
    const errors: (Error & { code?: string })[] = [];
    const runs = createRunController({
      store,
      ...(tools ? { tools } : {}),
      readModelPreferences: async () => ({
        timeoutMs: 60_000,
        retryCount: 0,
        contextCompactionMode: mode,
        contextCompactionKeepTurns: 1,
      }),
      onDiagnostic(event, detail) {
        if (event === 'run.load-history-error' || event === 'run.catch')
          errors.push((detail as { error: Error }).error);
      },
      emit(event) {
        if (event.type === 'run-finished') done.resolve();
      },
    });
    const chat = createChatService({
      conversations: store,
      ...options,
      runs,
      createModelDriver: () => ({
        contextWindow: 4096,
        ...driver,
        async *stream(input) {
          requests.push({ ...input, messages: structuredClone(input.messages) });
          yield* driver.stream(input);
        },
      }),
    });
    services.push(chat);
    const { run } = await chat.startRun(
      { sessionId, requestKey: 'follow-up', content: '当前问题' },
      { offeringId: 'fixture', apiKey: 'local' },
    );
    await done.promise;
    return { run: (await store.getRun(run.runId))!, requests, errors };
  }
  return { db, store, past, start };
}

async function knowledgeHistory(store: ConversationStore) {
  const runId = 'past-tools';
  const messageId = 'past-tools-out';
  await store.beginRun({
    sessionId,
    runId,
    requestKey: runId,
    inputMessageId: 'past-tools-in',
    outputMessageId: messageId,
    content: '旧问题',
  });
  const parts: ChatMessagePart[] = [];
  for (const status of ['unknown', 'succeeded', 'failed'] as const) {
    const ordinal = parts.length;
    const callId = 'call-' + status;
    const input = { baseId: 'base', query: '材料' };
    parts.push({
      kind: 'tool',
      state: 'complete',
      ordinal,
      partId: status,
      text: JSON.stringify(input),
      startedAt: 1,
      endedAt: 2,
      tool: {
        name: 'KnowledgeSearch',
        executionId: status,
        stepId: status,
        callId,
        status: 'input-streaming',
        inputText: JSON.stringify(input),
        startedAt: null,
        finishedAt: null,
      },
    });
    await store.beginModelStep({ runId, stepId: status, ordinal });
    await store.beginTool({
      runId,
      stepId: status,
      partId: status,
      messageId,
      executionId: status,
      callId,
      name: 'KnowledgeSearch',
      ordinal,
      revision: ordinal + 1,
      parts,
    });
    await store.finishModelStep(status);
    await store.queueTool({ executionId: status, input });
    await store.claimTool(status);
    await store.finishTool({
      executionId: status,
      status,
      ...(status === 'succeeded'
        ? {
            result: {
              type: 'knowledge' as const,
              tool: 'KnowledgeSearch' as const,
              action: 'search',
              runId,
              summary: '有结果',
              content: '需要回查的原文',
            },
          }
        : { errorCode: 'io', errorMessage: '已记录错误' }),
    });
  }
  await store.finishRun({
    runId,
    revision: parts.length + 1,
    parts: (await store.getMessage(messageId))!.parts,
    status: 'failed',
  });
}

async function readBudgetHistory(store: ConversationStore) {
  const runId = 'past-read-budget';
  const messageId = 'past-read-budget-out';
  await store.beginRun({
    sessionId,
    runId,
    requestKey: runId,
    inputMessageId: 'past-read-budget-in',
    outputMessageId: messageId,
    content: '旧读取',
  });
  const parts: ChatMessagePart[] = [];
  const contents: string[] = [];
  for (let index = 0; index < 4; index++) {
    const ordinal = parts.length;
    const executionId = `read-${index}`;
    const stepId = `read-step-${index}`;
    const callId = `read-call-${index}`;
    const filePath = `/budget/file-${index}.txt`;
    const input = { file_path: filePath };
    const content = Array.from(
      { length: 100 },
      (_, line) => `${line + 1}\t${String(index)}${'x'.repeat(598)}`,
    ).join('\n');
    contents.push(content);
    parts.push({
      kind: 'tool',
      state: 'complete',
      ordinal,
      partId: executionId,
      text: JSON.stringify(input),
      startedAt: 1,
      endedAt: 2,
      tool: {
        name: 'Read',
        executionId,
        stepId,
        callId,
        status: 'input-streaming',
        inputText: JSON.stringify(input),
        startedAt: null,
        finishedAt: null,
      },
    });
    await store.beginModelStep({ runId, stepId, ordinal });
    await store.beginTool({
      runId,
      stepId,
      partId: executionId,
      messageId,
      executionId,
      callId,
      name: 'Read',
      ordinal,
      revision: ordinal + 1,
      parts,
    });
    await store.finishModelStep(stepId);
    await store.queueTool({ executionId, input });
    await store.claimTool(executionId);
    await store.finishTool({
      executionId,
      status: 'succeeded',
      result: {
        type: 'text',
        filePath,
        content,
        startLine: 1,
        endLine: 100,
        nextOffset: null,
        truncated: false,
        truncationReason: null,
        isPartialView: false,
        sizeBytes: Buffer.byteLength(content),
        mtimeMs: 1000,
        revision: 'c'.repeat(64),
      } as never,
    });
  }
  await store.finishRun({
    runId,
    revision: parts.length + 1,
    parts: (await store.getMessage(messageId))!.parts,
    status: 'completed',
  });
  return { runId, contents };
}

test(
  '聊天历史交接：同一运行的工具结果按调用顺序共享 192 KiB 模型预算',
  { timeout: 15000 },
  async (t) => {
    const { store, start } = await historyFixture(t);
    const { runId, contents } = await readBudgetHistory(store);
    const { run, requests } = await start(
      {},
      {
        contextWindow: 200000,
        async *stream() {
          yield { type: 'text-delta', delta: '正常回答' };
          yield { type: 'finish', finishReason: 'stop' };
        },
      },
    );
    assert.equal(run.status, 'completed');
    const messages = requests[0]!.messages;
    const toolValues = messages
      .filter((message) => message.role === 'tool')
      .map((message) => {
        const content = message.content as {
          type: string;
          output?: { type: string; value?: string };
        }[];
        assert.equal(content[0]?.type, 'tool-result');
        assert.equal(content[0]?.output?.type, 'text');
        return content[0]!.output!.value!;
      });
    assert.equal(toolValues.length, 4);
    let budget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
    for (let index = 0; index < 4; index++) {
      const record = await store.getToolExecution(`read-${index}`);
      assert.equal(record?.status, 'succeeded');
      const step = reduceToolResultModelView({
        toolName: 'Read',
        rawResult: record!.result,
        executionId: `read-${index}`,
        budget,
      });
      budget = step.budget;
      assert.equal(toolValues[index], step.output);
      const parsed = JSON.parse(toolValues[index]!) as Record<string, unknown>;
      if (index < 3) {
        assert.equal(parsed.modelView, undefined);
        assert.ok(String(parsed.content).length > 0);
      } else {
        assert.equal(parsed.content, '');
        assert.equal(parsed.truncated, true);
        assert.match(String((parsed.modelView as Record<string, unknown>).notice), /192 KiB/);
      }
    }
    // 原始工具记录仍保留完整内容，预算只影响发给模型的历史投影。
    const lastRecord = await store.getToolExecution('read-3');
    assert.equal((lastRecord!.result as { content: string }).content, contents[3]);
    assert.equal(runId, 'past-read-budget');
  },
);

test('运行内工具预算：跨步骤累计并在达到 192 KiB 后降级后续结果', { timeout: 15000 }, async (t) => {
  const { store, start } = await historyFixture(t);
  let step = 0;
  let callIndex = 0;
  const { run, requests } = await start(
    {},
    {
      contextWindow: 200000,
      toolsSupported: true,
      async *stream() {
        if (step === 0) {
          step += 1;
          yield { type: 'tool-call', id: 'call-0', name: 'Read', input: { file_path: 'f0' } };
          yield { type: 'tool-call', id: 'call-1', name: 'Read', input: { file_path: 'f1' } };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        if (step === 1) {
          step += 1;
          yield { type: 'tool-call', id: 'call-2', name: 'Read', input: { file_path: 'f2' } };
          yield { type: 'tool-call', id: 'call-3', name: 'Read', input: { file_path: 'f3' } };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        step += 1;
        yield { type: 'text-delta', delta: '完成' };
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
    {
      store,
      definitions: [
        {
          name: 'Read',
          description: '读取大文件',
          inputSchema: z.object({ file_path: z.string() }),
          execute: async (input: { file_path: string }) => {
            const index = callIndex++;
            const content = Array.from(
              { length: 100 },
              (_, line) => `${line + 1}\t${index}${'z'.repeat(598)}`,
            ).join('\n');
            return {
              type: 'text',
              filePath: `/live/${input.file_path}.txt`,
              content,
              startLine: 1,
              endLine: 100,
              nextOffset: null,
              truncated: false,
              truncationReason: null,
              isPartialView: false,
              sizeBytes: Buffer.byteLength(content),
              mtimeMs: 1000,
              revision: 'd'.repeat(64),
            };
          },
        },
      ],
    },
  );
  assert.equal(run.status, 'completed');
  assert.equal(requests.length, 3);
  const toolValues = (request: Request) =>
    request.messages
      .filter((message) => message.role === 'tool')
      .map((message) => {
        const content = message.content as {
          type: string;
          output?: { type: string; value?: string };
        }[];
        return JSON.parse(content[0]!.output!.value!) as Record<string, unknown>;
      });
  const afterFirstStep = toolValues(requests[1]!);
  assert.equal(afterFirstStep.length, 2);
  for (const value of afterFirstStep) {
    assert.equal(value.modelView, undefined);
    assert.ok(String(value.content).length > 0);
  }
  const afterSecondStep = toolValues(requests[2]!);
  assert.equal(afterSecondStep.length, 4);
  assert.equal(afterSecondStep[2]!.modelView, undefined);
  assert.equal(afterSecondStep[3]!.content, '');
  assert.equal(afterSecondStep[3]!.truncated, true);
  assert.match(
    String((afterSecondStep[3]!.modelView as Record<string, unknown>).notice),
    /192 KiB/,
  );
});

for (const scenario of ['还原', '投影后超限', '缺少工具记录'] as const) {
  test('聊天历史交接：观察、未知执行和知识结果' + scenario, { timeout: 15000 }, async (t) => {
    const { store, start } = await historyFixture(t);
    await knowledgeHistory(store);
    const knowledge = createKnowledgeContext(store);
    const { requests, run, errors } = await start({
      conversations: {
        ...store,
        getToolExecution: async (id) =>
          scenario === '缺少工具记录' && id === 'failed' ? null : store.getToolExecution(id),
      },
      runtimeHistory: async (id) =>
        id === 'past-tools'
          ? [{ beforePartOrdinal: 1, message: { role: 'user', content: '已交付的子代理观察' } }]
          : [],
      projectToolHistory: async (id, messages) => {
        const projected = await knowledge.project(id, messages);
        if (scenario === '投影后超限' && projected.some((m) => m.role === 'tool')) {
          // 字符数在限制以内，实际编码超过 8 MiB，必须按投影后的字节数改读最早批次。
          projected.push({
            role: 'user',
            content: '汉'.repeat(Math.floor((8 * 1024 * 1024) / 3) + 1),
          });
        }
        return projected;
      },
    });
    if (scenario === '还原') {
      assert.equal(run.status, 'completed');
      const messages = requests[0]!.messages;
      assert.deepEqual(
        messages.map((m) => m.role),
        ['user', 'user', 'user', 'assistant', 'tool', 'assistant', 'tool', 'user', 'user'],
      );
      assert.match(String(messages[1]!.content), /call-unknown/);
      assert.equal(messages[2]!.content, '已交付的子代理观察');
      for (const [index, id] of [
        [3, 'call-succeeded'],
        [5, 'call-failed'],
      ] as const) {
        for (const message of messages.slice(index, index + 2))
          assert.match(JSON.stringify(message.content), new RegExp(id));
      }
      assert.match(JSON.stringify(messages[4]!.content), /archived/);
      assert.doesNotMatch(JSON.stringify(messages), /需要回查的原文/);
      const reference = /\[knowledge-execution:([\w-]+)\]/.exec(
        JSON.stringify(messages[6]!.content),
      );
      assert.equal(reference?.[1], 'failed');
      assert.equal((await store.getToolExecution(reference![1]!))?.errorMessage, '已记录错误');
      assert.match(String(messages[7]!.content), /this run was interrupted/);
    } else {
      assert.equal(requests.length, 0);
      assert.equal(run.status, 'failed');
      assert.equal(
        run.errorCode,
        scenario === '缺少工具记录' ? 'conversation-storage-failed' : 'context-history-too-large',
      );
      if (scenario === '缺少工具记录') assert.equal(errors[0]?.code, 'tool-record-missing');
    }
  });
}

for (const scenario of ['查询失败', '新增内容仍超窗'] as const) {
  test('聊天历史交接：工具步骤使用本步用量，' + scenario, { timeout: 10000 }, async (t) => {
    const { store, start, past } = await historyFixture(t);
    await past('older');
    await past('latest');
    const queried: string[] = [];
    let steps = 0;
    const { requests, run, errors } = await start(
      {
        conversations: {
          ...store,
          async listModelAttempts(input) {
            queried.push(input.runId);
            if (queried.length === 2 && scenario === '查询失败')
              throw new Error('读取历史用量失败');
            return store.listModelAttempts(input);
          },
        },
      },
      {
        contextWindow: 4096,
        toolsSupported: true,
        async *stream(input) {
          if (!input.contextSummary && steps++ === 0) {
            yield { type: 'tool-call', id: 'call', name: 'Glob', input: { pattern: '*' } };
            yield {
              type: 'finish',
              toolCalls: true,
              usage: {
                inputTokens: 3800,
                outputTokens: 5,
                totalTokens: 3805,
                reasoningTokens: null,
                cacheReadTokens: null,
                cacheWriteTokens: null,
              },
            };
          } else {
            yield { type: 'text-delta', delta: '摘要或回复' };
            yield { type: 'finish', finishReason: 'stop' };
          }
        },
      },
      {
        store,
        definitions: [
          {
            name: 'Glob',
            description: '返回文件名',
            inputSchema: z.object({ pattern: z.string() }),
            execute: async () => ({
              type: 'glob',
              rootPath: '/',
              files:
                scenario === '新增内容仍超窗'
                  ? Array.from({ length: 100 }, (_, i) => i + 'x'.repeat(150))
                  : [],
              visitedEntries: 200,
              matchedFiles: 200,
              scanComplete: true,
              truncated: false,
              truncationReason: null,
            }),
          },
        ],
      },
    );
    assert.deepEqual(queried, ['latest', 'latest']);
    assert.equal(requests.filter((r) => !r.contextSummary).length, 1);
    assert.equal(run.status, 'failed');
    if (scenario === '查询失败') {
      assert.equal(errors[0]?.message, '读取历史用量失败');
      assert.equal(requests.length, 1);
    } else {
      assert.equal(run.errorCode, 'context-no-compressible-history');
      assert.equal(requests.filter((r) => r.contextSummary).length, 1);
      assert.equal((await store.getContextCompaction(sessionId))?.throughSequence, 2);
    }
  });
}

test(
  '聊天历史交接：旧用量触发压缩，提交后重读失败仍保留成功尝试',
  { timeout: 10000 },
  async (t) => {
    const { db, store, start, past } = await historyFixture(t);
    await past('older');
    await past('latest');
    const queried: string[] = [];
    const { run, requests, errors } = await start({
      conversations: {
        ...store,
        async listModelAttempts(input) {
          queried.push(input.runId);
          return [
            { status: 'succeeded', modelId: 'fixture', usage: { inputTokens: 3900 } },
          ] as Awaited<ReturnType<ConversationStore['listModelAttempts']>>;
        },
        async getContextCompaction(session) {
          const saved = await store.getContextCompaction(session);
          if (saved) throw new Error('提交后的读取失败');
          return saved;
        },
      },
    });
    assert.deepEqual(queried, ['latest']);
    assert.equal(run.status, 'failed');
    assert.equal(errors[0]?.message, '提交后的读取失败');
    assert.deepEqual(
      requests.map((r) => r.contextSummary),
      [true],
    );
    assert.equal((await store.getContextCompaction(sessionId))?.throughSequence, 2);
    const [bucket] = db.store.queryUsageBuckets(0);
    assert.equal(bucket?.totalRequests, 1);
    assert.equal(bucket?.failedRequests, 0);
  },
);

for (const [scenario, serviceError, terminalError] of [
  ['入口归属', 'context-archive-unavailable', 'conversation-storage-failed'],
  ['归档资源上限', 'context-history-too-large', 'context-history-too-large'],
  ['归档无边界', 'context-no-compressible-history', 'context-no-compressible-history'],
  ['兼容摘要无边界', 'context-history-too-large', 'context-history-too-large'],
] as const) {
  test('聊天历史交接：' + scenario, { timeout: 10000 }, async (t) => {
    const { store, start, past } = await historyFixture(t);
    await past('old');
    const { run, errors, requests } = await start(
      {
        conversations: {
          ...store,
          listOldestMessages:
            scenario === '归档资源上限' ? store.listOldestMessages : async () => [],
          async listMessages(input) {
            const page = await store.listMessages(input);
            return {
              ...page,
              items: page.items.map((m) => ({ ...m, contentLength: 9 * 1024 * 1024 })),
            };
          },
        },
        ...(scenario === '兼容摘要无边界'
          ? {}
          : {
              measureHistory: async () => ({
                bytes: 9 * 1024 * 1024,
                messageCount: 2,
                oldestThroughSequence: null,
              }),
              contextArchive: {
                getHead: async () =>
                  scenario === '入口归属'
                    ? {
                        sessionId: 'other',
                        jobId: 'job',
                        rootPageId: 'root',
                        throughSequence: 2,
                        summary: '其他会话',
                        revision: 1,
                      }
                    : null,
                compact: async () => {
                  throw Object.assign(new Error('resource'), {
                    detail: { code: 'context-archive-limit' },
                  });
                },
              },
            }),
      },
      undefined,
      undefined,
      scenario === '兼容摘要无边界' ? 'standard' : 'index',
    );
    assert.equal(errors[0]?.code ?? errors[0]?.message, serviceError);
    assert.equal(run.status, 'failed');
    assert.equal(run.errorCode, terminalError);
    assert.equal(requests.length, 0);
    assert.equal(await store.getContextCompaction(sessionId), null);
  });
}
