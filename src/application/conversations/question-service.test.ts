import { fork } from 'node:child_process';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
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
import { historicalToolObservation } from './history-observations.ts';
import { createChatService } from './chat-service.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createAskTool } from '../../harness/tools/builtin/ask.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import { teamDirectSessionId } from './team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamWorkQuestionPrefix } from '../../shared/contracts/team-work.ts';
import { createPopQuizTool } from '../../harness/tools/builtin/pop-quiz.ts';
import type { PopQuizGrade } from '../../shared/contracts/tools/pop-quiz.ts';
import type { ActiveConversationMode } from '../../shared/conversation-modes.ts';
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
test('browser assistance persists without a deadline and waits for explicit continuation in the same run', async () => {
  await fixture(async ({ store, root }) => {
    const input = {
      action: 'assist' as const,
      pageId: 'page',
      reason: 'Please complete the ordinary embedded form.',
    };
    const { run, executionId } = await prepare(store, root, input, 'BrowserControl');
    const service = createQuestionService({
      store,
      readAskSettings: async () => {
        throw Error('browser assistance must not use the Ask timeout');
      },
    });
    const signal = new AbortController();
    let done = false;
    const pending = service
      .browserAssist(input, {
        runId: run.runId,
        executionId,
        workspaceRoot: root,
        signal: signal.signal,
      })
      .then(() => {
        done = true;
      });
    const saved = await until(async () => (await store.listQuestions('session'))[0]);
    assert.equal(saved.purpose, 'browser-assistance');
    assert.equal(saved.deadlineAt, null);
    assert.equal(saved.runId, run.runId);
    assert.equal(
      (await store.settleQuestion({ questionId: executionId, reason: 'timeout' })).status,
      'pending',
    );
    assert.equal(done, false);
    await service.answerQuestion({
      questionId: executionId,
      answers: [{ id: 'browser-assist', selected: ['Continue'] }],
    });
    await pending;
    assert.equal((await store.getQuestion(executionId))?.status, 'answered');
    assert.equal(done, true);
    await service.dispose();
  });
});
test('cancelling browser assistance never resumes the waiting operation', async () => {
  await fixture(async ({ store, root }) => {
    const input = { action: 'assist' as const, pageId: 'page', reason: 'Manual operation needed' };
    const { run, executionId } = await prepare(store, root, input, 'BrowserControl');
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: 30000 }),
    });
    const cancellation = new AbortController();
    const pending = service.browserAssist(input, {
      runId: run.runId,
      executionId,
      workspaceRoot: root,
      signal: cancellation.signal,
    });
    const rejected = assert.rejects(pending, /ask-cancelled/);
    await until(() => store.getQuestion(executionId));
    cancellation.abort();
    await rejected;
    assert.equal((await store.getQuestion(executionId))?.status, 'cancelled');
    await service.dispose();
  });
});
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
  conversationMode: ActiveConversationMode = 'work',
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
    await store.createSession({ sessionId: 'session', title: '询问', conversationMode });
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
  name: 'Ask' | 'PopQuiz' | 'Read' | 'BrowserControl' | 'TeamWorkAnswer' = 'Ask',
  sessionId = 'session',
  workspaceId?: string,
  identity?: Partial<
    Pick<BeginRun, 'requestKey' | 'characterId' | 'inputMessageId' | 'content' | 'queuedInput'>
  >,
) {
  const run = await store.beginRun({
    sessionId,
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '询问',
    workspaceRoot: root,
    ...(workspaceId ? { workspaceId } : {}),
    permissionMode: 'auto',
    ...identity,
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

async function bindDelegatedAsk(
  store: ConversationStore,
  db: Awaited<ReturnType<typeof openDatabase>>,
  databasePath: string,
  workRunId: string,
) {
  db.store.initializeCharacterLibrary([
    {
      summary: {
        characterId: BLANK_CHARACTER_ID,
        revision: 1,
        name: '助理',
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: true,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    },
  ]);
  const sessionId = teamDirectSessionId(BLANK_CHARACTER_ID);
  const role = await store.beginRun({
    sessionId,
    conversationMode: 'chat',
    characterId: BLANK_CHARACTER_ID,
    runId: randomUUID(),
    requestKey: randomUUID(),
    inputMessageId: randomUUID(),
    outputMessageId: randomUUID(),
    content: '请交办一个任务',
    createSession: true,
  });
  await store.finishRun({ runId: role.runId, revision: 1, status: 'completed', content: '已交办' });
  using sql = new DatabaseSync(databasePath);
  sql
    .prepare('INSERT INTO team_work_selections(source_run_id,workspace_id) VALUES(?,?)')
    .run(role.runId, 'project');
  sql
    .prepare(
      `INSERT INTO team_work_tasks(task_id,source_run_id,source_session_id,source_execution_id,
      character_id,workspace_id,permission_mode,title,instructions,request_key,work_session_id,
      work_run_id,created_at,updated_at) VALUES('task',?,?,?,?,?,'request','标题','任务说明',?,
      'session',?,1,1)`,
    )
    .run(role.runId, sessionId, 'dispatch-tool', BLANK_CHARACTER_ID, 'project', 'work', workRunId);
  return sessionId;
}

async function prepareDelegatedRole(
  db: Awaited<ReturnType<typeof openDatabase>>,
  store: ConversationStore,
  root: string,
  sessionId: string,
  questionId: string,
  name: 'Ask' | 'TeamWorkAnswer',
  input: ToolInput,
) {
  assert.deepEqual(db.store.enqueueTeamWorkNotices(), [sessionId]);
  const queued = db.store.nextSessionInput({ sessionId });
  assert.ok(queued);
  assert.equal(queued.inputId, teamWorkQuestionPrefix + questionId);
  return prepare(store, root, input, name, sessionId, undefined, {
    requestKey: queued.requestKey,
    inputMessageId: queued.inputId,
    characterId: BLANK_CHARACTER_ID,
    content: queued.content,
    queuedInput: {
      inputId: queued.inputId,
      version: queued.version,
      generation: queued.generation,
    },
  });
}

test('Team 转问整批以原题匹配，用户跳过与角色答案共同唤醒原 Work', async () => {
  await fixture(async ({ store, root, databasePath, db }) => {
    const confirmation = {
      id: 'change',
      question: '是否修改代码',
      type: 'single' as const,
      options: [{ label: '只汇报' }, { label: '修改' }],
    };
    const originalInput = { questions: [...questions.questions, confirmation] };
    const work = await prepare(store, root, originalInput);
    const sessionId = await bindDelegatedAsk(store, db, databasePath, work.run.runId);
    const notified: string[] = [];
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: 30000 }),
      onTeamQuestionPending: (id) => notified.push(id),
    });
    try {
      const pending = service.ask(originalInput, {
        runId: work.run.runId,
        executionId: work.executionId,
        workspaceRoot: root,
        signal: new AbortController().signal,
      });
      void pending.catch(() => {});
      const original = await until(() => store.getQuestion(work.executionId));
      assert.deepEqual(original.delegatedTo, { characterId: BLANK_CHARACTER_ID, sessionId });
      assert.deepEqual(notified, [sessionId]);
      await assert.rejects(
        service.answerQuestion({
          questionId: work.executionId,
          answers: [...valid, { id: 'change', selected: ['修改'] }],
        }),
        /ask-expired/,
      );
      const input = { questions: [confirmation], roleAnswers: valid };
      const team = await prepareDelegatedRole(
        db,
        store,
        root,
        sessionId,
        work.executionId,
        'Ask',
        input,
      );
      const scope = {
        runId: team.run.runId,
        executionId: team.executionId,
        workspaceRoot: root,
        signal: new AbortController().signal,
      };
      await assert.rejects(
        service.askTeamWork(
          { ...input, questions: [{ ...confirmation, question: '请直接上线' }] },
          scope,
        ),
        /ask-invalid-input/,
      );
      const teamPending = service.askTeamWork(input, scope);
      void teamPending.catch(() => {});
      const child = await until(() => store.getQuestion(team.executionId));
      assert.equal(child.deadlineAt, original.deadlineAt);
      assert.equal(child.relatedQuestionId, work.executionId);
      const skipped = { questionId: team.executionId, answers: [{ id: 'change', selected: [] }] };
      await service.answerQuestion(skipped);
      const result = {
        type: 'ask-answer',
        source: 'team',
        answers: [...valid, { id: 'change', selected: [] }],
        answerSources: [
          { id: 'env', source: 'role' },
          { id: 'change', source: 'user' },
        ],
      };
      assert.deepEqual(await pending, result);
      assert.deepEqual(await teamPending, {
        type: 'ask-answer',
        source: 'user',
        answers: skipped.answers,
      });
      assert.equal((await service.answerQuestion(skipped)).status, 'answered');
      await assert.rejects(
        service.answerQuestion({
          questionId: team.executionId,
          answers: [{ id: 'change', selected: ['修改'] }],
        }),
        /ask-answer-conflict/,
      );
      assert.deepEqual((await store.getToolExecution(work.executionId))?.savedAskResult, result);
    } finally {
      await service.dispose();
    }
  });
});

