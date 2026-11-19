import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from './open-database.ts';
import { createDatabaseClient } from './client.ts';
import type {
  ContextArchiveChunk,
  ContextArchiveInput,
  ContextArchiveJob,
  ContextArchivePage,
} from '../../shared/contracts/context-archive.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { StorageError } from './errors.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const code = (expected: string) => (error: unknown) =>
  (error as StorageError).detail?.code === expected;
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-context-archive-db-'));
  const databasePath = join(directory, 'archive.sqlite');
  let database = await openDatabase({ databasePath, migrationsDirectory });
  let sequence = 0;
  const begin = (sessionId: string, content = '继续') => {
    const n = ++sequence;
    if (!database.store.getSession(sessionId))
      database.store.createSession({ sessionId, title: sessionId });
    return database.store.beginRun({
      sessionId,
      runId: `run_${n}`,
      requestKey: `key_${n}`,
      inputMessageId: `user_${n}`,
      outputMessageId: `assistant_${n}`,
      content,
    });
  };
  const finish = (
    run: RunRecord,
    status: 'completed' | 'cancelled' | 'failed' = 'completed',
    content = '已完成',
  ) => {
    const message = database.store.getMessage(run.outputMessageId)!;
    return database.store.finishRun({
      runId: run.runId,
      revision: message.revision + 1,
      ...(message.parts.length
        ? {
            parts: message.parts.map((p) =>
              p.state === 'streaming'
                ? {
                    ...p,
                    state: status === 'completed' ? ('complete' as const) : ('cancelled' as const),
                    endedAt: Date.now(),
                  }
                : p,
            ),
          }
        : { content }),
      status,
    });
  };
  const freeze = (run: RunRecord, throughSequence = 2, expectedThroughSequence = 0) => {
    let job = database.store.prepareContextArchive({
      runId: run.runId,
      throughSequence,
      expectedThroughSequence,
      ruleVersion: 'test-v1',
    });
    while (job.status === 'freezing')
      job = database.store.freezeContextArchive({
        runId: run.runId,
        jobId: job.jobId,
        generation: job.generation,
      });
    return job;
  };
  const chunks = (run: RunRecord, job: ContextArchiveJob) => {
    const items: ContextArchiveChunk[] = [];
    let afterOrdinal: number | undefined;
    for (;;) {
      const page = database.store.listContextArchiveChunks({
        runId: run.runId,
        jobId: job.jobId,
        generation: job.generation,
        ...(afterOrdinal === undefined ? {} : { afterOrdinal }),
        limit: 32,
      });
      items.push(...page.items);
      afterOrdinal = page.nextOrdinal ?? undefined;
      if (page.nextOrdinal === null) break;
    }
    return items;
  };
  const save = (
    run: RunRecord,
    job: ContextArchiveJob,
    pageId: string,
    inputs: ContextArchiveInput[],
    level = 0,
    content = '保存的材料结论',
  ) => {
    const lease = { runId: run.runId, jobId: job.jobId, generation: job.generation };
    const attemptId = `attempt_${pageId}`;
    const previous = database.store.beginContextArchiveAttempt({
      ...lease,
      attemptId,
      modelId: 'local-fixture',
      pageId,
      title: pageId,
      level,
      inputs,
    });
    return (
      previous ??
      database.store.saveContextArchivePage({
        ...lease,
        attemptId,
        content,
        usage: { inputTokens: 30, outputTokens: 10, totalTokens: 40 },
      })
    );
  };
  const publish = (run: RunRecord, job: ContextArchiveJob, marker: string) => {
    const refs = chunks(run, job).map((c): ContextArchiveInput => ({
      kind: 'chunk',
      id: c.chunkId,
      hash: c.hash,
      start: 0,
      end: c.text.length,
    }));
    const leaf = save(run, job, `${job.jobId}_leaf`, refs, 0, marker);
    const inputs: ContextArchiveInput[] = [refPage(leaf)];
    if (job.previousRootPageId)
      inputs.push(
        refPage(
          database.store.getContextArchivePage({
            runId: run.runId,
            jobId: job.jobId,
            generation: job.generation,
            pageId: job.previousRootPageId,
          })!,
        ),
      );
    const root = save(
      run,
      job,
      `${job.jobId}_root`,
      inputs,
      1 +
        Math.max(
          ...inputs.map(
            (i) =>
              database.store.getContextArchivePage({
                runId: run.runId,
                jobId: job.jobId,
                generation: job.generation,
                pageId: i.id,
              })!.level,
          ),
        ),
      marker,
    );
    return database.store.publishContextArchive({
      runId: run.runId,
      jobId: job.jobId,
      generation: job.generation,
      rootPageId: root.pageId,
    });
  };
  return {
    directory,
    databasePath,
    get store() {
      return database.store;
    },
    begin,
    finish,
    freeze,
    chunks,
    save,
    publish,
    async reopen() {
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory });
    },
    async close() {
      database.close();
      assert.ok(
        resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-context-archive-db-'))),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
const refPage = (p: ContextArchivePage): ContextArchiveInput => ({
  kind: 'page',
  id: p.pageId,
  hash: p.hash,
  start: 0,
  end: p.content.length,
});

test('私有归档发布、回查、游标与普通库入口严格隔离', async () => {
  const f = await fixture();
  try {
    f.finish(f.begin('A', 'A独有原文'), 'cancelled');
    f.finish(f.begin('B', 'B独有原文'), 'failed');
    const a = f.begin('A');
    const b = f.begin('B');
    const aj = f.freeze(a);
    const bj = f.freeze(b);
    const first = f.chunks(a, aj)[0]!;
    assert.throws(
      () =>
        f.store.queryContextArchive({
          runId: a.runId,
          action: 'read',
          target: 'source',
          id: first.chunkId,
        }),
      code('context-archive-scope'),
    );
    const ah = f.publish(a, aj, 'A独有知识');
    const bh = f.publish(b, bj, 'B独有知识');
    assert.equal(f.store.getContextArchiveHead({ runId: a.runId })!.summary, 'A独有知识');
    assert.equal(f.store.getContextArchiveHead({ runId: b.runId })!.summary, 'B独有知识');
    assert.throws(
      () =>
        f.store.queryContextArchive({
          runId: b.runId,
          action: 'read',
          target: 'page',
          id: ah.rootPageId,
        }),
      code('context-archive-scope'),
    );
    assert.throws(
      () =>
        f.store.queryContextArchive({
          runId: a.runId,
          action: 'read',
          target: 'page',
          id: bh.rootPageId,
        }),
      code('context-archive-scope'),
    );
    const page = f.store.queryContextArchive({ runId: a.runId, action: 'list', limit: 1 });
    assert.ok(page.nextCursor);
    assert.throws(
      () =>
        f.store.queryContextArchive({ runId: b.runId, action: 'list', cursor: page.nextCursor! }),
      code('context-archive-cursor'),
    );
    assert.throws(
      () =>
        f.store.queryContextArchive({
          runId: a.runId,
          action: 'search',
          query: '知识',
          cursor: page.nextCursor!,
        }),
      code('context-archive-cursor'),
    );
    assert.equal(
      f.store.queryContextArchive({ runId: b.runId, action: 'search', query: 'A独有' }).items!
        .length,
      0,
    );
    assert.deepEqual(f.store.listKnowledgeBases({ includeDisabled: true }).items, []);
    assert.equal(f.store.getKnowledgePage({ pageId: ah.rootPageId }), null);
    assert.equal(f.store.getKnowledgeTextBlock(first.chunkId), null);
    assert.equal(f.store.resolveKnowledgeCitation(first.chunkId), null);
  } finally {
    await f.close();
  }
});

test('大工具结果按完整UTF8字符冻结并保留终态，不读取隐藏推理正文', async () => {
  const f = await fixture();
  try {
    const prior = f.begin('A', '有工具结果的请求');
    const input = { file_path: 'notes.txt' };
    const body = '中文🙂来源\n'.repeat(1800);
    const parts: ChatMessagePart[] = [
      {
        partId: 'thinking',
        kind: 'reasoning',
        ordinal: 0,
        text: '不能进入归档模型的隐藏推理',
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
      },
      {
        partId: 'tool-part',
        kind: 'tool',
        ordinal: 1,
        text: JSON.stringify(input),
        state: 'complete',
        startedAt: 3,
        endedAt: 4,
        tool: {
          executionId: 'read-exec',
          stepId: 'step',
          callId: 'call',
          name: 'Read',
          status: 'input-streaming',
          inputText: JSON.stringify(input),
          startedAt: null,
          finishedAt: null,
        },
      },
    ];
    f.store.beginModelStep({ runId: prior.runId, stepId: 'step', ordinal: 0 });
    f.store.beginTool({
      name: 'Read',
      executionId: 'read-exec',
      runId: prior.runId,
      stepId: 'step',
      callId: 'call',
      messageId: prior.outputMessageId,
      partId: 'tool-part',
      ordinal: 1,
      revision: 1,
      parts,
    });
    f.store.finishModelStep('step');
    f.store.queueTool({ executionId: 'read-exec', input });
    f.store.claimTool('read-exec');
    f.store.finishTool({
      executionId: 'read-exec',
      status: 'succeeded',
      result: {
        type: 'text',
        filePath: 'notes.txt',
        content: body,
        startLine: 1,
        endLine: 1800,
        nextOffset: null,
        truncated: false,
        truncationReason: null,
        isPartialView: false,
        sizeBytes: Buffer.byteLength(body),
        mtimeMs: 1,
      },
    });
    f.finish(prior, 'cancelled');
    const current = f.begin('A');
    const measured = f.store.measureContextArchiveHistory({
      runId: current.runId,
      afterSequence: 0,
    });
    assert.ok(measured.bytes > Buffer.byteLength(body));
    assert.equal(measured.messageCount, 2);
    const j = f.freeze(current);
    const saved = f.chunks(current, j);
    assert.ok(saved.length > 3);
    assert.ok(saved.every((c) => Buffer.byteLength(c.text) <= 8192));
    assert.ok(saved.every((c) => !c.text.includes('不能进入归档模型的隐藏推理')));
    const tool = JSON.parse(
      saved
        .filter((c) => c.origin.kind === 'tool')
        .map((c) => c.text)
        .join(''),
    );
    assert.equal(tool.result.content, body);
    assert.equal(tool.status, 'succeeded');
    assert.ok(saved.some((c) => c.origin.messageStatus === 'interrupted'));
    const reconstructed = new Map<string, number>();
    for (const c of saved) {
      assert.equal(c.origin.offset, reconstructed.get(c.origin.recordId) ?? 0);
      reconstructed.set(c.origin.recordId, c.origin.offset + Buffer.byteLength(c.text));
    }
    for (const c of saved) assert.equal(reconstructed.get(c.origin.recordId), c.origin.totalLength);
  } finally {
    await f.close();
  }
});

test('新运行恢复固定来源并复用成功页，旧领取不能写入或发布', async () => {
  const f = await fixture();
  try {
    f.finish(f.begin('A', '恢复来源'));
    const first = f.begin('A');
    const job = f.freeze(first);
    const chunks = f.chunks(first, job);
    const leaf = f.save(
      first,
      job,
      'resume_leaf',
      chunks.map((c) => ({
        kind: 'chunk',
        id: c.chunkId,
        hash: c.hash,
        start: 0,
        end: c.text.length,
      })),
    );
    f.finish(first, 'cancelled');
    await f.reopen();
    const second = f.begin('A');
    const resumed = f.store.prepareContextArchive({
      runId: second.runId,
      throughSequence: 4,
      expectedThroughSequence: 0,
      ruleVersion: 'test-v1',
    });
    assert.equal(resumed.jobId, job.jobId);
    assert.equal(resumed.throughSequence, 2);
    assert.equal(resumed.generation, 2);
    assert.equal(
      f.store.listContextArchivePages({ runId: second.runId, jobId: job.jobId, generation: 2 })
        .items[0]!.pageId,
      leaf.pageId,
    );
    assert.throws(
      () =>
        f.store.beginContextArchiveAttempt({
          runId: first.runId,
          jobId: job.jobId,
          generation: 1,
          pageId: 'late',
          attemptId: 'late',
          modelId: 'fixture',
          title: 'late',
          level: 1,
          inputs: [refPage(leaf)],
        }),
      code('context-archive-run'),
    );
    const root = f.save(second, resumed, 'resume_root', [refPage(leaf)], 1);
    f.store.publishContextArchive({
      runId: second.runId,
      jobId: job.jobId,
      generation: 2,
      rootPageId: root.pageId,
    });
    assert.equal(f.store.getContextCompaction('A')!.throughSequence, 2);
  } finally {
    await f.close();
  }
});

test('发布验证材料和子页完整范围，失败及并发发布不覆盖旧入口', async () => {
  const f = await fixture();
  try {
    f.finish(f.begin('A', '完整范围'));
    const current = f.begin('A');
    const job = f.freeze(current);
    const refs = f.chunks(current, job).map((c): ContextArchiveInput => ({
      kind: 'chunk',
      id: c.chunkId,
      hash: c.hash,
      start: 0,
      end: c.text.length,
    }));
    const leaf = f.save(current, job, 'coverage_leaf', refs, 0, '页面内容必须完整覆盖');
    const incomplete = f.save(current, job, 'coverage_bad', [{ ...refPage(leaf), end: 2 }], 1);
    assert.throws(
      () =>
        f.store.publishContextArchive({
          runId: current.runId,
          jobId: job.jobId,
          generation: job.generation,
          rootPageId: incomplete.pageId,
        }),
      code('context-archive-coverage'),
    );
    assert.equal(f.store.getContextCompaction('A'), null);
    const root = f.save(current, job, 'coverage_good', [refPage(leaf)], 1);
    const published = f.store.publishContextArchive({
      runId: current.runId,
      jobId: job.jobId,
      generation: job.generation,
      rootPageId: root.pageId,
    });
    assert.equal(published.rootPageId, root.pageId);
    assert.deepEqual(
      f.store.publishContextArchive({
        runId: current.runId,
        jobId: job.jobId,
        generation: job.generation,
        rootPageId: root.pageId,
      }),
      published,
    );
    assert.throws(
      () =>
        f.store.prepareContextArchive({
          runId: current.runId,
          throughSequence: 2,
          expectedThroughSequence: 0,
          ruleVersion: 'other',
        }),
      code('context-archive-conflict'),
    );
  } finally {
    await f.close();
  }
});

test('真实数据库线程可创建、冻结、读取归档且重启不自动发请求', async () => {
  const f = await fixture();
  try {
    f.finish(f.begin('A', '工作线程来源'));
    await f.reopen();
    const worker = createDatabaseClient({
      workerPath: resolve('src/infrastructure/database/worker.ts'),
      databasePath: f.databasePath,
      migrationsDirectory,
    });
    try {
      await worker.ready;
      const run = await worker.store.beginRun({
        sessionId: 'A',
        runId: 'worker_run',
        requestKey: 'worker_request',
        inputMessageId: 'worker_user',
        outputMessageId: 'worker_assistant',
        content: '继续',
      });
      let job = await worker.store.prepareContextArchive({
        runId: run.runId,
        throughSequence: 2,
        expectedThroughSequence: 0,
        ruleVersion: 'worker-v1',
      });
      while (job.status === 'freezing')
        job = await worker.store.freezeContextArchive({
          runId: run.runId,
          jobId: job.jobId,
          generation: job.generation,
        });
      const chunks = await worker.store.listContextArchiveChunks({
        runId: run.runId,
        jobId: job.jobId,
        generation: job.generation,
      });
      assert.ok(chunks.items.some((c) => c.text.includes('工作线程来源')));
      assert.equal(
        (await worker.store.queryContextArchive({ runId: run.runId, action: 'list' })).items!
          .length,
        0,
      );
    } finally {
      await worker.close();
    }
  } finally {
    await f.close();
  }
});

test('只冻结实际投递观察，并保留未成功工具之外已确认的用户回答', async () => {
  const f = await fixture();
  try {
    const prior = f.begin('A', '确认问题');
    const input = {
      questions: [{ id: 'q', question: '整理范围？', type: 'text' as const, options: [] }],
    };
    const parts: ChatMessagePart[] = [
      {
        partId: 'ask-part',
        kind: 'tool',
        ordinal: 0,
        text: JSON.stringify(input),
        state: 'complete',
        startedAt: 1,
        endedAt: 2,
        tool: {
          executionId: 'ask-exec',
          stepId: 'ask-step',
          callId: 'ask-call',
          name: 'Ask',
          status: 'input-streaming',
          inputText: JSON.stringify(input),
          startedAt: null,
          finishedAt: null,
        },
      },
    ];
    f.store.beginModelStep({ runId: prior.runId, stepId: 'ask-step', ordinal: 0 });
    f.store.beginTool({
      name: 'Ask',
      executionId: 'ask-exec',
      runId: prior.runId,
      stepId: 'ask-step',
      callId: 'ask-call',
      messageId: prior.outputMessageId,
      partId: 'ask-part',
      ordinal: 0,
      revision: 1,
      parts,
    });
    f.store.finishModelStep('ask-step');
    f.store.queueTool({ executionId: 'ask-exec', input });
    f.store.claimTool('ask-exec');
    f.store.createQuestion({
      questionId: 'question',
      executionId: 'ask-exec',
      questions: input,
      timeoutMs: null,
    });
    f.store.answerQuestion({
      questionId: 'question',
      answers: [{ id: 'q', selected: [], custom: '已经确认的用户范围' }],
    });
    f.store.finishTool({
      executionId: 'ask-exec',
      status: 'unknown',
      errorCode: 'tool-result-unknown',
    });
    const delivered = f.store.addAgentEvent({
      runId: prior.runId,
      kind: 'steer',
      text: '实际已投递观察',
      requestKey: 'delivered',
    });
    const staged = f.store.addAgentEvent({
      runId: prior.runId,
      kind: 'steer',
      text: '未确认投递的观察',
      requestKey: 'staged',
    });
    f.store.stageAgentEvents({
      runId: prior.runId,
      stepId: 'delivered-step',
      eventIds: [delivered.eventId],
      beforePartOrdinal: 0,
    });
    f.store.acknowledgeAgentEvents('delivered-step');
    f.store.stageAgentEvents({
      runId: prior.runId,
      stepId: 'unconfirmed-step',
      eventIds: [staged.eventId],
      beforePartOrdinal: 0,
    });
    f.finish(prior, 'cancelled');
    const current = f.begin('A');
    const job = f.freeze(current);
    const chunks = f.chunks(current, job);
    assert.ok(
      chunks.some((c) => c.origin.kind === 'interaction' && c.text.includes('已经确认的用户范围')),
    );
    assert.ok(chunks.some((c) => c.origin.kind === 'tool' && c.origin.state === 'unknown'));
    assert.ok(
      chunks.some((c) => c.origin.kind === 'subagent-observation' && c.text === '实际已投递观察'),
    );
    assert.ok(chunks.every((c) => !c.text.includes('未确认投递的观察')));
  } finally {
    await f.close();
  }
});

test('运行中引导按投递位置归档为用户输入，未请求的引导不进入原文', async () => {
  const f = await fixture();
  try {
    const prior = f.begin('A', '整理目录');
    const steer = (requestKey: string, content: string) =>
      f.store.sessionInputAction({
        action: 'enqueue',
        sessionId: 'A',
        requestKey,
        content,
        steerRunId: prior.runId,
      });
    assert.equal(steer('sent', '顺便检查测试').outcome, 'ok');
    f.store.freezeSessionSteers({ runId: prior.runId, stepId: 'step-1', beforePartOrdinal: 0 });
    f.store.markSessionSteers({ runId: prior.runId, stepId: 'step-1', state: 'requested' });
    f.store.markSessionSteers({ runId: prior.runId, stepId: 'step-1', state: 'delivered' });
    assert.equal(steer('late', '尚未请求的调整').outcome, 'ok');
    f.finish(prior);
    const current = f.begin('A');
    const job = f.freeze(current);
    const chunks = f.chunks(current, job);
    const steered = chunks.filter((c) => c.origin.kind === 'user-steer');
    assert.deepEqual(
      steered.map((c) => [c.text, c.origin.runId, c.origin.ordinal]),
      [['顺便检查测试', prior.runId, 0]],
    );
    assert.ok(chunks.every((c) => !c.text.includes('尚未请求的调整')));
  } finally {
    await f.close();
  }
});

test('跨会话页面来源及未完整的原文覆盖被事务拒绝', async () => {
  const f = await fixture();
  try {
    f.finish(f.begin('A', 'A的完整资料'));
    f.finish(f.begin('B', 'B的完整资料'));
    const ar = f.begin('A');
    const br = f.begin('B');
    const aj = f.freeze(ar);
    const bj = f.freeze(br);
    const ac = f.chunks(ar, aj);
    const bc = f.chunks(br, bj)[0]!;
    assert.throws(
      () =>
        f.save(ar, aj, 'cross_leaf', [
          { kind: 'chunk', id: bc.chunkId, hash: bc.hash, start: 0, end: bc.text.length },
        ]),
      code('context-archive-input-scope'),
    );
    assert.equal(
      f.store.listContextArchivePages({
        runId: ar.runId,
        jobId: aj.jobId,
        generation: aj.generation,
      }).items.length,
      0,
    );
    const partial = f.save(ar, aj, 'partial_leaf', [
      { kind: 'chunk', id: ac[0]!.chunkId, hash: ac[0]!.hash, start: 0, end: ac[0]!.text.length },
    ]);
    const root = f.save(ar, aj, 'partial_root', [refPage(partial)], 1);
    assert.throws(
      () =>
        f.store.publishContextArchive({
          runId: ar.runId,
          jobId: aj.jobId,
          generation: aj.generation,
          rootPageId: root.pageId,
        }),
      code('context-archive-coverage'),
    );
    assert.equal(f.store.getContextCompaction('A'), null);
  } finally {
    await f.close();
  }
});
