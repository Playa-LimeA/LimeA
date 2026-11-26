import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { loadMigrations, migrateDatabase } from '../../infrastructure/database/migrations.ts';
import { createRepositories } from '../../infrastructure/database/repositories.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../ports/context-archive-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { ContextArchivePage } from '../../shared/contracts/context-archive.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamReadReceipt } from '../../shared/contracts/team-read.ts';
import type { ToolName, ToolResult } from '../../shared/contracts/tools/tool.ts';
import {
  createContextArchiveService,
  CONTEXT_ARCHIVE_RULE_VERSION,
} from './context-archive-service.ts';
import { ContextCompactionError, ContextCompactionLimitError } from './context-compaction.ts';
import { teamDirectSessionId } from './team-direct-session.ts';

function asyncStore(raw: ReturnType<typeof createRepositories>) {
  return Object.fromEntries(
    Object.entries(raw).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, raw, args),
    ]),
  ) as unknown as ContextArchiveStore & ContextCompactionProgressStore & ConversationStore;
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-context-archive-service-'));
  const path = join(directory, 'state.sqlite');
  const database = await openDatabase({
    databasePath: path,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const sql = new DatabaseSync(path, { readOnly: true });
  const store = asyncStore(database.store);
  await store.createSession({ sessionId: 'archive-session', title: '私有归档测试' });
  let runIndex = 0;
  async function begin(content = '继续整理') {
    const runId = `archive-run-${++runIndex}`;
    return store.beginRun({
      sessionId: 'archive-session',
      runId,
      requestKey: runId,
      inputMessageId: `${runId}-input`,
      outputMessageId: `${runId}-output`,
      content,
      modelRef: 'test/model',
    });
  }
  async function turn(
    content: string,
    answer = '已记录',
    status: 'completed' | 'cancelled' | 'failed' = 'completed',
  ) {
    const run = await begin(content);
    await store.finishRun({ runId: run.runId, revision: 1, content: answer, status });
    return (await store.getMessage(run.outputMessageId))!.sequence;
  }
  function compact(
    runId: string,
    throughSequence: number,
    model: ModelDriver,
    extra: Partial<Parameters<ReturnType<typeof createContextArchiveService>['compact']>[0]> = {},
    customStore: ContextArchiveStore & ContextCompactionProgressStore = store,
  ) {
    return createContextArchiveService({ store: customStore }).compact({
      runId,
      throughSequence,
      expectedThroughSequence: 0,
      model,
      modelRef: 'test/model',
      signal: new AbortController().signal,
      requestBudget: { remaining: 64 },
      ...extra,
    });
  }
  return {
    store,
    sql,
    begin,
    turn,
    compact,
    async close() {
      sql.close();
      database.close();
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-context-archive-service-')));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

function modelFixture(options: { window?: number; content?: string; failAt?: number } = {}) {
  const requests: Parameters<ModelDriver['stream']>[0][] = [];
  const window = options.window ?? 8192;
  const model: ModelDriver = {
    contextWindow: window,
    modelId: 'fixture/model',
    async *stream(input): AsyncIterable<ModelEvent> {
      requests.push(input);
      assert.equal(input.contextSummary, true);
      assert.equal(input.allowToolCalls, false);
      assert.equal(input.tools, undefined);
      assert.ok(
        Buffer.byteLength(String(input.messages[0]!.content)) + input.summaryMaxOutputTokens! <=
          window * 0.8,
        'the entire actual prompt and output reservation must fit the small model window',
      );
      yield {
        type: 'text-delta',
        delta: options.content ?? '目标与限制已记录；未知工具结果必须核对，原始材料可回查。',
      };
      yield {
        type: 'finish',
        finishReason: requests.length === options.failAt ? 'length' : 'stop',
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          reasoningTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
        },
      };
    },
  };
  return { model, requests };
}

test('升级隔离旧团队文件索引，重建模型请求仅收到读取回执', async () => {
  using db = new DatabaseSync(':memory:');
  const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
  const upgrade = migrations.findIndex(({ id }) => id === '0108_team_read_archive_visibility');
  assert.ok(upgrade > 0);
  const migrate = (items: typeof migrations) =>
    migrateDatabase(
      db,
      items,
      () => {},
      async () => {},
    );
  await migrate(migrations.slice(0, upgrade));
  const raw = createRepositories(db);
  const characterId = BLANK_CHARACTER_ID;
  raw.initializeCharacterLibrary([
    {
      summary: {
        characterId,
        revision: 1,
        name: '助理',
        description: '',
        version: '1',
        avatar: null,
        cover: null,
        builtin: false,
      },
      runtime: { soul: '', worldbook: [] },
      archive: new Uint8Array(),
    },
  ]);
  const sessionId = teamDirectSessionId(characterId);
  const start = (createSession: boolean) =>
    raw.beginRun({
      sessionId,
      characterId,
      conversationMode: 'chat',
      createSession,
      content: '检查项目记录',
      runId: randomUUID(),
      requestKey: randomUUID(),
      inputMessageId: randomUUID(),
      outputMessageId: randomUUID(),
    });
  const prior = start(true);
  const original = 'team-private-file-original-line';
  const input = { file_path: 'project.txt' };
  const tool = {
    executionId: 'read-project',
    stepId: 'read-step',
    callId: 'call-read',
    name: 'Read',
    status: 'input-streaming',
    inputText: JSON.stringify(input),
    startedAt: null,
    finishedAt: null,
  } as const;
  raw.beginModelStep({ runId: prior.runId, stepId: tool.stepId, ordinal: 0 });
  raw.beginTool({
    ...tool,
    runId: prior.runId,
    messageId: prior.outputMessageId,
    partId: 'read-part',
    ordinal: 0,
    revision: 1,
    parts: [
      {
        partId: 'read-part',
        kind: 'tool',
        ordinal: 0,
        text: tool.inputText,
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
        tool,
      },
    ],
  });
  raw.finishModelStep(tool.stepId);
  raw.queueTool({ executionId: tool.executionId, input });
  raw.claimTool(tool.executionId);
  raw.finishTool({
    executionId: tool.executionId,
    status: 'succeeded',
    result: {
      type: 'text',
      filePath: input.file_path,
      content: original,
      startLine: 1,
      endLine: 1,
      nextOffset: null,
      truncated: false,
      truncationReason: null,
      isPartialView: false,
      sizeBytes: original.length,
      mtimeMs: 1,
    },
  });
  const imageId = randomUUID();
  const imageDigest = 'd'.repeat(64);
  const privateMatch = 'matches-only-in-tool-output.txt';
  for (const [name, args, result] of [
    [
      'Glob',
      { pattern: '**/*.txt' },
      {
        type: 'glob',
        rootPath: 'E:/test-project',
        files: [privateMatch],
        visitedEntries: 5,
        matchedFiles: 1,
        scanComplete: true,
        truncated: false,
        truncationReason: null,
      },
    ],
    [
      'ReadImage',
      { file_path: 'picture.png' },
      {
        type: 'image-reference',
        imageRefId: imageId,
        filePath: 'picture.png',
        mediaType: 'image/png',
        sizeBytes: 300,
        sha256: imageDigest,
      },
    ],
  ] satisfies [ToolName, unknown, ToolResult][]) {
    const message = raw.getMessage(prior.outputMessageId)!;
    const ordinal = message.parts.length;
    const partId = `part-${name}`;
    const next = {
      ...tool,
      name,
      executionId: name === 'ReadImage' ? imageId : 'find-project',
      stepId: `step-${name}`,
      callId: `call-${name}`,
      inputText: JSON.stringify(args),
    };
    raw.beginModelStep({ runId: prior.runId, stepId: next.stepId, ordinal });
    raw.beginTool({
      ...next,
      runId: prior.runId,
      messageId: prior.outputMessageId,
      partId,
      ordinal,
      revision: message.revision + 1,
      parts: [
        ...message.parts,
        {
          partId,
          kind: 'tool',
          ordinal,
          text: next.inputText,
          state: 'complete',
          startedAt: 1,
          endedAt: 2,
          tool: next,
        },
      ],
    });
    raw.finishModelStep(next.stepId);
    raw.queueTool({ executionId: next.executionId, input: args });
    raw.claimTool(next.executionId);
    raw.finishTool({ executionId: next.executionId, status: 'succeeded', result });
  }
  const reply = raw.getMessage(prior.outputMessageId)!;
  raw.finishRun({
    runId: prior.runId,
    revision: reply.revision + 1,
    status: 'completed',
    parts: [
      ...reply.parts,
      {
        partId: 'reply',
        ordinal: reply.parts.length,
        kind: 'text',
        text: '已读',
        state: 'complete',
        startedAt: 3,
        endedAt: 4,
      },
    ],
  });
  const current = start(false);
  const through = reply.sequence;
  for (const [jobId, status] of [
    ['legacy-published', 'published'],
    ['legacy-draft', 'ready'],
  ] as const)
    db.prepare('INSERT INTO context_archive_jobs VALUES(?,?,?,1,?,0,?,?)').run(
      jobId,
      sessionId,
      current.runId,
      status,
      through,
      JSON.stringify({ ruleVersion: CONTEXT_ARCHIVE_RULE_VERSION, previousRootPageId: null }),
    );
  db.prepare('INSERT INTO context_archive_chunks VALUES(?,?,?,?,?,?,?)').run(
    'legacy-source',
    'legacy-published',
    sessionId,
    0,
    original,
    'legacy-hash',
    '{}',
  );
  db.prepare(
    `INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at,finished_at)
    VALUES('legacy-attempt',?,?,'test/model','succeeded',1,2)`,
  ).run(sessionId, current.runId);
  db.prepare('INSERT INTO context_archive_pages VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
    'legacy-root',
    'legacy-published',
    sessionId,
    '旧摘要',
    1,
    original,
    'legacy-hash',
    'legacy-input-hash',
    '[]',
    'legacy-attempt',
    2,
  );
  db.prepare('INSERT INTO context_archive_heads VALUES(?,?,?,?,7)').run(
    sessionId,
    'legacy-published',
    'legacy-root',
    through,
  );
  db.prepare('INSERT INTO context_compactions VALUES(?,?,?,?,?,1)').run(
    sessionId,
    through,
    original,
    current.runId,
    2,
  );

  await migrate(migrations);
  const upgraded = createRepositories(db);
  assert.equal(upgraded.getContextCompaction(sessionId), null);
  assert.equal(upgraded.getContextArchiveHead({ runId: current.runId }), null);
  assert.deepEqual(
    upgraded.queryContextArchive({ runId: current.runId, action: 'search', query: original }).items,
    [],
  );
  for (const [target, id] of [
    ['source', 'legacy-source'],
    ['page', 'legacy-root'],
  ] as const)
    assert.throws(
      () => upgraded.queryContextArchive({ runId: current.runId, action: 'read', target, id }),
      /不可访问/,
    );
  assert.throws(
    () =>
      upgraded.listContextArchiveChunks({
        runId: current.runId,
        jobId: 'legacy-draft',
        generation: 1,
      }),
    /不可访问/,
  );
  assert.equal(
    db
      .prepare("SELECT status FROM context_compaction_attempts WHERE attempt_id='legacy-attempt'")
      .get()?.status,
    'succeeded',
  );
  assert.equal(
    db.prepare("SELECT content FROM context_archive_chunks WHERE chunk_id='legacy-source'").get()
      ?.content,
    original,
  );
  assert.equal(upgraded.getToolExecution(tool.executionId)?.result?.type, 'text');

  const model = modelFixture();
  const head = await createContextArchiveService({ store: asyncStore(upgraded) }).compact({
    runId: current.runId,
    throughSequence: through,
    expectedThroughSequence: 0,
    model: model.model,
    modelRef: 'test/model',
    signal: new AbortController().signal,
    requestBudget: { remaining: 64 },
  });
  assert.equal(head.revision, 8);
  const requests = JSON.stringify(model.requests);
  assert.ok(requests.includes(teamReadReceipt.type));
  assert.ok(!requests.includes(original));
  assert.ok(!requests.includes(privateMatch));
  assert.ok(!requests.includes(imageDigest));
  assert.deepEqual(
    upgraded.queryContextArchive({ runId: current.runId, action: 'search', query: original }).items,
    [],
  );
});

test('小窗口分批生成材料和多层入口，原始记录完整保留并绑定真实请求', async () => {
  const f = await fixture();
  try {
    const text = '先前确认的事实🌱。'.repeat(160);
    const through = await f.turn(text, '已确认其中一项，另一项仍未知', 'cancelled');
    const run = await f.begin();
    const model = modelFixture({ window: 2048 });
    const updates: ContextCompactionProgress[] = [];
    const head = await f.compact(run.runId, through, model.model, {
      onProgress(state) {
        assert.ok(
          state.completedBatches <=
            Number(f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n']),
        );
        updates.push(state);
      },
    });
    assert.equal(head.throughSequence, through);
    const counts = f.sql
      .prepare('SELECT level,count(*) n FROM context_archive_pages GROUP BY level')
      .all();
    assert.ok(counts.some((row) => row['level'] === 0 && Number(row['n']) > 1));
    assert.ok(counts.some((row) => Number(row['level']) >= 2));
    assert.equal(
      f.sql
        .prepare("SELECT count(*) n FROM context_compaction_attempts WHERE status='succeeded'")
        .get()!['n'],
      model.requests.length,
    );
    assert.equal(
      f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'],
      model.requests.length,
    );
    const chunks = f.sql
      .prepare('SELECT content,origin FROM context_archive_chunks ORDER BY ordinal')
      .all();
    assert.ok(chunks.some((row) => String(row['content']).includes('先前确认的事实')));
    assert.ok(
      chunks.some((row) => JSON.parse(String(row['origin'])).messageStatus === 'interrupted'),
    );
    assert.equal((await f.store.getMessage('archive-run-1-input'))!.content, text);
    assert.deepEqual(
      [...new Set(updates.map((state) => state.phase))],
      ['preparing', 'freezing', 'material', 'index', 'publishing'],
    );
    assert.equal(updates[0]!.status, 'running');
    const final = updates.at(-1)!;
    assert.equal(final.status, 'completed');
    assert.equal(final.completedBatches, model.requests.length);
    assert.equal(final.reusedBatches, 0);
    assert.deepEqual((await f.store.getMessage(run.outputMessageId))!.contextCompaction, final);
    for (let i = 1; i < updates.length; i++) {
      assert.ok(updates[i]!.revision > updates[i - 1]!.revision);
      assert.ok(updates[i]!.completedBatches >= updates[i - 1]!.completedBatches);
    }
    assert.equal((await f.store.getMessage(run.inputMessageId))!.contextCompaction, undefined);
  } finally {
    await f.close();
  }
});

test('保存材料页后取消，下轮认领同一任务且不重复生成已保存范围', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('唯一原始事实。'.repeat(500));
    const first = await f.begin();
    const controller = new AbortController();
    let savedPage: ContextArchivePage | undefined;
    const wrapped: ContextArchiveStore & ContextCompactionProgressStore = {
      ...f.store,
      async saveContextArchivePage(input) {
        const page = await f.store.saveContextArchivePage(input);
        savedPage = page;
        controller.abort();
        return page;
      },
    };
    const before = modelFixture();
    await assert.rejects(
      f.compact(first.runId, through, before.model, { signal: controller.signal }, wrapped),
      ContextCompactionError,
    );
    assert.ok(savedPage);
    const cancelled = (await f.store.getMessage(first.outputMessageId))!.contextCompaction!;
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.completedBatches, 1);
    assert.equal(before.requests.length, 1);
    assert.equal(await f.store.getContextArchiveHead({ runId: first.runId }), null);
    assert.equal(f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'], 1);
    await f.store.finishRun({ runId: first.runId, revision: 1, status: 'cancelled', content: '' });
    const second = await f.begin();
    const after = modelFixture();
    const head = await f.compact(second.runId, through, after.model);
    assert.equal(head.jobId, savedPage.jobId);
    const resumed = (await f.store.getMessage(second.outputMessageId))!.contextCompaction!;
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.reusedBatches, 1);
    assert.equal(resumed.completedBatches, after.requests.length + 1);
    assert.deepEqual(
      (await f.store.getMessage(first.outputMessageId))!.contextCompaction,
      cancelled,
    );
    const retained = f.sql
      .prepare('SELECT attempt_id,content FROM context_archive_pages WHERE page_id=?')
      .get(savedPage.pageId)!;
    assert.equal(retained['attempt_id'], savedPage.attemptId);
    assert.equal(retained['content'], savedPage.content);
    assert.equal(
      f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'],
      after.requests.length + 1,
    );
  } finally {
    await f.close();
  }
});

test('页面保存后进度写入失败，失败提示仍核对真实批次且不发布入口', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('已保存的真实历史。'.repeat(500));
    const run = await f.begin();
    const model = modelFixture();
    let injected = false;
    const wrapped: ContextArchiveStore & ContextCompactionProgressStore = {
      ...f.store,
      async updateContextCompactionProgress(input) {
        if (!injected && input.status === 'running' && input.completedBatches === 1) {
          injected = true;
          throw new Error('progress-write-failed');
        }
        return f.store.updateContextCompactionProgress(input);
      },
    };
    const updates: ContextCompactionProgress[] = [];
    await assert.rejects(
      f.compact(
        run.runId,
        through,
        model.model,
        { onProgress: (state) => updates.push(state) },
        wrapped,
      ),
      /progress-write-failed/,
    );
    assert.equal(injected, true);
    assert.equal(model.requests.length, 1);
    const final = (await f.store.getMessage(run.outputMessageId))!.contextCompaction!;
    assert.equal(final.status, 'failed');
    assert.equal(final.completedBatches, 1);
    assert.deepEqual(updates.at(-1), final);
    assert.equal(await f.store.getContextArchiveHead({ runId: run.runId }), null);
  } finally {
    await f.close();
  }
});