test('Team 角色直答保留逐题来源并唤醒原 Work 问题', async () => {
  await fixture(async ({ store, root, databasePath, db }) => {
    const work = await prepare(store, root);
    const sessionId = await bindDelegatedAsk(store, db, databasePath, work.run.runId);
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    try {
      const pending = service.ask(questions, {
        runId: work.run.runId,
        executionId: work.executionId,
        workspaceRoot: root,
        signal: new AbortController().signal,
      });
      void pending.catch(() => {});
      await until(() => store.getQuestion(work.executionId));
      const team = await prepareDelegatedRole(
        db,
        store,
        root,
        sessionId,
        work.executionId,
        'TeamWorkAnswer',
        { answers: valid },
      );
      const scope = {
        runId: team.run.runId,
        executionId: team.executionId,
        workspaceRoot: root,
        signal: new AbortController().signal,
      };
      await assert.rejects(
        service.answerTeamWork([{ id: 'env', selected: [] }], scope),
        /ask-invalid-input/,
      );
      const receipt = { type: 'team-work-answer', status: 'answered' };
      assert.deepEqual(await service.answerTeamWork(valid, scope), receipt);
      assert.deepEqual(await service.answerTeamWork(valid, scope), receipt);
      assert.deepEqual(await pending, {
        type: 'ask-answer',
        source: 'team',
        answers: valid,
        answerSources: [{ id: 'env', source: 'role' }],
      });
    } finally {
      await service.dispose();
    }
  });
});

