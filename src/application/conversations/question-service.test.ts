import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createDatabaseClient } from '../../infrastructure/database/client.ts';
import { createQuestionService } from './question-service.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createAskTool } from '../../harness/tools/builtin/ask.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { createConversationStream } from './conversation-stream.ts';
import { ConversationView } from '../../ui/default/features/chat/message-events.ts';
import {
  AskError,
  askInputSchema,
  askResultSchema,
  normalizeAskAnswers,
  askQuestionViews,
  type AskInput,
} from '../../shared/contracts/tools/ask.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import type { ToolInput } from '../../shared/contracts/tools/tool.ts';
import type { ChatMessagePart, ChatStreamFrame } from '../../shared/contracts/chat.ts';

const questions = {
  questions: [
    {
      id: 'env',
      question: '选择环境',
      type: 'single',
      options: [{ label: '开发（推荐）' }, { label: '生产' }],
    },
  ],
} as AskInput;
const valid = [{ id: 'env', selected: ['开发'] }];
const migrationsDirectory = resolve('src/infrastructure/database/migrations');
async function until<T>(read: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await setImmediate();
  }
  throw new Error('Timed out waiting for persisted state');
}
async function fixture(
  action: (f: {
    store: ConversationStore;
    root: string;
    databasePath: string;
    db: Awaited<ReturnType<typeof openDatabase>>;
  }) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-ask-'));
  await mkdir(join(directory, 'workspace'));
  const root = await realpath(join(directory, 'workspace'));
  const databasePath = join(directory, 'test.sqlite');
  const db = await openDatabase({ databasePath, migrationsDirectory });
  const store = Object.fromEntries(
    Object.entries(db.store)
      .filter(([, value]) => typeof value === 'function')
      .map(([key, value]) => [
        key,
        async (...args: unknown[]) => Reflect.apply(value, db.store, args),
      ]),
  ) as unknown as ConversationStore;
  try {
    await store.createSession({ sessionId: 'session', title: '询问' });
    await store.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    await store.setPermission({ sessionId: 'session', mode: 'auto' });
    await action({ store, root, databasePath, db });
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
async function prepare(
  store: ConversationStore,
  root: string,
  input: ToolInput = questions,
  name: 'Ask' | 'Read' = 'Ask',
  sessionId = 'session',
) {
  const run = await store.beginRun({
    sessionId,
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '询问',
    workspaceRoot: root,
    permissionMode: 'auto',
  });
  const stepId = randomUUID(),
    executionId = randomUUID(),
    partId = randomUUID(),
    callId = randomUUID();
  const part: ChatMessagePart = {
    partId,
    ordinal: 0,
    kind: 'tool',
    text: '',
    state: 'streaming',
    startedAt: Date.now(),
    endedAt: null,
    tool: {
      executionId,
      stepId,
      callId,
      name,
      status: 'input-streaming',
      inputText: '',
      startedAt: null,
      finishedAt: null,
    },
  };
  await store.beginModelStep({ runId: run.runId, stepId, ordinal: 0 });
  await store.beginTool({
    name,
    executionId,
    runId: run.runId,
    stepId,
    callId,
    messageId: run.outputMessageId,
    partId,
    ordinal: 0,
    revision: 1,
    parts: [part],
  });
  await store.finishModelStep(stepId);
  await store.queueTool({ executionId, input });
  await store.claimTool(executionId);
  return { run, executionId };
}

test('Ask 输入标识与规范标签必须唯一，单选与开放题的答案约束在后端执行', () => {
  assert.equal(
    askInputSchema.safeParse({ questions: [questions.questions[0], questions.questions[0]] })
      .success,
    false,
  );
  assert.equal(
    askInputSchema.safeParse({
      questions: [
        {
          ...questions.questions[0],
          options: [{ label: '开发 (recommended)' }, { label: '开发' }],
        },
      ],
    }).success,
    false,
  );
  const publication = askQuestionViews(questions);
  for (const answers of [
    [],
    [{ id: 'other', selected: [] }],
    [{ id: 'env', selected: ['不存在'] }],
    [{ id: 'env', selected: ['开发', '生产'] }],
    [{ id: 'env', selected: ['开发'], custom: '同时填写' }],
  ])
    assert.throws(() => normalizeAskAnswers(publication, answers));
  assert.deepEqual(normalizeAskAnswers(publication, [{ id: 'env', selected: [] }]), [
    { id: 'env', selected: [] },
  ]);
  assert.deepEqual(
    normalizeAskAnswers(publication, [{ id: 'env', selected: ['开发'], note: '补充说明' }]),
    [{ id: 'env', selected: ['开发'], note: '补充说明' }],
  );
  assert.deepEqual(
    normalizeAskAnswers(publication, [
      { id: 'env', selected: [], custom: '自定义答案', note: '补充说明' },
    ]),
    [{ id: 'env', selected: [], custom: '自定义答案', note: '补充说明' }],
  );
  assert.throws(() =>
    normalizeAskAnswers(publication, [{ id: 'env', selected: ['开发'], note: '   ' }]),
  );
  assert.equal(
    askResultSchema.safeParse({ type: 'ask-answer', source: 'cancelled', answers: [] }).success,
    false,
  );
});

test('真实工具循环发布等待状态，整批答案持久化后可实时展示和历史回放', { timeout: 20000 }, () =>
  fixture(async ({ store, root }) => {
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    const events: RunEvent[] = [];
    const frames: ChatStreamFrame[] = [];
    const stream = createConversationStream({
      store,
      emit: (event) => {
        if (event.type === 'message-stream') frames.push(event);
      },
    });
    const finished = Promise.withResolvers<RunEvent>();
    let step = 0;
    const driver: ModelDriver = {
      toolsSupported: true,
      async *stream({ messages }): AsyncGenerator<ModelEvent> {
        if (step++ === 0) {
          yield { type: 'tool-call', id: 'ask-1', name: 'Ask', input: questions };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        const body = JSON.parse(JSON.stringify(messages));
        const output = body.find((message) => message.role === 'tool').content[0].output;
        assert.deepEqual(JSON.parse(output.value), {
          type: 'ask-answer',
          source: 'user',
          answers: valid,
        });
        yield { type: 'text-delta', delta: '继续完成任务' };
        yield { type: 'finish' };
      },
    };
    const permissions = createToolPermissions(store);
    const runs = createRunController({
      store,
      tools: { store, definitions: [createAskTool(service)], authorize: permissions.authorize },
      emit: (event) => {
        events.push(event);
        stream.apply(event);
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.resolve(event);
      },
    });
    try {
      const run = await runs.start({
        sessionId: 'session',
        requestKey: randomUUID(),
        content: '帮我选环境',
        modelRef: 'test',
        workspaceRoot: root,
        loadHistory: async () => [],
        model: driver,
      });
      const question = await until(async () => (await service.listQuestions('session'))[0]);
      assert.equal(question.timeoutMs, null);
      assert.ok(
        events.some((event) => event.type === 'tool-updated' && event.part.tool?.questionPending),
      );
      const snap = await stream.open({ sessionId: 'session', subscriptionId: 'live' });
      const live = new ConversationView(snap);
      await live.initialize();
      const before = frames.length;
      await assert.rejects(
        () =>
          service.answerQuestion({
            questionId: question.questionId,
            answers: [{ id: 'env', selected: ['伪造'] }],
          }),
        (error) => error instanceof AskError && error.code === 'ask-answer-invalid',
      );
      assert.equal((await service.listQuestions('session')).length, 1);
      await service.answerQuestion({ questionId: question.questionId, answers: valid });
      const end = await finished.promise;
      assert.equal(end.type === 'run-finished' && end.status, 'completed');
      for (const frame of frames.slice(before)) await live.apply(frame);
      assert.ok(live.getMessages().some((message) => message.content === '继续完成任务'));
      live.close();
      stream.close('live');
      const saved = await store.getToolExecution(question.executionId);
      assert.deepEqual(saved?.result, { type: 'ask-answer', source: 'user', answers: valid });
      assert.equal(saved?.questionPending, undefined);
      assert.equal((await store.getRun(run.runId))?.status, 'completed');
      await service.answerQuestion({ questionId: question.questionId, answers: valid });
      await assert.rejects(
        () =>
          service.answerQuestion({
            questionId: question.questionId,
            answers: [{ id: 'env', selected: ['生产'] }],
          }),
        (error) => error instanceof AskError && error.code === 'ask-answer-conflict',
      );
      const restored = new ConversationView(
        await stream.open({ sessionId: 'session', subscriptionId: 'restored' }),
      );
      await restored.initialize();
      assert.ok(restored.getMessages().some((message) => message.content === '继续完成任务'));
      restored.close();
    } finally {
      await runs.dispose();
      await service.dispose();
      stream.dispose();
    }
  }),
);

test('不限时提问可取消，取消不生成工具结果，也不请求下一步模型', { timeout: 15000 }, () =>
  fixture(async ({ store, root }) => {
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    const finished = Promise.withResolvers<RunEvent>();
    let calls = 0;
    const driver: ModelDriver = {
      toolsSupported: true,
      async *stream(): AsyncGenerator<ModelEvent> {
        calls++;
        yield { type: 'tool-call', id: 'ask', name: 'Ask', input: questions };
        yield { type: 'finish', toolCalls: true };
      },
    };
    const runs = createRunController({
      store,
      tools: { store, definitions: [createAskTool(service)] },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.resolve(event);
      },
    });
    try {
      const run = await runs.start({
        sessionId: 'session',
        requestKey: randomUUID(),
        content: '问一下',
        modelRef: 'test',
        workspaceRoot: root,
        loadHistory: async () => [],
        model: driver,
      });
      const question = await until(async () => (await service.listQuestions('session'))[0]);
      assert.ok(runs.cancel(run.runId));
      const end = await finished.promise;
      assert.equal(end.type === 'run-finished' && end.status, 'cancelled');
      assert.equal(calls, 1);
      const saved = await store.getToolExecution(question.executionId);
      assert.equal(saved?.status, 'cancelled');
      assert.equal(saved?.errorCode, 'ask-cancelled');
      assert.equal(saved?.result, null);
      assert.equal((await store.getQuestion(question.questionId))?.status, 'cancelled');
    } finally {
      await runs.dispose();
      await service.dispose();
    }
  }),
);

test('超时由后端定时器结算，没有界面轮询也可返回空答案', { timeout: 15000 }, () =>
  fixture(async ({ store, root, databasePath }) => {
    const { executionId } = await prepare(store, root);
    const connection = new DatabaseSync(databasePath);
    const timedStore = {
      ...store,
      async createQuestion(input: Parameters<ConversationStore['createQuestion']>[0]) {
        const saved = await store.createQuestion(input);
        // Simulate a full timeout interval having elapsed before the creation receipt arrives.
        connection
          .prepare(
            'UPDATE tool_questions SET created_at=created_at-30001,deadline_at=deadline_at-30001 WHERE question_id=?',
          )
          .run(saved.questionId);
        return (await store.getQuestion(saved.questionId))!;
      },
    };
    const service = createQuestionService({
      store: timedStore,
      readAskSettings: async () => ({ askAnswerTimeoutMs: 30000 }),
    });
    try {
      const result = await service.ask(questions, {
        workspaceRoot: root,
        executionId,
        runId: 'present',
        signal: new AbortController().signal,
      });
      assert.deepEqual(result, { type: 'ask-answer', source: 'timeout', answers: [] });
      assert.equal((await store.getQuestion(executionId))?.status, 'timeout');
      await assert.rejects(
        () => service.answerQuestion({ questionId: executionId, answers: valid }),
        (error) => error instanceof AskError && error.code === 'ask-expired',
      );
    } finally {
      await service.dispose();
      connection.close();
    }
  }),
);

test('设置只在创建时快照，同一步后续工具等待答案而不提前执行', { timeout: 15000 }, () =>
  fixture(async ({ store, root }) => {
    let timeout: null | 60000 = null;
    let readStarted = false;
    await writeFile(join(root, 'note.txt'), 'saved');
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: timeout }),
    });
    const read = createReadTool(createFileReader());
    const finished = Promise.withResolvers<RunEvent>();
    let step = 0;
    const driver: ModelDriver = {
      toolsSupported: true,
      async *stream(): AsyncGenerator<ModelEvent> {
        if (step++ === 0) {
          yield { type: 'tool-call', id: 'ask', name: 'Ask', input: questions };
          yield { type: 'tool-call', id: 'read', name: 'Read', input: { file_path: 'note.txt' } };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        yield { type: 'text-delta', delta: '完成' };
        yield { type: 'finish' };
      },
    };
    const runs = createRunController({
      store,
      tools: {
        store,
        definitions: [
          createAskTool(service),
          {
            ...read,
            execute: (input, scope) => {
              readStarted = true;
              return read.execute(input, scope);
            },
          },
        ],
      },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.resolve(event);
      },
    });
    try {
      await runs.start({
        sessionId: 'session',
        requestKey: randomUUID(),
        content: '确认再读',
        modelRef: 'test',
        workspaceRoot: root,
        loadHistory: async () => [],
        model: driver,
      });
      const question = await until(async () => (await service.listQuestions('session'))[0]);
      timeout = 60000;
      assert.equal(readStarted, false);
      assert.equal((await store.getQuestion(question.questionId))?.timeoutMs, null);
      await service.answerQuestion({ questionId: question.questionId, answers: valid });
      const end = await finished.promise;
      assert.equal(end.type === 'run-finished' && end.status, 'completed');
      assert.equal(readStarted, true);
    } finally {
      await runs.dispose();
      await service.dispose();
    }
  }),
);