test('截断请求保留用量和已成功材料，不发布不完整入口', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('原文中的事实。'.repeat(500));
    const run = await f.begin();
    const model = modelFixture({ failAt: 2 });
    await assert.rejects(f.compact(run.runId, through, model.model), ContextCompactionError);
    const failed = (await f.store.getMessage(run.outputMessageId))!.contextCompaction!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.phase, 'material');
    assert.equal(failed.completedBatches, 1);
    assert.equal(await f.store.getContextArchiveHead({ runId: run.runId }), null);
    assert.equal(f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'], 1);
    const failedAttempt = f.sql
      .prepare(
        "SELECT input_tokens,output_tokens FROM context_compaction_attempts WHERE status='failed'",
      )
      .get()!;
    assert.equal(failedAttempt['input_tokens'], 100);
    assert.equal(failedAttempt['output_tokens'], 20);
    assert.equal(
      f.sql
        .prepare("SELECT count(*) n FROM context_compaction_attempts WHERE status='requesting'")
        .get()!['n'],
      0,
    );
  } finally {
    await f.close();
  }
});

test('跨材料和分层共享请求限额，耗尽不发额外请求或移动边界', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('有界批次。'.repeat(500));
    const run = await f.begin();
    const model = modelFixture();
    const requestBudget = { remaining: 2 };
    await assert.rejects(
      f.compact(run.runId, through, model.model, { requestBudget }),
      ContextCompactionLimitError,
    );
    assert.equal(model.requests.length, 2);
    assert.equal(requestBudget.remaining, 0);
    assert.equal(await f.store.getContextArchiveHead({ runId: run.runId }), null);
    assert.equal(
      f.sql.prepare('SELECT count(*) n FROM context_compaction_attempts').get()!['n'],
      2,
    );
    assert.equal(f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'], 2);
  } finally {
    await f.close();
  }
});