test('停止仍在等待的 Work 同时关闭关联 Team 卡并拒绝迟到的用户答案', async () => {
  await fixture(async ({ store, root, databasePath, db }) => {
    const work = await prepare(store, root);
    const sessionId = await bindDelegatedAsk(store, db, databasePath, work.run.runId);
    const service = createQuestionService({
      store,
      readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
    });
    try {
      const controller = new AbortController();
      const workCancelled = assert.rejects(
        service.ask(questions, {
          runId: work.run.runId,
          executionId: work.executionId,
          workspaceRoot: root,
          signal: controller.signal,
        }),
        /ask-cancelled/,
      );
      await until(() => store.getQuestion(work.executionId));
      const team = await prepareDelegatedRole(
        db,
        store,
        root,
        sessionId,
        work.executionId,
        'Ask',
        questions,
      );
      const teamCancelled = assert.rejects(
        service.askTeamWork(questions, {
          runId: team.run.runId,
          executionId: team.executionId,
          workspaceRoot: root,
          signal: new AbortController().signal,
        }),
        /ask-expired/,
      );
      await until(() => store.getQuestion(team.executionId));
      controller.abort();
      await Promise.all([workCancelled, teamCancelled]);
      assert.equal((await store.getQuestion(work.executionId))?.status, 'cancelled');
      assert.equal((await store.getQuestion(team.executionId))?.status, 'cancelled');
      await assert.rejects(
        service.answerQuestion({ questionId: team.executionId, answers: valid }),
        /ask-expired/,
      );
    } finally {
      await service.dispose();
    }
  });
});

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

