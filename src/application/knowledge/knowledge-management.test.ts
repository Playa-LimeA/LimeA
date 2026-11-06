import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import { createKnowledgeManagement } from './knowledge-management.ts';
import { citationFor } from './knowledge-helpers.ts';

test('管理服务真实持久化、原文分页、跨库拒绝、引用核验与删除失效', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-management-'));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = database.store as unknown as KnowledgeStore;
  database.store.createSession({ sessionId: 'local_session', title: '管理回查' });
  const api = createKnowledgeManagement({ store });
  const created = await api.request({ action: 'createBase', name: '本地知识' });
  const baseId = (created.result as { baseId: string }).baseId;
  assert.equal(created.base?.baseId, baseId, '创建回执提供可直接选中的知识库');
  const second = await api.request({ action: 'createBase', name: '另一个库' });
  const otherBaseId = (second.result as { baseId: string }).baseId;
  const now = Date.now();
  const content = '知识原文😀\n'.repeat(400);
  const bytes = Buffer.from(content);
  const hash = createHash('sha256').update(bytes).digest('hex');
  await store.beginKnowledgeSource({
    source: {
      sourceId: 'source_one',
      baseId,
      name: '原文.txt',
      currentVersionId: null,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    },
    version: {
      versionId: 'version_one',
      sourceId: 'source_one',
      baseId,
      format: 'text',
      byteLength: bytes.length,
      hash: '',
      status: 'staging',
      operationKey: 'import_one',
      fingerprint: 'fingerprint_one',
      originalPath: 'E:\\unavailable.txt',
      createdAt: now,
      sealedAt: null,
      error: null,
    },
  });
  await store.writeKnowledgeSourceBytes({ versionId: 'version_one', ordinal: 0, bytes });
  await store.sealKnowledgeSource({ versionId: 'version_one', hash, now });
  await store.saveKnowledgeExtraction({
    extraction: {
      extractionId: 'extract_one',
      versionId: 'version_one',
      baseId,
      extractor: 'test',
      encoding: 'utf-8',
      status: 'complete',
      current: true,
      pageCount: null,
      limitations: [],
      createdAt: now,
      finishedAt: now,
    },
    blocks: [
      {
        blockId: 'block_one',
        extractionId: 'extract_one',
        versionId: 'version_one',
        baseId,
        ordinal: 0,
        text: content,
        startLine: 1,
        status: 'text',
      },
    ],
  });
  const first = await api.request({
    action: 'readSource',
    baseId,
    sourceVersionId: 'version_one',
    maxBytes: 256,
  });
  assert.ok(first.view!.nextOffset! > 0);
  assert.ok(Buffer.byteLength(first.view!.text) <= 256);
  assert.equal(first.view!.verified, false);
  const next = await api.request({
    action: 'readSource',
    baseId,
    sourceVersionId: 'version_one',
    offset: first.view!.nextOffset!,
    maxBytes: 256,
  });
  assert.equal(first.view!.text + next.view!.text, content.slice(0, next.view!.nextOffset!));
  const managed = await api.request({
    action: 'readSourceBytes',
    baseId,
    sourceVersionId: 'version_one',
    offset: 0,
    length: 16,
  });
  assert.deepEqual(Buffer.from(managed.bytes!.base64, 'base64'), bytes.subarray(0, 16));
  await assert.rejects(
    api.request({ action: 'readSource', baseId: otherBaseId, sourceVersionId: 'version_one' }),
  );
  await assert.rejects(
    api.request({
      action: 'readSourceBytes',
      baseId,
      sourceVersionId: 'version_one',
      offset: bytes.length,
      length: 1,
    }),
  );
  const citation = await citationFor(store, baseId, {
    versionId: 'version_one',
    extractionId: 'extract_one',
    blockId: 'block_one',
    start: 0,
    end: 4,
  });
  await store.saveKnowledgeReceipt({
    receiptId: 'receipt_one',
    baseId,
    taskId: null,
    sessionId: 'local_session',
    runId: null,
    kind: 'source',
    ranges: [
      {
        versionId: citation.versionId,
        extractionId: citation.extractionId,
        blockId: citation.blockId,
        start: citation.start,
        end: citation.end,
      },
    ],
    pageId: null,
    revisionId: null,
    checkpointId: null,
    content: citation.quote,
    citations: [citation],
    createdAt: now,
  });
  const resolved = await api.request({
    action: 'resolveCitation',
    citationId: citation.citationId,
  });
  assert.equal(resolved.view!.text, '知识原文');
  assert.equal(resolved.view!.verified, true);
  await assert.rejects(api.request({ action: 'resolveCitation', citationId: 'forged_citation' }));
  await api.request({ action: 'updateBase', baseId, enabled: false });
  assert.equal(
    (await api.request({ action: 'resolveCitation', citationId: citation.citationId })).view!
      .status,
    'disabled',
  );
  await assert.rejects(api.request({ action: 'deleteBase', baseId, confirmName: '错误名称' }));
  assert.equal((await api.request({ action: 'getDeleteImpact', baseId })).impact!.sources, 1);
  await api.request({ action: 'deleteBase', baseId, confirmName: '本地知识' });
  await assert.rejects(api.request({ action: 'resolveCitation', citationId: citation.citationId }));
  await assert.rejects(
    api.request({
      action: 'readSourceBytes',
      baseId,
      sourceVersionId: 'version_one',
      offset: 0,
      length: 1,
    }),
  );
});