test('换成小窗口仍复用旧材料，并按子范围整理过大的旧页', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('保留资料。'.repeat(400));
    const first = await f.begin();
    const controller = new AbortController();
    let retained: ContextArchivePage | undefined;
    const wrapped: ContextArchiveStore & ContextCompactionProgressStore = {
      ...f.store,
      async saveContextArchivePage(input) {
        retained = await f.store.saveContextArchivePage(input);
        controller.abort();
        return retained;
      },
    };
    await assert.rejects(
      f.compact(
        first.runId,
        through,
        modelFixture({ content: '中'.repeat(250) }).model,
        { signal: controller.signal },
        wrapped,
      ),
      ContextCompactionError,
    );
    assert.equal(Buffer.byteLength(retained!.content), 750);
    await f.store.finishRun({ runId: first.runId, revision: 1, status: 'cancelled', content: '' });
    const second = await f.begin();
    const model = modelFixture({ window: 2048 });
    const head = await f.compact(second.runId, through, model.model);
    assert.equal(head.jobId, retained!.jobId);
    const refs = f.sql
      .prepare('SELECT inputs FROM context_archive_pages WHERE level>0')
      .all()
      .flatMap(
        (row) =>
          JSON.parse(String(row['inputs'])) as Array<{ id: string; start: number; end: number }>,
      );
    const oldRanges = refs.filter((range) => range.id === retained!.pageId);
    assert.ok(oldRanges.length > 1, 'the retained page must be split to fit the smaller model');
    assert.equal(Math.min(...oldRanges.map((range) => range.start)), 0);
    assert.equal(Math.max(...oldRanges.map((range) => range.end)), retained!.content.length);
  } finally {
    await f.close();
  }
});

