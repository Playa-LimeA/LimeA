import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ModelMessage } from 'ai';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createChatService } from './chat-service.ts';
import {
  createSideChatService,
  rejectSideChatTools,
  sideChatReferenceMessages,
} from './side-chat.ts';

type Request = Parameters<ModelDriver['stream']>[0];
const connection = { offeringId: 'fixture', apiKey: 'local' };

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-side-chat-'));
  const db = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = db.store as unknown as ConversationStore;
  const requests: Request[] = [];
  const variants: (string | undefined)[] = [];
  let finished = Promise.withResolvers<void>();
  const runs = createRunController({
    store,
    emit(event) {
      if (event.type === 'run-finished') finished.resolve();
    },
  });
  const isInternalSession = async (id: string) => Boolean(await store.getSideChatParent(id));
  const chat = createChatService({
    conversations: store,
    isInternalSession,
    runs,
    characterSnapshots: true,
    createModelDriver: (_connection, _level, _profile, _shell, _run, _plan, _mode, variant) => {
      variants.push(variant);
      return {
        contextWindow: 64_000,
        toolsSupported: variant !== 'side-chat',
        async *stream(input) {
          requests.push({ ...input, messages: structuredClone(input.messages) });
          yield { type: 'text-delta', delta: `回答${requests.length}` };
          yield { type: 'finish', finishReason: 'stop' };
        },
      };
    },
  });
  const side = createSideChatService({
    conversations: store,
    isInternalSession,
    startRun: chat.startRun,
  });
  t.after(async () => {
    try {
      await chat.dispose();
    } finally {
      db.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  async function past(sessionId: string, id: string, question: string, answer: string) {
    await store.beginRun({
      sessionId,
      runId: id,
      requestKey: id,
      inputMessageId: `${id}-in`,
      outputMessageId: `${id}-out`,
      content: question,
    });
    await store.finishRun({ runId: id, revision: 1, content: answer, status: 'completed' });
  }
  async function ask(input: Parameters<typeof side.startRun>[0]) {
    finished = Promise.withResolvers<void>();
    const result = await side.startRun(input, connection);
    await finished.promise;
    return result;
  }
  return { store, chat, side, requests, variants, past, ask };
}

const text = (messages: readonly ModelMessage[]) =>
  messages.map((message) => `${message.role}:${JSON.stringify(message.content)}`).join('\n');

test('侧聊每轮按当时的主聊截止位置组装参考，带上自身问答且不下发工具', async (t) => {
  const { store, chat, side, requests, variants, past, ask } = await fixture(t);
  await store.createSession({ sessionId: 'main', title: '方案讨论', conversationMode: 'work' });
  await past('main', 'm1', '给我三个方案', '甲、乙、丙三个方案，乙需要额外服务器');

  const first = await ask({
    parentSessionId: 'main',
    requestKey: 'side-1',
    content: '乙为什么更贵',
    focusMessageId: 'm1-out',
  });
  const sideSessionId = first.session.sessionId;
  assert.notEqual(sideSessionId, 'main');
  assert.deepEqual(variants, ['side-chat', 'side-chat'], '首步重建的 Driver 仍是侧聊变体');
  assert.equal(requests[0]?.tools, undefined, '侧聊请求不带工具');
  const firstInput = text(requests[0]!.messages);
  assert.match(firstInput, /甲、乙、丙三个方案/);
  assert.match(firstInput, /用户选中的消息/);
  assert.match(firstInput, /乙为什么更贵/);

  // 主聊补充丁方案后，第二问同时看到丁方案和侧聊里刚讨论过的成本。
  await past('main', 'm2', '再补充一个', '丁方案最便宜');
  await past('main', 'm3', '还有吗', '');
  await ask({ parentSessionId: 'main', requestKey: 'side-2', content: '那丁呢' });
  const second = requests[1]!.messages;
  const secondInput = text(second);
  assert.match(secondInput, /丁方案最便宜/);
  assert.match(secondInput, /乙为什么更贵/);
  assert.match(secondInput, /回答1/, '侧聊自身上一轮回答在历史中');
  assert.equal(second.at(-1)?.role, 'user');
  assert.match(JSON.stringify(second.at(-1)?.content), /那丁呢/);
  assert.match(JSON.stringify(second.at(-3)?.content), /主对话记录/, '主聊参考紧挨本轮问题');

  const view = await side.getSideChat('main');
  assert.equal(view?.sideSessionId, sideSessionId);
  assert.deepEqual(
    view?.turns.map((turn) => [turn.focusMessageId, turn.throughSequence]),
    [
      ['m1-out', 2],
      [null, 6],
    ],
    '每轮引用范围随运行保存',
  );

  // 侧聊会话只经侧聊服务运行，主会话列表与分支都看不到它。
  await assert.rejects(
    chat.startRun(
      { sessionId: sideSessionId, requestKey: 'direct', content: '直接问' },
      connection,
    ),
    { code: 'session-missing' },
  );
  await assert.rejects(
    chat.branchConversation({ sessionId: sideSessionId, messageId: 'x', title: '分支' }),
    { code: 'branch-unavailable' },
  );
  await assert.rejects(
    ask({ parentSessionId: sideSessionId, requestKey: 'nested', content: '套娃' }),
    { code: 'side-chat-unavailable' },
  );
});

test('未开放侧聊的模式与无效引用被拒绝', async (t) => {
  const { store, side, requests } = await fixture(t);
  await store.createSession({ sessionId: 'chat', title: '闲聊', conversationMode: 'chat' });
  await assert.rejects(
    side.startRun({ parentSessionId: 'chat', requestKey: 'k', content: '问' }, connection),
    { code: 'side-chat-unavailable' },
  );
  assert.equal(await side.getSideChat('chat'), null, '被拒绝时不创建侧聊会话');
  await store.createSession({ sessionId: 'work', title: '工作', conversationMode: 'work' });
  await assert.rejects(
    side.startRun(
      { parentSessionId: 'work', requestKey: 'k', content: '问', focusMessageId: 'missing' },
      connection,
    ),
    /只能引用主对话中已完成的消息/,
  );
  assert.equal(requests.length, 0);
});

test('主聊参考按预算从新到旧截取，压缩摘要不越过截止位置', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({
    messageId: `m${6 - index}`,
    sequence: 6 - index,
    role: index % 2 ? ('user' as const) : ('assistant' as const),
    content: `第${6 - index}条`.padEnd(900, '内容'),
  }));
  const store = (compaction: { throughSequence: number; summary: string } | null) => ({
    getContextCompaction: async () => (compaction ? { ...compaction, createdAt: 1 } : null),
    readSideChatSource: async (input: { afterSequence: number; throughSequence: number }) =>
      rows.filter(
        (row) => row.sequence > input.afterSequence && row.sequence <= input.throughSequence,
      ),
  });
  const reference = { parentSessionId: 'main', focusMessageId: 'm4', throughSequence: 4 };

  const covered = await sideChatReferenceMessages(
    store({ throughSequence: 2, summary: '早期摘要' }),
    reference,
    { contextWindow: 64_000 },
  );
  const coveredText = text(covered.messages);
  assert.match(coveredText, /早期摘要/);
  assert.doesNotMatch(coveredText, /第5条|第6条/, '不带入截止位置之后的内容');
  assert.doesNotMatch(coveredText, /第2条/, '摘要已概括的原文不重复');

  const beyond = await sideChatReferenceMessages(
    store({ throughSequence: 6, summary: '包含后续内容的摘要' }),
    reference,
    { contextWindow: 64_000 },
  );
  assert.doesNotMatch(text(beyond.messages), /包含后续内容的摘要/);
  assert.match(text(beyond.messages), /第1条/);

  const tight = await sideChatReferenceMessages(store(null), reference, { contextWindow: 3_000 });
  const tightText = text(tight.messages);
  assert.match(tightText, /第4条/, '选中消息总在预算内保留');
  assert.match(tightText, /更早的主对话记录因篇幅已省略/);
  assert.doesNotMatch(tightText, /第1条/);

  assert.deepEqual(
    await sideChatReferenceMessages(
      store(null),
      { parentSessionId: 'main', focusMessageId: null, throughSequence: 0 },
      {},
    ),
    { messages: [], tokens: 0 },
  );
});