test('抽查批改拒绝跨运行、漏题和跳过题误判，幂等保存后重启保留', { timeout: 15000 }, () =>
  fixture(async ({ store, root, databasePath, db }) => {
    const input: AskInput = {
      questions: [
        ...questions.questions,
        { id: 'short', question: '说明理由', type: 'text', options: [] },
      ],
    };
    const { run, executionId } = await prepare(store, root, input, 'PopQuiz');
    await store.createQuestion({
      questionId: executionId,
      executionId,
      toolName: 'PopQuiz',
      questions: input,
      timeoutMs: null,
    });
    await store.answerQuestion({
      questionId: executionId,
      answers: [...valid, { id: 'short', selected: [] }],
    });
    const sql = new DatabaseSync(databasePath);
    const grades: PopQuizGrade[] = [
      { id: 'env', verdict: 'correct', explanation: '适合先验证。' },
      { id: 'short', verdict: 'uncertain', explanation: '未作答，无法判断。' },
    ];
    let lastGradingId = '';
    const grade = async (values: PopQuizGrade[], runId = run.runId) => {
      const gradingId = randomUUID();
      lastGradingId = gradingId;
      sql
        .prepare(
          "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) SELECT ?,run_id,step_id,?,message_id,?,ordinal+1,'PopQuiz','running',?,created_at,started_at FROM tool_executions WHERE execution_id=?",
        )
        .run(
          gradingId,
          gradingId,
          gradingId,
          JSON.stringify({ action: 'grade', quizId: executionId, grades: values }),
          executionId,
        );
      return store.gradePopQuiz({
        questionId: executionId,
        executionId: gradingId,
        runId,
        grades: values,
      });
    };
    try {
      await assert.rejects(() => grade(grades, 'another-run'));
      await assert.rejects(() => grade(grades.slice(0, 1)));
      await assert.rejects(() => grade([grades[0]!, { ...grades[1]!, verdict: 'incorrect' }]));
      assert.equal((await store.getQuestion(executionId))?.review?.status, 'checking');
      assert.equal((await store.getToolExecution(lastGradingId))?.savedQuizGrades, undefined);
      assert.deepEqual((await grade(grades)).review?.grades, grades);
      assert.deepEqual((await store.getToolExecution(lastGradingId))?.savedQuizGrades, grades);
      assert.deepEqual((await grade(grades)).review?.grades, grades);
      await assert.rejects(() => grade([{ ...grades[0]!, verdict: 'incorrect' }, grades[1]!]));
      assert.equal((await store.getToolExecution(lastGradingId))?.savedQuizGrades, undefined);
    } finally {
      sql.close();
    }
    db.close();
    const reopened = await openDatabase({ databasePath, migrationsDirectory });
    try {
      const saved = reopened.store.getQuestion(executionId)!;
      assert.equal(saved.review?.status, 'graded');
      assert.equal(saved.review?.reviewerName, 'LimeA');
      assert.deepEqual(saved.review?.grades, grades);
      assert.deepEqual(saved.answers, [...valid, { id: 'short', selected: [] }]);
    } finally {
      reopened.close();
    }
  }),
);