test('第二次压缩引用旧根而不覆盖旧材料，旧原文仍可在本会话检索', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('历史唯一证据：海蓝色独角鲸', '已保存旧信息');
    const first = await f.begin('新增要求：保留原来的来源');
    const oldHead = await f.compact(first.runId, through, modelFixture().model);
    const oldPages = Number(
      f.sql.prepare('SELECT count(*) n FROM context_archive_pages').get()!['n'],
    );
    await f.store.finishRun({
      runId: first.runId,
      revision: 1,
      status: 'completed',
      content: '新工作完成',
    });
    const nextThrough = (await f.store.getMessage(first.outputMessageId))!.sequence;
    const second = await f.begin();
    const head = await f.compact(second.runId, nextThrough, modelFixture().model, {
      expectedThroughSequence: through,
    });
    assert.notEqual(head.jobId, oldHead.jobId);
    assert.equal(
      Number(
        f.sql
          .prepare('SELECT count(*) n FROM context_archive_pages WHERE job_id=?')
          .get(oldHead.jobId)!['n'],
      ),
      oldPages,
    );
    assert.ok(
      f.sql
        .prepare('SELECT inputs FROM context_archive_pages WHERE job_id=? AND level>0')
        .all(head.jobId)
        .some((row) => String(row['inputs']).includes(oldHead.rootPageId)),
    );
    let cursor: string | undefined;
    let found = false;
    do {
      const result = await f.store.queryContextArchive({
        runId: second.runId,
        action: 'search',
        query: '海蓝色独角鲸',
        ...(cursor ? { cursor } : {}),
      });
      found ||= Boolean(result.items?.length);
      cursor = result.nextCursor ?? undefined;
    } while (cursor && !found);
    assert.equal(found, true);
  } finally {
    await f.close();
  }
});