for (const answered of [false, true])
  test(
    `后台启动全局核对保留已存答案并清理终止运行遗留问题 answered=${answered}`,
    { timeout: 15000 },
    () =>
      fixture(async ({ store, root, databasePath, db }) => {
        const { run, executionId } = await prepare(store, root);
        const record = await store.createQuestion({
          questionId: executionId,
          executionId,
          questions,
          timeoutMs: null,
        });
        if (answered) await store.answerQuestion({ questionId: record.questionId, answers: valid });
        const connection = new DatabaseSync(databasePath);
        connection
          .prepare("UPDATE runs SET status='failed',finished_at=? WHERE run_id=?")
          .run(Date.now(), run.runId);
        connection.close();
        db.close();
        const reopened = await openDatabase({ databasePath, migrationsDirectory });
        try {
          const saved = reopened.store.getQuestion(record.questionId)!;
          assert.equal(saved.status, answered ? 'answered' : 'expired');
          assert.deepEqual(saved.answers, answered ? valid : []);
          const tool = reopened.store.getToolExecution(executionId)!;
          assert.equal(tool.status, 'cancelled');
          assert.equal(tool.result, null);
          assert.equal(tool.errorCode, 'ask-expired');
        } finally {
          reopened.close();
        }
      }),
  );

test('数据库线程代理注册完整，重复创建保持执行唯一性，回答回执可重读', { timeout: 20000 }, () =>
  fixture(async ({ root, databasePath, db }) => {
    db.close();
    const client = createDatabaseClient({
      databasePath,
      migrationsDirectory,
      workerPath: resolve('src/infrastructure/database/worker.ts'),
    });
    try {
      await client.ready;
      const { executionId } = await prepare(client.store, root);
      const first = await client.store.createQuestion({
        questionId: executionId,
        executionId,
        questions,
        timeoutMs: null,
      });
      const second = await client.store.createQuestion({
        questionId: randomUUID(),
        executionId,
        questions,
        timeoutMs: null,
      });
      assert.equal(first.questionId, second.questionId);
      assert.equal((await client.store.listQuestions('session')).length, 1);
      const saved = await client.store.answerQuestion({
        questionId: first.questionId,
        answers: valid,
      });
      assert.deepEqual(saved.answers, valid);
      assert.deepEqual((await client.store.getQuestion(first.questionId))?.answers, valid);
    } finally {
      await client.close();
    }
  }),
);