for (const action of ['cancel', 'dispose', 'immediate-continue'] as const)
  test(`抽查结果等待期间 ${action} 不丢失批改或提前返回`, { timeout: 15000 }, () =>
    fixture(async ({ store, root, databasePath, db }) => {
      const { run, executionId } = await prepare(store, root, questions, 'PopQuiz');
      await store.createQuestion({
        questionId: executionId,
        executionId,
        toolName: 'PopQuiz',
        questions,
        timeoutMs: null,
      });
      const service = createQuestionService({
        store,
        readAskSettings: async () => ({ askAnswerTimeoutMs: null }),
      });
      await assert.rejects(() => service.continuePopQuiz({ questionId: executionId }));
      await service.answerQuestion({ questionId: executionId, answers: valid });
      await assert.rejects(() => service.continuePopQuiz({ questionId: executionId }));
      const grades: PopQuizGrade[] = [
        { id: 'env', verdict: 'correct', explanation: '适合先验证。' },
      ];
      const gradingId = randomUUID();
      const input = { action: 'grade' as const, quizId: executionId, grades };
      const sql = new DatabaseSync(databasePath);
      try {
        sql
          .prepare(
            "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,created_at,started_at) SELECT ?,run_id,step_id,?,message_id,?,ordinal+1,'PopQuiz','running',?,created_at,started_at FROM tool_executions WHERE execution_id=?",
          )
          .run(gradingId, gradingId, gradingId, JSON.stringify(input), executionId);
      } finally {
        sql.close();
      }
      const proposed = await historicalToolObservation(
        store,
        (await store.getToolExecution(gradingId))!,
        JSON.stringify(input),
      );
      assert.doesNotMatch(String(proposed!.content), /savedInteraction/);
      const controller = new AbortController();
      let returned = false;
      let firstRefresh = true;
      const grading = service.popQuiz(input, {
        workspaceRoot: root,
        signal: controller.signal,
        executionId: gradingId,
        runId: run.runId,
        onStateChanged: async () => {
          if (firstRefresh && action === 'immediate-continue') {
            firstRefresh = false;
            await service.continuePopQuiz({ questionId: executionId });
          }
        },
      });
      void grading.then(
        () => {
          returned = true;
        },
        () => {},
      );
      try {
        await until(
          async () => (await store.getQuestion(executionId))?.review?.status === 'graded',
        );
        if (action === 'immediate-continue') {
          assert.equal((await grading).type, 'pop-quiz-graded');
          assert.ok((await store.getQuestion(executionId))?.review?.continuedAt);
        } else {
          await setImmediate();
          assert.equal(returned, false);
          const rejected = assert.rejects(
            grading,
            (error) => error instanceof AskError && error.code === 'ask-cancelled',
          );
          if (action === 'cancel') controller.abort();
          else await service.dispose();
          await rejected;
          assert.equal((await store.getQuestion(executionId))?.review?.continuedAt, null);
        }
        assert.deepEqual((await store.getQuestion(executionId))?.review?.grades, grades);
        // 运行已停止或进程重启后只能确认已保存结果，不重放工具。
        const message = await store.getMessage(run.outputMessageId);
        await store.finishRun({
          runId: run.runId,
          revision: 2,
          parts: message!.parts.map((part) =>
            part.state === 'streaming'
              ? { ...part, state: 'cancelled', endedAt: Date.now() }
              : part,
          ),
          status: 'cancelled',
        });
        db.close();
        const reopened = await openDatabase({ databasePath, migrationsDirectory });
        try {
          const saved = reopened.store.getQuestion(executionId)!;
          assert.deepEqual(saved.review?.grades, grades);
          assert.equal(saved.review?.awaitingContinue, false);
          const confirmed = reopened.store.continuePopQuiz({ questionId: executionId });
          assert.ok(confirmed.review?.continuedAt);
          assert.equal(
            reopened.store.continuePopQuiz({ questionId: executionId }).review?.continuedAt,
            confirmed.review?.continuedAt,
          );
          const history = reopened.store.getToolExecution(gradingId)!;
          assert.equal(history.status, 'cancelled');
          assert.equal(history.result, null);
          assert.deepEqual(history.savedQuizGrades, grades);
          const beforeContinue = await historicalToolObservation(
            { getQuestion: async () => saved },
            history,
            JSON.stringify(input),
          );
          assert.ok(String(beforeContinue!.content).includes(JSON.stringify(grades)));
          assert.ok(
            String(beforeContinue!.content).includes(
              `"continuedAt":${JSON.stringify(saved.review?.continuedAt)}`,
            ),
          );
          const observation = await historicalToolObservation(
            { getQuestion: async (id) => reopened.store.getQuestion(id) },
            history,
            JSON.stringify(input),
          );
          const content = String(observation!.content);
          const recovered = JSON.parse(content.slice(content.indexOf('\n') + 1));
          assert.equal(recovered.status, 'cancelled');
          assert.deepEqual(recovered.savedInteraction.grades, grades);
          assert.equal(recovered.savedInteraction.continuedAt, confirmed.review?.continuedAt);
          assert.match(content, /does not mean the entire tool completed/);
        } finally {
          reopened.close();
        }
      } finally {
        controller.abort();
        await service.dispose();
        await grading.catch(() => {});
      }
    }),
  );

for (const toolName of ['Ask', 'PopQuiz'] as const) {
  for (const answered of [false, true]) {
    test(
      `${toolName} 中断恢复后将${answered ? '已提交回答' : '未回答的尝试'}送入下一轮模型历史`,
      { timeout: 15000 },
      () =>
        fixture(async ({ store, root, db }) => {
          const { executionId } = await prepare(store, root, questions, toolName);
          await store.createQuestion({
            questionId: executionId,
            executionId,
            toolName,
            questions,
            timeoutMs: null,
          });
          if (answered) await store.answerQuestion({ questionId: executionId, answers: valid });
          db.store.interruptRuns('process-interrupted');
          const finished = Promise.withResolvers<RunEvent>();
          let received = '';
          const chat = createChatService({
            conversations: store,
            runs: createRunController({
              store,
              emit: (event) => {
                if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
                  finished.resolve(event);
              },
            }),
            createModelDriver: () => ({
              async *stream({ messages }) {
                received = JSON.stringify(messages);
                yield { type: 'text-delta', delta: '已读取历史' };
                yield { type: 'finish', finishReason: 'stop' };
              },
            }),
          });
          try {
            await chat.startRun(
              { sessionId: 'session', requestKey: randomUUID(), content: '继续' },
              { offeringId: 'test/model', apiKey: 'fake' },
            );
            const event = await finished.promise;
            assert.equal(event.type === 'run-finished' && event.status, 'completed');
            assert.ok(received.includes(executionId));
            assert.match(received, /not a new human request/);
            assert.equal(received.includes('savedInteraction'), answered);
            assert.equal(received.includes('selected'), answered);
            if (answered) assert.match(received, /开发/);
          } finally {
            await chat.dispose();
          }
        }),
    );
  }
}