test('旧摘要升级从实际原文重建，不把旧模型结论当成原始证据', async () => {
  const f = await fixture();
  try {
    const through = await f.turn('原始事实：用户要求保留蓝色版本', '原始回答：尚未执行');
    const oldRun = await f.begin('继续');
    await f.store.beginContextCompactionAttempt({
      attemptId: 'legacy-summary-attempt',
      runId: oldRun.runId,
      sessionId: 'archive-session',
      modelId: 'legacy/model',
    });
    await f.store.saveContextCompaction({
      attemptId: 'legacy-summary-attempt',
      runId: oldRun.runId,
      sessionId: 'archive-session',
      throughSequence: through,
      expectedThroughSequence: 0,
      summary: '旧生成摘要：错误地声称选择红色且已执行',
    });
    await f.store.finishRun({
      runId: oldRun.runId,
      revision: 1,
      content: '等后续核对',
      status: 'completed',
    });
    const nextThrough = (await f.store.getMessage(oldRun.outputMessageId))!.sequence;
    const run = await f.begin();
    const model = modelFixture();
    await f.compact(run.runId, nextThrough, model.model, { expectedThroughSequence: through });
    const actualSources = f.sql
      .prepare('SELECT content FROM context_archive_chunks ORDER BY ordinal')
      .all()
      .map((r) => String(r['content']))
      .join('');
    assert.match(actualSources, /用户要求保留蓝色版本/);
    assert.match(actualSources, /尚未执行/);
    assert.doesNotMatch(actualSources, /错误地声称选择红色/);
    assert.match(JSON.stringify(model.requests.map((r) => r.messages)), /用户要求保留蓝色版本/);
  } finally {
    await f.close();
  }
});