for (const failure of ['input', 'settings'])
  test(`Ask 失败保留自身错误域，不创建悬挂问题 ${failure}`, { timeout: 15000 }, () =>
    fixture(async ({ store, root }) => {
      const service = createQuestionService({
        store,
        readAskSettings: async () => {
          if (failure === 'settings') throw new Error('setting unavailable');
          return { askAnswerTimeoutMs: null };
        },
      });
      let calls = 0;
      const finished = Promise.withResolvers<RunEvent>();
      const model: ModelDriver = {
        toolsSupported: true,
        async *stream(): AsyncGenerator<ModelEvent> {
          if (calls++ === 0) {
            yield {
              type: 'tool-call',
              id: 'bad-ask',
              name: 'Ask',
              input: failure === 'input' ? { questions: [] } : questions,
            };
            yield { type: 'finish', toolCalls: true };
            return;
          }
          yield { type: 'text-delta', delta: '询问暂不可用' };
          yield { type: 'finish' };
        },
      };
      const runs = createRunController({
        store,
        tools: { store, definitions: [createAskTool(service)] },
        emit: (event) => {
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            finished.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: randomUUID(),
          content: '失败边界',
          modelRef: 'test',
          workspaceRoot: root,
          loadHistory: async () => [],
          model,
        });
        const end = await finished.promise;
        assert.equal(end.type === 'run-finished' && end.status, 'completed');
        const message = await store.getMessage(run.outputMessageId);
        const tool = message!.parts.find((part) => part.tool?.name === 'Ask')!.tool!;
        assert.equal(tool.status, 'failed');
        assert.equal(tool.errorCode, failure === 'input' ? 'ask-invalid-input' : 'ask-io-failed');
        assert.equal((await service.listQuestions('session')).length, 0);
      } finally {
        await runs.dispose();
        await service.dispose();
      }
    }),
  );