for (const toolName of ['Ask', 'PopQuiz'] as const) {
  const mode = toolName === 'PopQuiz' ? 'learn' : 'work';
  const resultType = toolName === 'PopQuiz' ? 'pop-quiz-answer' : 'ask-answer';
  const input = toolName === 'PopQuiz' ? { topic: '环境选择', ...questions } : questions;
  test(
    `${toolName} 真实工具循环发布等待状态，整批答案持久化后可实时展示和历史回放`,
    { timeout: 20000 },
    () =>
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
          async *stream({ messages, tools }): AsyncGenerator<ModelEvent> {
            assert.deepEqual(
              tools?.map((tool) => tool.name),
              toolName === 'PopQuiz' ? ['Ask', 'PopQuiz'] : ['Ask'],
            );
            if (step++ === 0) {
              yield { type: 'tool-call', id: 'ask-1', name: toolName, input };
              yield { type: 'finish', toolCalls: true };
              return;
            }
            const body = JSON.parse(JSON.stringify(messages));
            const output = JSON.parse(
              body.findLast((message) => message.role === 'tool').content[0].output.value,
            );
            if (toolName === 'PopQuiz' && output.type === 'pop-quiz-graded') {
              assert.equal(output.grades[0].verdict, 'correct');
            } else {
              assert.deepEqual(output, {
                type: resultType,
                source: 'user',
                answers: valid,
                ...(toolName === 'PopQuiz' ? { quizId: output.quizId } : {}),
              });
              if (toolName === 'PopQuiz') {
                const pending = await store.getQuestion(output.quizId);
                assert.equal(pending?.review?.status, 'checking');
                assert.equal(pending.review.reviewerName, 'LimeA');
                yield {
                  type: 'tool-call',
                  id: 'grade-1',
                  name: 'PopQuiz',
                  input: {
                    action: 'grade',
                    quizId: output.quizId,
                    grades: [
                      { id: 'env', verdict: 'correct', explanation: '开发环境适合先验证。' },
                    ],
                  },
                };
                yield { type: 'finish', toolCalls: true };
                return;
              }
            }
            yield { type: 'text-delta', delta: '继续完成任务' };
            yield { type: 'finish' };
          },
        };
        const permissions = createToolPermissions(store, createWorkspacePaths());
        const runs = createRunController({
          store,
          tools: {
            store,
            definitions: [createAskTool(service), createPopQuizTool(service)],
            authorize: permissions.authorize,
          },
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
          assert.equal(question.purpose, toolName === 'PopQuiz' ? 'pop-quiz' : 'ask');
          assert.ok(
            events.some(
              (event) => event.type === 'tool-updated' && event.part.tool?.questionPending,
            ),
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
          if (toolName === 'PopQuiz') {
            await until(
              async () => (await store.getQuestion(question.questionId))?.review?.awaitingContinue,
            );
            await new Promise((resolve) => setTimeout(resolve, 100));
            assert.equal(step, 2, '批改完成但未确认时不得再次请求模型');
            assert.equal((await store.getRun(run.runId))?.status, 'running');
            for (const frame of frames.slice(before)) await live.apply(frame);
            assert.ok(
              live
                .getMessages()
                .some((message) =>
                  message.parts.some(
                    (part) => part.tool?.savedQuizGrades?.[0]?.verdict === 'correct',
                  ),
                ),
            );
            const confirmed = await service.continuePopQuiz({ questionId: question.questionId });
            assert.ok(confirmed.review?.continuedAt);
            assert.equal(confirmed.review?.awaitingContinue, false);
            const retried = await service.continuePopQuiz({ questionId: question.questionId });
            assert.equal(retried.review?.continuedAt, confirmed.review?.continuedAt);
          }
          const end = await finished.promise;
          assert.equal(end.type === 'run-finished' && end.status, 'completed');
          assert.equal(step, toolName === 'PopQuiz' ? 3 : 2);
          for (const frame of frames.slice(before)) await live.apply(frame);
          assert.ok(live.getMessages().some((message) => message.content === '继续完成任务'));
          live.close();
          stream.close('live');
          const saved = await store.getToolExecution(question.executionId);
          assert.deepEqual(saved?.result, {
            type: resultType,
            source: 'user',
            answers: valid,
            ...(toolName === 'PopQuiz' ? { quizId: question.questionId } : {}),
          });
          if (toolName === 'PopQuiz')
            assert.equal((await store.getQuestion(question.questionId))?.review?.status, 'graded');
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
      }, mode),
  );
}