test('授权入口拒绝侧聊会话的工具调用，即使 Driver 声明支持工具', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-side-chat-authorize-'));
  const db = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  await writeFile(join(directory, 'secret.md'), '侧聊不应读到的内容');
  const store = db.store as unknown as ConversationStore & ToolStore;
  await store.createSession({ sessionId: 'main', title: '主对话', conversationMode: 'work' });
  await store.ensureSideChat({ parentSessionId: 'main', sideSessionId: 'side', title: '侧边对话' });
  const authorized: string[] = [];
  const finished = Promise.withResolvers<void>();
  let calls = 0;
  const toolResults: string[] = [];
  const runs = createRunController({
    store,
    tools: {
      definitions: [createReadTool(createFileReader())],
      store,
      async authorize(run, _record, signal) {
        await rejectSideChatTools(store, run.sessionId);
        authorized.push(run.sessionId);
        return { workspaceRoot: directory, signal };
      },
    },
    emit(event) {
      if (event.type === 'run-finished') finished.resolve();
    },
  });
  t.after(() => runs.dispose());
  // 模拟 Driver 层被绕过：声明支持工具并直接发起读取。
  const model: ModelDriver = {
    toolsSupported: true,
    async *stream(input) {
      if (++calls === 1) {
        yield {
          type: 'tool-call',
          id: 'read-secret',
          name: 'Read',
          input: { file_path: join(directory, 'secret.md') },
        };
        yield { type: 'finish', toolCalls: true, finishReason: 'tool-calls' };
        return;
      }
      toolResults.push(JSON.stringify(input.messages.at(-1)));
      yield { type: 'text-delta', delta: '无法读取' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  };
  const run = await runs.start({
    sessionId: 'side',
    requestKey: 'forged',
    content: '读一下 secret.md',
    modelRef: 'fixture',
    loadHistory: async () => [],
    model,
    workspaceRoot: directory,
    permissionMode: 'full',
  });
  await finished.promise;
  assert.deepEqual(authorized, [], '授权未放行');
  const message = await store.getMessage(run.outputMessageId);
  const tool = message?.parts?.find((part) => part.kind === 'tool')?.tool;
  assert.ok(tool, '工具调用被记录以便核对');
  const execution = await store.getToolExecution(tool.executionId);
  assert.equal(execution?.status, 'failed');
  assert.equal(execution?.errorCode, 'side-chat-tools-unavailable');
  assert.doesNotMatch(toolResults.join(''), /侧聊不应读到的内容/, '文件内容未进入模型');
  assert.equal(await rejectSideChatTools(store, 'main'), undefined, '主会话不受影响');
});