test('未知动作、任意路径、超大范围在管理入口被拒绝', async () => {
  const api = createKnowledgeManagement({ store: {} as KnowledgeStore });
  for (const input of [
    { action: 'sql', query: 'SELECT * FROM sessions' },
    {
      action: 'readSourceBytes',
      baseId: 'base_one',
      sourceVersionId: 'version_one',
      offset: 0,
      length: 1048577,
    },
    {
      action: 'readSource',
      baseId: 'base_one',
      sourceVersionId: 'version_one',
      path: 'E:\\secret',
    },
  ])
    await assert.rejects(api.request(input as never));
});

test('停用与删除能停止真实运行，disabled库的活动任务和partial终态均不阻断删除', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-disable-delete-'));
  const databasePath = join(directory, 'db.sqlite');
  const database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const raw = new DatabaseSync(databasePath);
  t.after(async () => {
    raw?.close();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = database.store as unknown as KnowledgeStore;
  for (const [index, state] of ['active', 'pending', 'needs-attention', 'partial'].entries()) {
    const sessionId = 'session_' + index,
      runId = 'run_' + index,
      taskId = 'task_' + index;
    database.store.createSession({ sessionId, title: '停止运行' });
    database.store.beginRun({
      sessionId,
      runId,
      requestKey: 'request',
      inputMessageId: 'user_' + index,
      outputMessageId: 'assistant_' + index,
      content: '整理知识',
    });
    let cancelled = 0;
    const api = createKnowledgeManagement({
      store,
      cancelRun: async (id) => {
        assert.equal(id, runId);
        assert.equal((await store.getKnowledgeBase(baseId))!.status, 'disabled');
        assert.equal(
          (await store.getKnowledgeTask(taskId))!.status,
          state === 'partial' ? 'partial' : 'paused',
        );
        cancelled++;
        const run = database.store.getRun(id);
        if (run?.status === 'running')
          database.store.finishRun({
            runId: id,
            revision: 1,
            content: '已停止',
            status: 'cancelled',
          });
      },
    });
    const created = await api.request({ action: 'createBase', name: '停止库' + index });
    const baseId = (created.result as { baseId: string }).baseId;
    let task = await store.createKnowledgeTask({
      taskId,
      baseId,
      sessionId,
      goal: '整理',
      status: state === 'pending' ? 'pending' : 'active',
      generation: 1,
      inputRevision: 1,
      ruleVersion: 'v1',
      manifestIds: [],
      versionIds: [],
      ranges: [],
      exclusions: [],
      runIds: [runId],
      issues: [],
      createdAt: 1,
      updatedAt: 1,
    });
    if (state === 'needs-attention')
      task = await store.updateKnowledgeTask({
        task: { ...task, status: 'needs-attention' },
        expectedGeneration: 1,
        expectedInputRevision: 1,
      });
    if (state === 'partial')
      raw
        .prepare(
          "UPDATE knowledge_tasks SET status='partial',payload=json_set(payload,'$.status','partial') WHERE task_id=?",
        )
        .run(taskId);
    if (state === 'active') {
      await api.request({ action: 'updateBase', baseId, enabled: false });
      assert.equal(database.store.getRun(runId)?.status, 'cancelled');
      assert.equal((await store.getKnowledgeTask(taskId))!.status, 'paused');
      await assert.rejects(
        async () =>
          store.updateKnowledgeTask({
            task: { ...task, generation: 2, status: 'active' },
            expectedGeneration: 1,
            expectedInputRevision: 1,
          }),
        /不可用/,
      );
    } else {
      const base = (await store.getKnowledgeBase(baseId))!;
      await store.saveKnowledgeBase({
        base: { ...base, status: 'disabled', revision: base.revision + 1, updatedAt: 2 },
        expectedRevision: base.revision,
      });
    }
    await api.request({
      action: 'deleteBase',
      baseId,
      confirmName: '停止库' + index,
      keepHumanPages: false,
    });
    assert.equal(await store.getKnowledgeBase(baseId), null);
    assert.equal(await store.getKnowledgeTask(taskId), null);
    assert.equal(database.store.getRun(runId)?.status, 'cancelled');
    assert.ok(cancelled >= 1);
  }
  assert.equal(raw.prepare('PRAGMA foreign_key_check').get(), undefined);
});

test('保留人工页删除后重新启用和导入，旧删除回执不跳过新数据清理', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-delete-reuse-'));
  const databasePath = join(directory, 'db.sqlite');
  const database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const raw = new DatabaseSync(databasePath);
  t.after(async () => {
    raw?.close();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = database.store as unknown as KnowledgeStore;
  const api = createKnowledgeManagement({ store });
  const baseId = (
    (await api.request({ action: 'createBase', name: '可重建的库' })).result as { baseId: string }
  ).baseId;
  const page = {
    pageId: 'human_page',
    baseId,
    title: '人工页',
    revisionId: 'human_revision',
    maintenance: 'human',
    stale: false,
    createdAt: 1,
    updatedAt: 1,
  };
  const revision = {
    revisionId: page.revisionId,
    pageId: page.pageId,
    baseId,
    title: page.title,
    content: '保留的人工内容',
    citations: [],
    links: [],
    author: 'human',
    taskId: null,
    createdAt: 1,
  };
  raw
    .prepare('INSERT INTO knowledge_pages VALUES(?,?,?,?,?)')
    .run(page.pageId, baseId, page.revisionId, 'human', JSON.stringify(page));
  raw
    .prepare('INSERT INTO knowledge_page_revisions VALUES(?,?,?,?)')
    .run(revision.revisionId, page.pageId, baseId, JSON.stringify(revision));
  assert.equal(
    (
      await api.request({
        action: 'deleteBase',
        baseId,
        confirmName: '可重建的库',
        keepHumanPages: true,
      })
    ).impact!.sources,
    0,
  );
  const firstRevision = (await store.getKnowledgeBase(baseId))!.revision;
  await api.request({ action: 'updateBase', baseId, enabled: true });
  const bytes = Buffer.from('新导入的原文');
  await store.beginKnowledgeSource({
    source: {
      sourceId: 'new_source',
      baseId,
      name: 'new.txt',
      currentVersionId: null,
      status: 'active',
      createdAt: 2,
      updatedAt: 2,
    },
    version: {
      versionId: 'new_version',
      sourceId: 'new_source',
      baseId,
      format: 'text',
      byteLength: bytes.length,
      hash: '',
      status: 'staging',
      operationKey: 'new_import',
      fingerprint: 'new_fingerprint',
      originalPath: 'test.txt',
      createdAt: 2,
      sealedAt: null,
      error: null,
    },
  });
  await store.writeKnowledgeSourceBytes({ versionId: 'new_version', ordinal: 0, bytes });
  await store.sealKnowledgeSource({
    versionId: 'new_version',
    hash: createHash('sha256').update(bytes).digest('hex'),
    now: 3,
  });
  const deleted = await api.request({
    action: 'deleteBase',
    baseId,
    confirmName: '可重建的库',
    keepHumanPages: true,
  });
  assert.equal(deleted.impact!.sources, 1);
  assert.equal(await store.getKnowledgeSource('new_source'), null);
  assert.equal((await store.getKnowledgeBase(baseId))!.status, 'disabled');
  assert.ok((await store.getKnowledgeBase(baseId))!.revision > firstRevision);
  assert.equal((await store.getKnowledgePage({ pageId: 'human_page' }))!.content, '保留的人工内容');
  assert.equal(
    (
      await api.request({
        action: 'deleteBase',
        baseId,
        confirmName: '可重建的库',
        keepHumanPages: true,
      })
    ).impact!.sources,
    1,
  );
  assert.equal(raw.prepare('PRAGMA foreign_key_check').get(), undefined);
});