for (const toolName of ['Ask', 'PopQuiz'] as const) {
  test(`${toolName} 不限时等待可取消，不生成工具结果，也不请求下一步模型`, { timeout: 15000 }, () =>
    fixture(
      async ({ store, root }) => {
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
            yield { type: 'tool-call', id: 'ask', name: toolName, input: questions };
            yield { type: 'finish', toolCalls: true };
          },
        };
        const runs = createRunController({
          store,
          tools: {
            store,
            definitions: [toolName === 'Ask' ? createAskTool(service) : createPopQuizTool(service)],
          },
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
      },
      toolName === 'PopQuiz' ? 'learn' : 'work',
    ),
  );

  test(`${toolName} 超时由后端定时器结算，没有界面轮询也可返回空答案`, { timeout: 15000 }, () =>
    fixture(async ({ store, root, databasePath }) => {
      const { executionId } = await prepare(store, root, questions, toolName);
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
        const result = await service[toolName === 'Ask' ? 'ask' : 'popQuiz'](questions, {
          workspaceRoot: root,
          executionId,
          runId: 'present',
          signal: new AbortController().signal,
        });
        assert.deepEqual(result, {
          type: toolName === 'Ask' ? 'ask-answer' : 'pop-quiz-answer',
          ...(toolName === 'PopQuiz' ? { quizId: executionId } : {}),
          source: 'timeout',
          answers: [],
        });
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
}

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

for (const toolName of ['Ask', 'PopQuiz'] as const)
  for (const answered of [false, true])
    test(
      `${toolName} 后台启动核对保留已存答案并清理终止运行遗留问题 answered=${answered}`,
      { timeout: 15000 },
      () =>
        fixture(async ({ store, root, databasePath, db }) => {
          const { run, executionId } = await prepare(store, root, questions, toolName);
          const record = await store.createQuestion({
            questionId: executionId,
            executionId,
            toolName,
            questions,
            timeoutMs: null,
          });
          if (answered)
            await store.answerQuestion({ questionId: record.questionId, answers: valid });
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
            if (toolName === 'PopQuiz' && answered)
              assert.equal(saved.review?.status, 'interrupted');
            assert.deepEqual(saved.answers, answered ? valid : []);
            const tool = reopened.store.getToolExecution(executionId)!;
            assert.equal(tool.status, 'cancelled');
            assert.equal(tool.result, null);
            assert.equal(tool.errorCode, 'ask-expired');
            assert.deepEqual(
              tool.savedAskResult,
              toolName === 'Ask' && answered
                ? { type: 'ask-answer', source: 'user', answers: valid }
                : undefined,
            );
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

for (const baseline of ['0023', '0035'])
  test(
    `从含工具记录的 ${baseline} 旧库升级保留结果和模式，拒绝跨运行关联`,
    { timeout: 20000 },
    () =>
      fixture(async ({ databasePath, root }) => {
        const directory = dirname(databasePath),
          oldMigrations = join(directory, 'old-migrations');
        await mkdir(oldMigrations);
        const manifest = JSON.parse(
          await readFile(join(migrationsDirectory, 'manifest.json'), 'utf8'),
        ).filter((entry: { id: string }) => entry.id.slice(0, 4) <= baseline);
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
        legacy.close();
        const conversationMode = baseline === '0035' ? 'chat' : 'work';
        await writeFile(join(root, 'migration.txt'), '旧结果必须保留');
        const input = { file_path: 'migration.txt' };
        const result = await createReadTool(createFileReader()).execute(input, {
          workspaceRoot: root,
          signal: new AbortController().signal,
        });
        // Construct the historical schema directly: current repositories require later tables.
        const historical = new DatabaseSync(legacyPath);
        const seed = (
          sessionId: string,
          name: 'Read' | 'Ask',
          toolInput: unknown,
          toolResult: unknown,
        ) => {
          const runId = randomUUID(),
            inputId = randomUUID(),
            outputId = randomUUID();
          const stepId = randomUUID(),
            executionId = randomUUID(),
            partId = randomUUID();
          const now = Date.now();
          historical
            .prepare(
              'INSERT INTO sessions(session_id,title,created_at,updated_at,next_sequence,workspace_id,workspace_root,workspace_bound_at,permission_mode) VALUES(?,?,?,?,3,?,?,?,?)',
            )
            .run(sessionId, '旧会话', now, now, 'legacy-workspace', root, now, 'auto');
          historical
            .prepare(
              "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at,workspace_id,workspace_root,permission_mode,policy_version) VALUES(?,?,?,?,?,'completed',?,?,?,?,?,1)",
            )
            .run(
              runId,
              sessionId,
              randomUUID(),
              inputId,
              outputId,
              now,
              now,
              'legacy-workspace',
              root,
              'auto',
            );
          if (baseline === '0035') {
            historical
              .prepare('UPDATE sessions SET conversation_mode=? WHERE session_id=?')
              .run(conversationMode, sessionId);
            historical
              .prepare('UPDATE runs SET conversation_mode=? WHERE run_id=?')
              .run(conversationMode, runId);
          }
          for (const [id, role, sequence] of [
            [inputId, 'user', 1],
            [outputId, 'assistant', 2],
          ] as const)
            historical
              .prepare(
                "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,content,created_at,updated_at) VALUES(?,?,?,?,?,'complete','',?,?)",
              )
              .run(id, sessionId, runId, sequence, role, now, now);
          historical
            .prepare(
              "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at,finished_at) VALUES(?,?,0,'complete',?,?)",
            )
            .run(stepId, runId, now, now);
          historical
            .prepare(
              "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,input_json,result_json,created_at,started_at,finished_at) VALUES(?,?,?,?,?,?,0,?,'succeeded',?,?,?,?,?)",
            )
            .run(
              executionId,
              runId,
              stepId,
              randomUUID(),
              outputId,
              partId,
              name,
              JSON.stringify(toolInput),
              JSON.stringify(toolResult),
              now,
              now,
              now,
            );
          historical
            .prepare(
              "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at,tool_execution_id) VALUES(?,?,0,'tool','','complete',?,?,?)",
            )
            .run(outputId, partId, now, now, executionId);
          if (name === 'Ask')
            historical
              .prepare(
                "INSERT INTO tool_questions(question_id,execution_id,run_id,session_id,questions_json,status,answers_json,created_at,decided_at) VALUES(?,?,?,?,?,'answered',?,?,?)",
              )
              .run(
                executionId,
                executionId,
                runId,
                sessionId,
                JSON.stringify(questions),
                JSON.stringify(valid),
                now,
                now,
              );
          return { executionId, run: { runId } };
        };
        let oldTool: ReturnType<typeof seed>;
        let oldQuestion: { executionId: string } | undefined;
        try {
          historical.exec('PRAGMA foreign_keys=ON; BEGIN');
          historical
            .prepare(
              "INSERT INTO workspaces(workspace_id,root,kind,last_selected_at) VALUES(?,?,'project',?)",
            )
            .run('legacy-workspace', root, Date.now());
          oldTool = seed('session', 'Read', input, result);
          if (baseline === '0035')
            oldQuestion = seed('legacy-ask', 'Ask', questions, {
              type: 'ask-answer',
              source: 'user',
              answers: valid,
            });
          historical.exec('COMMIT');
        } finally {
          if (historical.isTransaction) historical.exec('ROLLBACK');
          historical.close();
        }
        const upgraded = await openDatabase({ databasePath: legacyPath, migrationsDirectory });
        try {
          assert.deepEqual(upgraded.store.getToolExecution(oldTool.executionId)?.result, result);
          assert.equal(upgraded.store.getSession('session')?.conversationMode, conversationMode);
          assert.equal(
            upgraded.store.getRun(oldTool.run.runId)?.conversationMode,
            conversationMode,
          );
          const store = wrap(upgraded);
          if (oldQuestion) {
            assert.equal(upgraded.store.getQuestion(oldQuestion.executionId)?.purpose, 'ask');
            assert.deepEqual(upgraded.store.getQuestion(oldQuestion.executionId)?.answers, valid);
            assert.deepEqual(upgraded.store.getToolExecution(oldQuestion.executionId)?.result, {
              type: 'ask-answer',
              source: 'user',
              answers: valid,
            });
          }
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
                  .prepare(
                    "UPDATE sessions SET conversation_mode='group' WHERE session_id='session'",
                  )
                  .run(),
              /CHECK/,
            );
            assert.throws(
              () =>
                sql
                  .prepare("UPDATE runs SET conversation_mode='group' WHERE run_id=?")
                  .run(oldTool.run.runId),
              /CHECK/,
            );
            assert.throws(
              () =>
                sql
                  .prepare(
                    "UPDATE sessions SET workspace_root='changed' WHERE session_id='session'",
                  )
                  .run(),
              /workspace-binding-immutable/,
            );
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