test('中断运行的失败与未知工具按真实记录冻结，每个材料片段保留执行状态', async () => {
  const f = await fixture();
  try {
    const run = await f.begin('检查已经执行过的工具');
    let revision = 0;
    const parts: ChatMessagePart[] = [];
    for (const status of ['failed', 'unknown'] as const) {
      const ordinal = parts.length;
      const executionId = `archive-tool-${status}`;
      const stepId = `archive-step-${status}`;
      const callId = `archive-call-${status}`;
      await f.store.beginModelStep({ runId: run.runId, stepId, ordinal });
      parts.push({
        partId: executionId,
        kind: 'tool',
        ordinal,
        text: '{"pattern":"*"}',
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
        tool: {
          executionId,
          stepId,
          callId,
          name: 'Glob',
          status: 'input-streaming',
          inputText: '{"pattern":"*"}',
          startedAt: null,
          finishedAt: null,
        },
      });
      await f.store.beginTool({
        name: 'Glob',
        executionId,
        runId: run.runId,
        stepId,
        callId,
        messageId: run.outputMessageId,
        partId: executionId,
        ordinal,
        revision: ++revision,
        parts,
      });
      await f.store.finishModelStep(stepId);
      await f.store.queueTool({ executionId, input: { pattern: `${status}不可重放` } });
      await f.store.claimTool(executionId);
      await f.store.finishTool({
        executionId,
        status,
        errorCode: 'test-uncertain',
        errorMessage: '需要核对当前状态',
      });
    }
    await f.store.finishRun({
      runId: run.runId,
      revision: revision + 1,
      parts: (await f.store.getMessage(run.outputMessageId))!.parts,
      status: 'cancelled',
    });
    const through = (await f.store.getMessage(run.outputMessageId))!.sequence;
    const current = await f.begin();
    const model = modelFixture({ window: 2048 });
    await f.compact(current.runId, through, model.model);
    const chunks = f.sql
      .prepare('SELECT content,origin FROM context_archive_chunks ORDER BY ordinal')
      .all();
    for (const status of ['failed', 'unknown']) {
      const tools = chunks.filter(
        (row) => JSON.parse(String(row['origin'])).executionId === `archive-tool-${status}`,
      );
      assert.ok(tools.length > 0);
      assert.ok(tools.every((row) => JSON.parse(String(row['origin'])).state === status));
      assert.match(
        tools.map((row) => String(row['content'])).join(''),
        new RegExp(`"status":"${status}"`),
      );
      assert.ok(
        model.requests.some((request) =>
          String(request.messages[0]!.content).includes(`记录状态=${status}`),
        ),
      );
    }
  } finally {
    await f.close();
  }
});