test('强杀等待中的后台后从 SQLite 启动恢复，不重建会合点或重放工具', { timeout: 20000 }, () =>
  fixture(async ({ databasePath, root, db }) => {
    db.close();
    const child = fork(resolve('tests/fixtures/ask-crash-runner.ts'), [databasePath, root], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let diagnostics = '';
    child.stderr?.on('data', (data) => {
      diagnostics += data;
    });
    try {
      const [message] = await once(child, 'message', { signal: AbortSignal.timeout(12000) });
      assert.equal(message.kind, 'pending', diagnostics);
      const exited = once(child, 'exit');
      assert.ok(child.kill('SIGKILL'));
      await exited;
      const reopened = await openDatabase({ databasePath, migrationsDirectory });
      try {
        assert.equal(reopened.store.getRun(message.runId)?.status, 'interrupted');
        assert.equal(reopened.store.getQuestion(message.executionId)?.status, 'expired');
        assert.equal(reopened.store.getToolExecution(message.executionId)?.status, 'cancelled');
        assert.equal(reopened.store.getToolExecution(message.executionId)?.result, null);
        assert.equal(reopened.store.getActiveRun('session'), null);
      } finally {
        reopened.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }
  }),
);

test('两个会话各自等待，回答或取消其中一个不影响另一个', { timeout: 15000 }, () =>
  fixture(async ({ store, root }) => {
    await store.createSession({ sessionId: 'other-session', title: '另一个会话' });
    await store.setSessionWorkspace({ sessionId: 'other-session', workspaceRoot: root });
    const first = await prepare(store, root);
    const second = await prepare(store, root, questions, 'Ask', 'other-session');
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    const controller = new AbortController();
    const one = service.ask(questions, {
      workspaceRoot: root,
      executionId: first.executionId,
      runId: first.run.runId,
      signal: new AbortController().signal,
    });
    const two = service.ask(questions, {
      workspaceRoot: root,
      executionId: second.executionId,
      runId: second.run.runId,
      signal: controller.signal,
    });
    const stopped = assert.rejects(
      two,
      (error) => error instanceof AskError && error.code === 'ask-cancelled',
    );
    try {
      await until(
        async () =>
          (await service.listQuestions('session')).length === 1 &&
          (await service.listQuestions('other-session')).length === 1,
      );
      await service.answerQuestion({ questionId: first.executionId, answers: valid });
      assert.equal((await one).source, 'user');
      assert.equal((await service.listQuestions('other-session')).length, 1);
      controller.abort();
      await stopped;
    } finally {
      controller.abort();
      await service.dispose();
    }
  }),
);

test('从含工具记录的 0023 旧库升级保留结果，新增复合外键拒绝跨运行关联', { timeout: 20000 }, () =>
  fixture(async ({ databasePath, root }) => {
    const directory = dirname(databasePath),
      oldMigrations = join(directory, 'old-migrations');
    await mkdir(oldMigrations);
    const manifest = JSON.parse(
      await readFile(join(migrationsDirectory, 'manifest.json'), 'utf8'),
    ).slice(0, -1);
    await writeFile(join(oldMigrations, 'manifest.json'), JSON.stringify(manifest));
    for (const entry of manifest)
      await copyFile(join(migrationsDirectory, entry.file), join(oldMigrations, entry.file));
    const legacyPath = join(directory, 'legacy.sqlite');
    const legacy = await openDatabase({
      databasePath: legacyPath,
      migrationsDirectory: oldMigrations,
    });
    const wrap = (opened: typeof legacy) =>
      Object.fromEntries(
        Object.entries(opened.store)
          .filter(([, v]) => typeof v === 'function')
          .map(([key, value]) => [
            key,
            async (...args: unknown[]) => Reflect.apply(value, opened.store, args),
          ]),
      ) as unknown as ConversationStore;
    const oldStore = wrap(legacy);
    await oldStore.createSession({ sessionId: 'session', title: '旧会话' });
    await oldStore.setSessionWorkspace({ sessionId: 'session', workspaceRoot: root });
    await writeFile(join(root, 'migration.txt'), '旧结果必须保留');
    const input = { file_path: 'migration.txt' };
    const oldTool = await prepare(oldStore, root, input, 'Read');
    const result = await createReadTool(createFileReader()).execute(input, {
      workspaceRoot: root,
      signal: new AbortController().signal,
    });
    await oldStore.finishTool({ executionId: oldTool.executionId, status: 'succeeded', result });
    legacy.close();
    const upgraded = await openDatabase({ databasePath: legacyPath, migrationsDirectory });
    try {
      assert.deepEqual(upgraded.store.getToolExecution(oldTool.executionId)?.result, result);
      const store = wrap(upgraded);
      const current = await prepare(store, root);
      await store.createQuestion({
        questionId: current.executionId,
        executionId: current.executionId,
        questions,
        timeoutMs: null,
      });
      await store.createSession({ sessionId: 'other-session', title: '关联约束' });
      await store.setSessionWorkspace({ sessionId: 'other-session', workspaceRoot: root });
      const other = await prepare(store, root, questions, 'Ask', 'other-session');
      const sql = new DatabaseSync(legacyPath);
      sql.exec('PRAGMA foreign_keys=ON');
      try {
        assert.throws(
          () =>
            sql
              .prepare('UPDATE tool_questions SET run_id=?,session_id=? WHERE question_id=?')
              .run(other.run.runId, 'other-session', current.executionId),
          /FOREIGN KEY/,
        );
        assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
      } finally {
        sql.close();
      }
    } finally {
      upgraded.close();
    }
  }),
);

test('超过旧字节上限的合法中文输入和多选答案贯穿执行、落库与界面回放', { timeout: 15000 }, () =>
  fixture(async ({ store, root }) => {
    const labels = Array.from({ length: 8 }, (_, index) => String(index) + '字'.repeat(199));
    const input: AskInput = {
      questions: Array.from({ length: 4 }, (_, index) => ({
        id: String(index) + '题'.repeat(63),
        question: '题'.repeat(1000),
        header: '题'.repeat(40),
        type: 'multi',
        options: labels.map((label) => ({ label, description: '描'.repeat(400) })),
      })),
    };
    const answers = input.questions.map((question) => ({
      id: question.id,
      selected: labels,
      custom: '答'.repeat(2000),
    }));
    assert.ok(Buffer.byteLength(JSON.stringify(input)) > 16384);
    assert.ok(
      Buffer.byteLength(JSON.stringify({ type: 'ask-answer', source: 'user', answers })) > 30000,
    );
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    const finished = Promise.withResolvers<RunEvent>();
    let step = 0;
    const model: ModelDriver = {
      toolsSupported: true,
      async *stream(): AsyncGenerator<ModelEvent> {
        if (step++ === 0) {
          yield { type: 'tool-call', id: 'large-ask', name: 'Ask', input };
          yield { type: 'finish', toolCalls: true };
          return;
        }
        yield { type: 'text-delta', delta: '大答案已保存' };
        yield { type: 'finish' };
      },
    };
    const runs = createRunController({
      store,
      tools: { store, definitions: [createAskTool(service)] },
      emit: (event) => {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          finished.resolve(event);
      },
    });
    const stream = createConversationStream({ store, emit: () => {} });
    try {
      await runs.start({
        sessionId: 'session',
        requestKey: randomUUID(),
        content: '长问答',
        modelRef: 'test',
        workspaceRoot: root,
        loadHistory: async () => [],
        model,
      });
      const question = await until(async () => (await service.listQuestions('session'))[0]);
      await service.answerQuestion({ questionId: question.questionId, answers });
      const end = await finished.promise;
      assert.equal(end.type === 'run-finished' && end.status, 'completed');
      const result = (await store.getToolExecution(question.executionId))!.result;
      assert.deepEqual(result, { type: 'ask-answer', source: 'user', answers });
      const view = new ConversationView(
        await stream.open({ sessionId: 'session', subscriptionId: 'large-replay' }),
      );
      try {
        await view.initialize();
        assert.ok(view.getMessages().some((message) => message.content === '大答案已保存'));
      } finally {
        view.close();
      }
    } finally {
      await runs.dispose();
      await service.dispose();
      stream.dispose();
    }
  }),
);
