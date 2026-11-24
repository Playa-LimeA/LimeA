import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openDatabase } from './open-database.ts';
import { createDatabaseClient } from './client.ts';
import type { KnowledgeStore } from '../../application/ports/knowledge-store.ts';
import type {
  KnowledgeSourceVersion,
  KnowledgeTask,
  KnowledgeCitation,
  KnowledgeCheckpoint,
  KnowledgeChangeSet,
  KnowledgeManifest,
} from '../../shared/contracts/knowledge.ts';
import { emptyModelResponse } from '../../shared/contracts/model-attempts.ts';

type SyncStore = {
  [K in keyof KnowledgeStore]: (
    ...args: Parameters<KnowledgeStore[K]>
  ) => Awaited<ReturnType<KnowledgeStore[K]>>;
};
const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
async function temporary(
  action: (d: Awaited<ReturnType<typeof openDatabase>>, path: string) => Promise<void> | void,
) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-knowledge-'));
  const path = join(dir, 'db.sqlite');
  const d = await openDatabase({ databasePath: path, migrationsDirectory });
  try {
    await action(d, path);
  } finally {
    d.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
function seed(d: Awaited<ReturnType<typeof openDatabase>>) {
  d.store.createSession({ sessionId: 'session', title: 'test' });
  d.store.beginRun({
    sessionId: 'session',
    runId: 'run',
    requestKey: 'request',
    inputMessageId: 'user',
    outputMessageId: 'assistant',
    content: '整理知识',
  });
  const s = d.store as unknown as SyncStore;
  s.saveKnowledgeBase({
    base: {
      baseId: 'base',
      name: '知识库',
      purpose: '测试',
      language: 'zh',
      status: 'active',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    expectedRevision: null,
  });
  return s;
}
function source(s: SyncStore, text = '中文短词和混排😀内容', suffix = '') {
  const bytes = Buffer.from(text);
  const version: KnowledgeSourceVersion = {
    versionId: 'version' + suffix,
    sourceId: 'source' + suffix,
    baseId: 'base',
    format: 'text',
    byteLength: bytes.length,
    hash: '',
    status: 'staging',
    operationKey: 'import' + suffix,
    fingerprint: digest(bytes),
    originalPath: 'E:\\input.txt',
    createdAt: 2,
    sealedAt: null,
    error: null,
  };
  s.beginKnowledgeSource({
    source: {
      sourceId: version.sourceId,
      baseId: 'base',
      name: '资料' + suffix,
      currentVersionId: null,
      status: 'active',
      createdAt: 2,
      updatedAt: 2,
    },
    version,
  });
  return { version, bytes };
}
function extract(s: SyncStore, text = '中文短词和混排😀内容', suffix = '') {
  const { version, bytes } = source(s, text, suffix);
  s.writeKnowledgeSourceBytes({ versionId: version.versionId, ordinal: 0, bytes });
  s.sealKnowledgeSource({ versionId: version.versionId, hash: digest(bytes), now: 3 });
  s.saveKnowledgeExtraction({
    extraction: {
      extractionId: 'extract' + suffix,
      versionId: version.versionId,
      baseId: 'base',
      extractor: 'test-v1',
      encoding: 'utf8',
      status: 'complete',
      current: true,
      pageCount: null,
      limitations: [],
      createdAt: 3,
      finishedAt: 4,
    },
    blocks: [
      {
        blockId: 'block' + suffix,
        extractionId: 'extract' + suffix,
        versionId: version.versionId,
        baseId: 'base',
        ordinal: 0,
        text,
        status: 'text',
        startLine: 1,
      },
    ],
  });
  const range = {
    versionId: version.versionId,
    extractionId: 'extract' + suffix,
    blockId: 'block' + suffix,
    start: 0,
    end: text.length,
  };
  const citation: KnowledgeCitation = {
    ...range,
    citationId: 'citation' + suffix,
    baseId: 'base',
    sourceId: version.sourceId,
    quote: text,
    quoteHash: digest(text),
  };
  return { range, citation, text };
}
function task(s: SyncStore, ranges: KnowledgeTask['ranges']) {
  const t: KnowledgeTask = {
    taskId: 'task',
    baseId: 'base',
    sessionId: 'session',
    goal: '整理资料',
    status: 'active',
    generation: 1,
    inputRevision: 1,
    ruleVersion: 'v1',
    manifestIds: [],
    versionIds: ranges.map((r) => r.versionId),
    ranges,
    exclusions: [],
    runIds: ['run'],
    issues: [],
    createdAt: 4,
    updatedAt: 4,
  };
  return s.createKnowledgeTask(t);
}
function attempt(
  d: Awaited<ReturnType<typeof openDatabase>>,
  id: string,
  status: 'requesting' | 'succeeded' | 'failed' = 'succeeded',
  index = 1,
) {
  const input = {
    attemptId: id,
    runId: 'run',
    sessionId: 'session',
    stepId: 'step',
    stepOrdinal: 0,
    attempt: index,
    providerId: 'test',
    providerName: 'test',
    modelId: 'test',
    modelName: 'test',
    protocol: 'test',
    status: 'requesting' as const,
    startedAt: 5,
    finishedAt: null,
    outputCommitted: false,
    failure: null,
    response: emptyModelResponse(),
    usage: null,
  };
  d.store.saveModelAttempt(input);
  if (status !== 'requesting') d.store.saveModelAttempt({ ...input, status, finishedAt: 6 });
}
function receipt(s: SyncStore, c: KnowledgeCitation) {
  s.saveKnowledgeReceipt({
    receiptId: 'receipt',
    baseId: 'base',
    taskId: 'task',
    sessionId: 'session',
    runId: 'run',
    kind: 'source',
    ranges: [c],
    pageId: null,
    revisionId: null,
    checkpointId: null,
    content: c.quote,
    citations: [c],
    createdAt: 5,
  });
}
function checkpoint(c: KnowledgeCitation): KnowledgeCheckpoint {
  return {
    checkpointId: 'checkpoint',
    taskId: 'task',
    baseId: 'base',
    generation: 1,
    inputRevision: 1,
    operationKey: 'checkpoint-op',
    fingerprint: 'note-fingerprint',
    note: '没有新增内容',
    ranges: [c],
    receiptIds: ['receipt'],
    parentCheckpointIds: [],
    citations: [c],
    pageIds: [],
    noNewContentReason: '重复材料，没有新增结论',
    createdAt: 7,
  };
}
function changes(c: KnowledgeCitation, id = 'change'): KnowledgeChangeSet {
  return {
    changeSetId: id,
    baseId: 'base',
    taskId: 'task',
    generation: 1,
    inputRevision: 1,
    operationKey: id,
    fingerprint: id,
    status: 'draft',
    candidates: [
      {
        pageId: 'page',
        expectedRevision: null,
        title: '中文主题',
        content: '有来源的知识页',
        citations: [c],
        links: [],
      },
    ],
    revisionIds: [],
    error: null,
    createdAt: 7,
    updatedAt: 7,
  };
}

test('知识库：原文分片封存、不可变提取、中文短词游标和停用', async () =>
  temporary((d) => {
    const s = seed(d);
    const { version, bytes } = source(s);
    s.writeKnowledgeSourceBytes({ versionId: version.versionId, ordinal: 1, bytes });
    assert.throws(
      () => s.sealKnowledgeSource({ versionId: version.versionId, hash: digest(bytes), now: 3 }),
      /缺失/,
    );
    assert.throws(
      () => s.readKnowledgeSourceBytes({ versionId: version.versionId, offset: 0, length: 10 }),
      /封存/,
    );
    s.failKnowledgeSource({ versionId: version.versionId, error: '中断', now: 4 });
    const clean = source(s, '中文短词和混排😀内容', '2');
    s.writeKnowledgeSourceBytes({
      versionId: clean.version.versionId,
      ordinal: 0,
      bytes: clean.bytes,
    });
    s.writeKnowledgeSourceBytes({
      versionId: clean.version.versionId,
      ordinal: 0,
      bytes: clean.bytes,
    });
    assert.throws(
      () =>
        s.writeKnowledgeSourceBytes({
          versionId: clean.version.versionId,
          ordinal: 0,
          bytes: Buffer.from('不同'),
        }),
      /不可改写/,
    );
    s.sealKnowledgeSource({
      versionId: clean.version.versionId,
      hash: digest(clean.bytes),
      now: 5,
    });
    assert.deepEqual(
      Buffer.from(
        s.readKnowledgeSourceBytes({ versionId: clean.version.versionId, offset: 3, length: 9 }),
      ),
      clean.bytes.subarray(3, 12),
    );
    extract(s, '中文短词和混排😀内容', '3');
    extract(s, '别的素材也有中文短词', '4');
    const first = s.searchKnowledge({ baseIds: ['base'], query: '中文', scanLimit: 1 });
    assert.equal(first.complete, false);
    assert.equal(first.items.length, 1);
    const second = s.searchKnowledge({
      baseIds: ['base'],
      query: '中文',
      scanLimit: 1,
      cursor: first.nextCursor!,
    });
    assert.equal(second.items.length, 1);
    assert.equal(s.searchKnowledge({ baseIds: ['base'], query: '中文短' }).items.length, 2);
    const text = s.readKnowledgeTextRange({ extractionId: 'extract3', offset: 0, maxBytes: 9 });
    assert.equal(text.text, '中文短');
    assert.equal(text.nextOffset, 3);
    s.updateKnowledgeSourceStatus({ sourceId: 'source3', status: 'disabled', now: 8 });
    assert.throws(
      () => s.searchKnowledge({ baseIds: ['base'], query: '中文', cursor: first.nextCursor! }),
      /变化/,
    );
    assert.equal(s.searchKnowledge({ baseIds: ['base'], query: '中文短' }).items.length, 1);
  }));

test('知识库：读取不等于覆盖，失败请求和归档投影不推进检查点', async () =>
  temporary((d) => {
    const s = seed(d);
    const { citation, range } = extract(s);
    task(s, [range]);
    receipt(s, citation);
    assert.throws(() => s.saveKnowledgeCheckpoint(checkpoint(citation)), /未进入/);
    attempt(d, 'failed', 'failed');
    s.recordKnowledgeDelivery({
      deliveryId: 'failed-delivery',
      receiptId: 'receipt',
      attemptId: 'failed',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 5,
    });
    assert.throws(() => s.saveKnowledgeCheckpoint(checkpoint(citation)), /未进入/);
    attempt(d, 'success', 'succeeded', 2);
    s.recordKnowledgeDelivery({
      deliveryId: 'delivery',
      receiptId: 'receipt',
      attemptId: 'success',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 5,
    });
    assert.equal(s.saveKnowledgeCheckpoint(checkpoint(citation)).checkpointId, 'checkpoint');
    assert.equal(
      s.finishKnowledgeTask({ taskId: 'task', generation: 1, now: 9 }).task.status,
      'completed',
    );
  }));

test('知识库：幂等发布、版本冲突、人工维护保护与旧引用', async () =>
  temporary((d) => {
    const s = seed(d);
    const { citation, range } = extract(s);
    task(s, [range]);
    receipt(s, citation);
    attempt(d, 'publish-attempt');
    s.recordKnowledgeDelivery({
      deliveryId: 'publish-delivery',
      receiptId: 'receipt',
      attemptId: 'publish-attempt',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 6,
    });
    const c = changes(citation);
    s.stageKnowledgeChangeSet(c);
    const published = s.publishKnowledgeChangeSet({ changeSetId: c.changeSetId, now: 8 });
    assert.equal(published.status, 'published');
    assert.deepEqual(
      s.publishKnowledgeChangeSet({ changeSetId: c.changeSetId, now: 9 }),
      published,
    );
    assert.equal(s.listKnowledgePageVersions({ pageId: 'page' }).items.length, 1);
    const r = s.getKnowledgePage({ pageId: 'page' })!;
    s.saveKnowledgeHumanPage({
      pageId: 'page',
      baseId: 'base',
      expectedRevision: r.revisionId,
      title: '人工标题',
      content: '人工内容',
      citations: [citation],
      now: 10,
    });
    const next = changes(citation, 'next');
    next.candidates[0]!.expectedRevision = s.getKnowledgePage({ pageId: 'page' })!.revisionId;
    s.stageKnowledgeChangeSet(next);
    assert.equal(s.publishKnowledgeChangeSet({ changeSetId: 'next', now: 11 }).status, 'review');
    assert.equal(
      s.publishKnowledgeChangeSet({ changeSetId: 'next', approveReview: true, now: 12 }).status,
      'published',
    );
    assert.equal(
      s.getKnowledgePage({ pageId: 'page', revisionId: r.revisionId })?.content,
      '有来源的知识页',
    );
    assert.equal(s.resolveKnowledgeCitation(citation.citationId)?.quote, citation.quote);
    assert.throws(() => s.stageKnowledgeChangeSet({ ...c, fingerprint: 'changed' }), /冲突/);
    const stale = changes(citation, 'stale');
    stale.candidates[0]!.expectedRevision = r.revisionId;
    s.stageKnowledgeChangeSet(stale);
    assert.equal(s.publishKnowledgeChangeSet({ changeSetId: 'stale', now: 13 }).status, 'conflict');
    const group = changes(citation, 'multi-page');
    group.candidates.unshift({ ...group.candidates[0]!, pageId: 'new-page' });
    const before = s.listKnowledgePageVersions({ pageId: 'page' });
    s.stageKnowledgeChangeSet(group);
    const conflict = s.publishKnowledgeChangeSet({ changeSetId: 'multi-page', now: 14 });
    assert.equal(conflict.status, 'conflict');
    assert.deepEqual(conflict.revisionIds, []);
    assert.equal(s.getKnowledgePage({ pageId: 'new-page' }), null);
    assert.deepEqual(s.listKnowledgePageVersions({ pageId: 'page' }), before);
  }));

test('知识库：第二页写入失败后整组回滚并可原样重试', async () =>
  temporary((d, path) => {
    const s = seed(d);
    const { citation, range } = extract(s);
    task(s, [range]);
    receipt(s, citation);
    const attemptId = 'rollback-attempt';
    attempt(d, attemptId);
    s.recordKnowledgeDelivery({
      deliveryId: 'rollback-delivery',
      receiptId: 'receipt',
      attemptId,
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 6,
    });
    const draft = changes(citation, 'rollback');
    const first = { ...draft.candidates[0]!, content: '发布回滚校验' };
    const second = { ...first, pageId: 'second-page' };
    const staged = s.stageKnowledgeChangeSet({ ...draft, candidates: [first, second] });
    const input = { changeSetId: draft.changeSetId, now: 8 };
    const search = () =>
      s.searchKnowledge({ baseIds: ['base'], query: first.content, kinds: ['page'] });
    const before = search();

    const raw = new DatabaseSync(path);
    try {
      raw.exec(
        "CREATE TRIGGER reject_second_revision BEFORE INSERT ON knowledge_page_revisions WHEN new.page_id='second-page' BEGIN SELECT raise(ABORT,'injected-publish-failure'); END",
      );
      assert.throws(() => s.publishKnowledgeChangeSet(input), /injected-publish-failure/);
      for (const { pageId } of [first, second]) {
        assert.equal(s.getKnowledgePage({ pageId }), null);
        assert.deepEqual(s.listKnowledgePageVersions({ pageId }).items, []);
      }
      assert.deepEqual(search(), before);
      assert.deepEqual(s.getKnowledgeChangeSet(draft.changeSetId), staged);

      raw.exec('DROP TRIGGER reject_second_revision');
      const published = s.publishKnowledgeChangeSet(input);
      assert.equal(published.status, 'published');
      assert.equal(published.revisionIds.length, 2);
      assert.equal(search().items.length, 2);
    } finally {
      raw.close();
    }
  }));

test('重开后显式恢复暂停活动任务，旧代次仅可查回同指纹检查点', async () =>
  temporary(async (d, path) => {
    const s = seed(d);
    const { range, citation } = extract(s);
    const started = task(s, [range]);
    receipt(s, citation);
    attempt(d, 'accepted');
    s.recordKnowledgeDelivery({
      deliveryId: 'accepted-delivery',
      receiptId: 'receipt',
      attemptId: 'accepted',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 6,
    });
    const saved = s.saveKnowledgeCheckpoint(checkpoint(citation));
    s.stageKnowledgeChangeSet(changes(citation));
    const published = s.publishKnowledgeChangeSet({ changeSetId: 'change', now: 8 });
    assert.equal(published.status, 'published');
    const attemptsBefore = d.store.listModelAttempts({ sessionId: 'session', runId: 'run' });
    const revisionsBefore = s.listKnowledgePageVersions({ pageId: 'page' });
    d.close();
    const reopened = await openDatabase({ databasePath: path, migrationsDirectory });
    try {
      const { store } = reopened;
      assert.equal(store.getKnowledgeTask('task')?.status, 'active');
      store.recoverKnowledge({ now: 9 });
      const restored = store.getKnowledgeTask('task')!;
      assert.equal(restored.status, 'paused');
      assert.equal(restored.generation, started.generation + 1);
      assert.deepEqual(store.saveKnowledgeCheckpoint(saved), saved);
      assert.throws(
        () => store.saveKnowledgeCheckpoint({ ...saved, fingerprint: 'different' }),
        /幂等键内容冲突/,
      );
      assert.throws(
        () =>
          store.saveKnowledgeCheckpoint({ ...saved, checkpointId: 'late', operationKey: 'new' }),
        /代次/,
      );
      assert.equal(store.listKnowledgeCheckpoints({ taskId: 'task' }).items.length, 1);
      assert.deepEqual(
        store.listModelAttempts({ sessionId: 'session', runId: 'run' }),
        attemptsBefore,
      );
      assert.deepEqual(store.listKnowledgePageVersions({ pageId: 'page' }), revisionsBefore);
    } finally {
      reopened.close();
    }
  }));

test('知识库：完整清单超过100条、重启核对、删除与一致性备份', async () =>
  temporary(async (d, path) => {
    const s = seed(d);
    const { range, citation } = extract(s);
    task(s, [range]);
    const manifest: KnowledgeManifest = {
      manifestId: 'manifest',
      baseId: 'base',
      rootPath: 'E:\\input',
      rootIdentity: 'identity',
      recursive: true,
      directoryCursors: {},
      pendingDirectories: ['E:\\input'],
      status: 'scanning',
      revision: 1,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    };
    s.saveKnowledgeManifest({ manifest, entries: [], expectedRevision: null });
    for (let batch = 0; batch < 3; batch++)
      for (let i = 0; i < 50; i++) {
        const n = batch * 50 + i;
        s.saveKnowledgeManifestEntry({
          entryId: String(n).padStart(4, '0'),
          manifestId: 'manifest',
          baseId: 'base',
          path: 'E:\\input\\' + n + '.txt',
          relativePath: n + '.txt',
          identity: String(n),
          byteLength: 1,
          format: 'text',
          status: 'pending',
          reason: null,
          versionId: null,
          updatedAt: 1,
        });
      }
    let count = 0,
      cursor: string | undefined;
    do {
      const page = s.listKnowledgeManifestEntries({
        manifestId: 'manifest',
        ...(cursor ? { cursor } : {}),
        limit: 40,
      });
      count += page.items.length;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(count, 150);
    receipt(s, citation);
    attempt(d, 'backup-attempt');
    s.recordKnowledgeDelivery({
      deliveryId: 'backup-delivery',
      receiptId: 'receipt',
      attemptId: 'backup-attempt',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 6,
    });
    s.stageKnowledgeChangeSet(changes(citation));
    s.publishKnowledgeChangeSet({ changeSetId: 'change', now: 8 });
    const raw = new DatabaseSync(path);
    assert.equal(raw.prepare('PRAGMA foreign_key_check').get(), undefined);
    raw.close();
    const backup = path + '.backup';
    await d.backup(backup);
    const saved = new DatabaseSync(backup);
    assert.equal(
      Number(saved.prepare('SELECT count(*) n FROM knowledge_source_bytes').get()!.n),
      1,
    );
    saved.close();
    const recovered = s.recoverKnowledge({ now: 20 });
    assert.equal(recovered.tasks, 1);
    assert.equal(recovered.manifests, 1);
    assert.equal(s.getKnowledgeTask('task')?.status, 'paused');
    assert.throws(() => s.saveKnowledgeCheckpoint(checkpoint(citation)), /代次/);
    const impact = s.deleteKnowledgeBase({ baseId: 'base', keepHumanPages: false, now: 22 });
    assert.equal(impact.sources, 1);
    assert.equal(s.getKnowledgeBase('base'), null);
    const check = new DatabaseSync(path);
    assert.equal(check.prepare('PRAGMA foreign_key_check').get(), undefined);
    assert.equal(
      Number(check.prepare('SELECT count(*) n FROM knowledge_source_bytes').get()!.n),
      0,
    );
    check.close();
  }));

test('知识库：数据库工作线程桥接保存原文字节', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-knowledge-worker-'));
  const client = createDatabaseClient({
    workerPath: resolve('src/infrastructure/database/worker.ts'),
    databasePath: join(dir, 'db.sqlite'),
    migrationsDirectory,
  });
  try {
    await client.ready;
    await client.store.createSession({ sessionId: 'session', title: 'test' });
    await client.store.saveKnowledgeBase({
      base: {
        baseId: 'base',
        name: '库',
        purpose: '',
        language: 'zh',
        status: 'active',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      },
      expectedRevision: null,
    });
    assert.equal((await client.store.listKnowledgeBases()).items.length, 1);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('知识库：页正文分段提供、纯笔记检查点、未提供引用和空任务不能伪报完成', async () =>
  temporary((d) => {
    const s = seed(d);
    const { citation, range } = extract(s);
    task(s, [range]);
    const draft = changes(citation);
    s.stageKnowledgeChangeSet(draft);
    assert.equal(
      s.publishKnowledgeChangeSet({ changeSetId: draft.changeSetId, now: 7 }).status,
      'conflict',
    );
    receipt(s, citation);
    attempt(d, 'confirmed');
    s.recordKnowledgeDelivery({
      deliveryId: 'confirmed-delivery',
      receiptId: 'receipt',
      attemptId: 'confirmed',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 6,
    });
    const cp = {
      ...checkpoint(citation),
      noNewContentReason: null,
      note: '本批材料笔记，稍后综合成页',
    };
    s.saveKnowledgeCheckpoint(cp);
    assert.equal(
      s.finishKnowledgeTask({ taskId: 'task', generation: 1, now: 8 }).task.status,
      'needs-attention',
    );
    const old = s.getKnowledgeTask('task')!;
    s.updateKnowledgeTask({
      task: { ...old, status: 'active', generation: 2 },
      expectedGeneration: 1,
      expectedInputRevision: 1,
    });
    const c = changes(citation, 'confirmed-change');
    c.generation = 2;
    c.candidates[0]!.content = '长知识正文'.repeat(2000);
    s.stageKnowledgeChangeSet(c);
    const pub = s.publishKnowledgeChangeSet({ changeSetId: c.changeSetId, now: 9 });
    assert.equal(pub.status, 'published');
    const revision = s.getKnowledgePage({ pageId: 'page' })!;
    for (let start = 0; start < revision.content.length; start += 5000) {
      const end = Math.min(start + 5000, revision.content.length);
      const id = 'page-read-' + start;
      s.saveKnowledgeReceipt({
        receiptId: id,
        baseId: 'base',
        taskId: 'task',
        sessionId: 'session',
        runId: 'run',
        kind: 'page',
        ranges: [],
        pageId: 'page',
        revisionId: revision.revisionId,
        checkpointId: null,
        content: revision.content.slice(start, end),
        citations: [citation],
        pageRange: { start, end, totalLength: revision.content.length },
        createdAt: 10,
      });
      s.recordKnowledgeDelivery({
        deliveryId: 'delivery-' + id,
        receiptId: id,
        attemptId: 'confirmed',
        projectionVersion: 'v1',
        ranges: [],
        bodyIncluded: true,
        createdAt: 10,
      });
    }
    const update = changes(citation, 'update-long');
    update.generation = 2;
    update.candidates[0]!.expectedRevision = revision.revisionId;
    s.stageKnowledgeChangeSet(update);
    assert.equal(
      s.publishKnowledgeChangeSet({ changeSetId: update.changeSetId, now: 11 }).status,
      'published',
    );
    assert.equal(
      s.finishKnowledgeTask({ taskId: 'task', generation: 2, now: 12 }).task.status,
      'completed',
    );
    assert.equal(s.saveKnowledgeCheckpoint(cp).checkpointId, cp.checkpointId);
  }));

test('知识库：来源更新竞争、游标绑定词项、索引损坏重建及人工页清理', async () =>
  temporary((d, path) => {
    const s = seed(d);
    const { citation, range } = extract(s);
    task(s, [range]);
    receipt(s, citation);
    attempt(d, 'ok');
    s.recordKnowledgeDelivery({
      deliveryId: 'ok-delivery',
      receiptId: 'receipt',
      attemptId: 'ok',
      projectionVersion: 'v1',
      ranges: [range],
      bodyIncluded: true,
      createdAt: 5,
    });
    const c = changes(citation);
    s.stageKnowledgeChangeSet(c);
    s.publishKnowledgeChangeSet({ changeSetId: 'change', now: 7 });
    const old = s.getKnowledgePage({ pageId: 'page' })!;
    s.saveKnowledgeHumanPage({
      pageId: 'page',
      baseId: 'base',
      expectedRevision: old.revisionId,
      title: '保留人工页',
      content: '人工正文',
      citations: [citation],
      now: 8,
    });
    const original = s.getKnowledgeSource('source')!;
    const template = s.getKnowledgeSourceVersion('version')!;
    for (const id of ['new-one', 'new-two']) {
      const v = {
        ...template,
        versionId: id,
        hash: '',
        status: 'staging' as const,
        operationKey: id,
        fingerprint: id,
        createdAt: 10,
        sealedAt: null,
      };
      s.beginKnowledgeSource({ source: original, version: v });
      s.writeKnowledgeSourceBytes({
        versionId: id,
        ordinal: 0,
        bytes: Buffer.from(citation.quote),
      });
    }
    s.sealKnowledgeSource({ versionId: 'new-two', hash: digest(citation.quote), now: 11 });
    assert.throws(
      () => s.sealKnowledgeSource({ versionId: 'new-one', hash: digest(citation.quote), now: 12 }),
      /迟到/,
    );
    assert.equal(s.getKnowledgeSource('source')!.currentVersionId, 'new-two');
    const raw = new DatabaseSync(path);
    raw.exec('DELETE FROM knowledge_search_fts');
    assert.throws(() => s.searchKnowledge({ baseIds: ['base'], query: '人工' }), /重建/);
    s.rebuildKnowledgeIndex('base');
    assert.equal(s.searchKnowledge({ baseIds: ['base'], query: '人工' }).items.length, 1);
    raw.close();
    s.deleteKnowledgeBase({ baseId: 'base', keepHumanPages: true, now: 13 });
    assert.equal(s.getKnowledgeBase('base')?.status, 'disabled');
    assert.equal(s.listKnowledgePages({ baseId: 'base' }).items[0]?.stale, true);
    assert.equal(s.getKnowledgePage({ pageId: 'page' })?.citations.length, 0);
    assert.equal(s.resolveKnowledgeCitation(citation.citationId), null);
  }));

test('知识库：删除意图先提交，清理失败后重启继续且操作回执幂等', async () =>
  temporary((d, path) => {
    const s = seed(d);
    extract(s);
    const raw = new DatabaseSync(path);
    raw.exec(
      "CREATE TRIGGER reject_knowledge_delete BEFORE DELETE ON knowledge_sources BEGIN SELECT raise(ABORT,'injected-delete-failure'); END",
    );
    assert.throws(
      () => s.deleteKnowledgeBase({ baseId: 'base', keepHumanPages: false, now: 10 }),
      /injected/,
    );
    assert.equal(s.getKnowledgeBase('base')?.status, 'deleting');
    assert.equal(
      raw.prepare('SELECT status FROM knowledge_deletions WHERE base_id=?').get('base')!.status,
      'pending',
    );
    assert.throws(
      () => s.readKnowledgeSourceBytes({ versionId: 'version', offset: 0, length: 10 }),
      /不可用/,
    );
    raw.exec('DROP TRIGGER reject_knowledge_delete');
    s.recoverKnowledge({ now: 11 });
    assert.equal(s.getKnowledgeBase('base'), null);
    assert.equal(
      raw.prepare('SELECT status FROM knowledge_deletions WHERE base_id=?').get('base')!.status,
      'completed',
    );
    assert.equal(
      s.deleteKnowledgeBase({ baseId: 'base', keepHumanPages: false, now: 12 }).sources,
      1,
    );
    assert.equal(raw.prepare('PRAGMA foreign_key_check').get(), undefined);
    raw.close();
  }));
