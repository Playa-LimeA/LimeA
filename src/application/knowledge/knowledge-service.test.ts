import { test } from 'node:test';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type {
  KnowledgeToolInput,
  KnowledgeToolName,
  KnowledgeToolResult,
} from '../../shared/contracts/tools/knowledge.ts';
import type { KnowledgeRange, KnowledgeSearchResult } from '../../shared/contracts/knowledge.ts';
import { createKnowledgeRepositories } from '../../infrastructure/database/knowledge.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';
import { createKnowledgeService } from './knowledge-service.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';

const schema = await readFile(
  new URL('../../infrastructure/database/migrations/0053_knowledge.sql', import.meta.url),
  'utf8',
);
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-service-'));
  const sources = join(directory, 'sources');
  await mkdir(sources);
  const db = new DatabaseSync(join(directory, 'fixture.sqlite'), {
    enableForeignKeyConstraints: false,
  });
  db.exec(
    schema.slice(schema.indexOf('CREATE TABLE knowledge_bases'), schema.indexOf('-- 浏览器')),
  );
  db.exec(
    "CREATE TABLE runs (run_id TEXT PRIMARY KEY,session_id TEXT,status TEXT); INSERT INTO runs VALUES('run','session','running'); CREATE TABLE model_attempts (attempt_id TEXT PRIMARY KEY,run_id TEXT,status TEXT,payload TEXT)",
  );
  const repositories = createKnowledgeRepositories(db, (action) => {
    if (db.isTransaction) return action();
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  const store = Object.fromEntries(
    Object.entries(repositories).map(([key, value]) => [key, async (...args) => value(...args)]),
  ) as unknown as KnowledgeStore;
  const importer = createKnowledgeImporter({ store, sources: createKnowledgeSources() });
  const service = createKnowledgeService({
    store: store as Parameters<typeof createKnowledgeService>[0]['store'],
    importer,
  });
  const scope = {
    sessionId: 'session',
    runId: 'run',
    workspaceRoot: '',
    signal: new AbortController().signal,
  };
  const call = (name: KnowledgeToolName, input: unknown, signal = scope.signal) =>
    service.execute(name, input as KnowledgeToolInput, { ...scope, signal });
  const base = await call('KnowledgeBase', {
    action: 'create',
    operationKey: 'base',
    name: '测试库',
  });
  const baseId = base.baseId!;
  async function importText(text: string, name = 'source.txt') {
    const path = join(sources, name);
    await writeFile(path, text);
    const scan = await importer.scan(
      { baseId, approvedPath: path, operationKey: name },
      scope.signal,
    );
    const imported = await importer.import(
      { baseId, approvedPath: path, manifestId: scan.manifest.manifestId },
      scope.signal,
    );
    return { path, scan, versionId: imported.results[0]!.versionId };
  }
  async function task(manifestId?: string) {
    const created = await call('KnowledgeTask', {
      action: 'create',
      baseId,
      operationKey: 'task',
      goal: '整理完整资料',
    });
    if (manifestId)
      await call('KnowledgeTask', {
        action: 'plan',
        baseId,
        taskId: created.taskId!,
        manifestIds: [manifestId],
      });
    return created.taskId!;
  }
  async function provide(result: KnowledgeToolResult, attemptId = 'attempt') {
    const receipt = (await store.getKnowledgeReceipt(result.receiptId!))!;
    db.prepare('INSERT INTO model_attempts VALUES(?,?,?,?)').run(
      attemptId,
      'run',
      'succeeded',
      JSON.stringify({ sessionId: 'session', runId: 'run' }),
    );
    await store.recordKnowledgeDelivery({
      deliveryId: `delivery_${attemptId}`,
      receiptId: receipt.receiptId,
      attemptId,
      projectionVersion: 'knowledge-v1',
      ranges: receipt.ranges,
      bodyIncluded: true,
      createdAt: Date.now(),
    });
  }
  return {
    db,
    directory,
    sources,
    store,
    service,
    importer,
    call,
    baseId,
    scope,
    importText,
    task,
    provide,
    async close() {
      db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
interface ServiceData {
  blockId: string;
  next: Record<string, unknown> | null;
  items: Array<KnowledgeRange & { changeSetId: string }>;
  nextCursor: string | null;
  changeSetId: string;
  pageId: string;
  nextStart: number | null;
}
function data(result: KnowledgeToolResult): ServiceData {
  return result.data as unknown as ServiceData;
}

test('Chinese source continuation traverses subranges and then every following block', async () => {
  const f = await fixture();
  try {
    const text = '中文段落🙂\r\n'.repeat(2500);
    const source = await f.importText(text);
    let next: Record<string, unknown> = {};
    let received = '';
    const blockIds = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const result = await f.call('KnowledgeRead', {
        target: 'source',
        baseId: f.baseId,
        versionId: source.versionId,
        ...next,
      });
      received += result.content ?? '';
      blockIds.add(data(result).blockId);
      next = data(result).next;
      if (!next) break;
    }
    assert.ok(blockIds.size > 1, 'continuation must reach a later immutable text block');
    assert.equal(received.length, text.length);
    assert.equal(received === text, true, 'continuation must preserve exact text and newlines');
  } finally {
    await f.close();
  }
});

test('a task finished with explicit exclusions is terminal and resume preserves its saved result', async () => {
  const f = await fixture();
  try {
    const source = await f.importText('本次可处理的文字资料');
    const taskId = await f.task(source.scan.manifest.manifestId);
    const planned = (await f.store.getKnowledgeTask(taskId))!;
    await f.store.updateKnowledgeTask({
      task: {
        ...planned,
        inputRevision: planned.inputRevision + 1,
        exclusions: ['本次整理明确排除图表语义识别'],
      },
      expectedGeneration: planned.generation,
      expectedInputRevision: planned.inputRevision,
    });
    const read = await f.call('KnowledgeRead', {
      target: 'source',
      baseId: f.baseId,
      versionId: source.versionId,
      taskId,
    });
    await f.provide(read);
    await f.call('KnowledgeTask', {
      action: 'checkpoint',
      baseId: f.baseId,
      taskId,
      operationKey: 'accepted-readable-scope',
      note: '已核对本次可处理文字，排除范围明确保留',
      ranges: planned.ranges,
      receiptIds: [read.receiptId],
      noNewContentReason: '没有需要建立独立知识页的新结论',
    });
    const completion = await f.call('KnowledgeTask', {
      action: 'finish',
      baseId: f.baseId,
      taskId,
    });
    assert.equal((completion.data as { task: { status: string } }).task.status, 'partial');
    const finished = (await f.store.getKnowledgeTask(taskId))!;
    assert.equal(finished.status, 'partial');
    assert.deepEqual(finished.issues, []);
    await assert.rejects(
      f.call('KnowledgeTask', { action: 'resume', baseId: f.baseId, taskId }),
      (error: unknown) => {
        assert.equal((error as { code: string }).code, 'knowledge-task-terminal');
        assert.match((error as Error).message, /部分完成.*创建新的整理任务/);
        return true;
      },
    );
    assert.deepEqual(
      await f.store.getKnowledgeTask(taskId),
      finished,
      'rejected resume must preserve generation, coverage, exclusions and completion',
    );
  } finally {
    await f.close();
  }
});

test('mixed copy and decoding failures preserve manifest gaps while planning saved readable sources', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.sources, 'good.txt'), '可整理的有效资料');
    await writeFile(join(f.sources, 'bad.txt'), Uint8Array.of(0xc3, 0x28));
    await writeFile(join(f.sources, 'missing.txt'), 'will disappear after scan');
    const scan = await f.importer.scan(
      { baseId: f.baseId, approvedPath: f.sources, operationKey: 'mixed' },
      f.scope.signal,
    );
    await rm(join(f.sources, 'missing.txt'));
    await f.importer.import(
      { baseId: f.baseId, approvedPath: f.sources, manifestId: scan.manifest.manifestId },
      f.scope.signal,
    );
    const taskId = await f.task();
    await f.call('KnowledgeTask', {
      action: 'plan',
      baseId: f.baseId,
      taskId,
      manifestIds: [scan.manifest.manifestId],
    });
    const task = (await f.store.getKnowledgeTask(taskId))!;
    assert.deepEqual(task.manifestIds, [scan.manifest.manifestId]);
    assert.ok(task.ranges.length > 0, 'valid material remains available to curate');
    assert.ok(
      task.exclusions.length >= 2,
      'failed copying and failed decoding are retained as scope gaps',
    );
    const pending = await f.store.listKnowledgeManifestEntries({
      manifestId: scan.manifest.manifestId,
      status: 'failed',
    });
    assert.ok(pending.items.some((entry) => entry.relativePath === 'missing.txt'));
    for (const range of task.ranges) {
      const block = (await f.store.getKnowledgeTextBlock(range.blockId))!;
      assert.equal(block.text, '可整理的有效资料');
    }
  } finally {
    await f.close();
  }
});

test('task change groups can be paged independently from checkpoints', async () => {
  const f = await fixture();
  try {
    const source = await f.importText('用于候选页面的证据');
    const taskId = await f.task(source.scan.manifest.manifestId);
    const read = await f.call('KnowledgeRead', {
      target: 'source',
      baseId: f.baseId,
      versionId: source.versionId,
      taskId,
    });
    const expected = new Set<string>();
    for (let index = 0; index < 13; index++) {
      const staged = await f.call('KnowledgeWritePage', {
        action: 'stage',
        baseId: f.baseId,
        taskId,
        operationKey: `draft-${index}`,
        publish: false,
        candidates: [
          { title: `候选${index}`, content: `正文${index}`, citationIds: read.citationIds },
        ],
      });
      expected.add(data(staged).changeSetId);
    }
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await f.call('KnowledgeTask', {
        action: 'get',
        baseId: f.baseId,
        taskId,
        section: 'changes',
        limit: 5,
        ...(cursor ? { cursor } : {}),
      });
      found.push(...data(result).items.map((item) => item.changeSetId));
      cursor = data(result).nextCursor ?? undefined;
    } while (cursor);
    assert.equal(found.length, 13);
    assert.deepEqual(new Set(found), expected);
  } finally {
    await f.close();
  }
});

for (const phase of ['页间', '提交前'] as const)
  test('规划在' + phase + '取消不改变已存输入', async () => {
    const f = await fixture();
    try {
      const source = await f.importText('a'.repeat(50_000));
      const taskId = await f.task();
      const before = (await f.store.getKnowledgeTask(taskId))!;
      const controller = new AbortController();
      const list = f.store.listKnowledgeTextBlocks;
      let queries = 0;
      f.store.listKnowledgeTextBlocks = async (input) => {
        const result = await list(phase === '页间' ? { ...input, limit: 1 } : input);
        assert.equal(Boolean(result.nextCursor), phase === '页间');
        queries++;
        controller.abort(new Error('cancel-plan'));
        return result;
      };
      await assert.rejects(
        f.call(
          'KnowledgeTask',
          {
            action: 'plan',
            baseId: f.baseId,
            taskId,
            manifestIds: [source.scan.manifest.manifestId],
          },
          controller.signal,
        ),
        /cancel-plan/,
      );
      assert.equal(queries, 1);
      const after = (await f.store.getKnowledgeTask(taskId))!;
      assert.equal(after.inputRevision, before.inputRevision);
      assert.deepEqual(after.ranges, before.ranges);
      assert.deepEqual(after.manifestIds, before.manifestIds);
    } finally {
      await f.close();
    }
  });

test('pending range pages omit accepted coverage and expose the rest without calling finish', async () => {
  const f = await fixture();
  try {
    const source = await f.importText('a'.repeat(40_000));
    const taskId = await f.task(source.scan.manifest.manifestId);
    const task = (await f.store.getKnowledgeTask(taskId))!;
    const first = task.ranges[0]!;
    const read = await f.call('KnowledgeRead', {
      target: 'source',
      baseId: f.baseId,
      versionId: source.versionId,
      taskId,
      blockId: first.blockId,
      maxBytes: 24_576,
    });
    await f.provide(read);
    await f.call('KnowledgeTask', {
      action: 'checkpoint',
      baseId: f.baseId,
      taskId,
      operationKey: 'first-range',
      note: '第一块资料已保存处理结果',
      ranges: [first],
      receiptIds: [read.receiptId],
    });
    await assert.rejects(
      f.call('KnowledgeTask', {
        action: 'plan',
        baseId: f.baseId,
        taskId,
        versionIds: [source.versionId],
      }),
      { code: 'knowledge-plan-frozen' },
    );
    assert.deepEqual(await f.store.getKnowledgeTask(taskId), task);
    const remaining: KnowledgeRange[] = [];
    let cursor: string | undefined;
    let oldCursor: string | undefined;
    do {
      const result = await f.call('KnowledgeTask', {
        action: 'get',
        baseId: f.baseId,
        taskId,
        section: 'ranges',
        pendingOnly: true,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      remaining.push(...data(result).items);
      cursor = data(result).nextCursor ?? undefined;
      oldCursor ??= cursor;
    } while (cursor);
    assert.equal(remaining.length, task.ranges.length - 1);
    assert.ok(remaining.every((range) => range.blockId !== first.blockId));
    assert.equal(new Set(remaining.map((range) => range.blockId)).size, remaining.length);
    assert.equal((await f.store.getKnowledgeTask(taskId))!.status, 'active');
    const second = task.ranges[1]!;
    const secondRead = await f.call('KnowledgeRead', {
      target: 'source',
      baseId: f.baseId,
      versionId: source.versionId,
      taskId,
      blockId: second.blockId,
      maxBytes: 24_576,
    });
    await f.provide(secondRead, 'partial-attempt');
    await f.call('KnowledgeTask', {
      action: 'checkpoint',
      baseId: f.baseId,
      taskId,
      operationKey: 'partial-second-range',
      note: '第二块前128字符已处理',
      ranges: [{ ...second, end: 128 }],
      receiptIds: [secondRead.receiptId],
    });
    const refreshed = await f.call('KnowledgeTask', {
      action: 'get',
      baseId: f.baseId,
      taskId,
      section: 'ranges',
      pendingOnly: true,
      limit: 2,
    });
    assert.equal(data(refreshed).items[0].blockId, second.blockId);
    assert.equal(data(refreshed).items[0].start, 128);
    assert.ok(oldCursor);
    await assert.rejects(
      f.call('KnowledgeTask', {
        action: 'get',
        baseId: f.baseId,
        taskId,
        section: 'ranges',
        pendingOnly: true,
        limit: 2,
        cursor: oldCursor,
      }),
      (error: Error & { code?: string }) => error.code === 'knowledge-cursor-invalid',
    );
  } finally {
    await f.close();
  }
});

test('saved draft candidate bodies are retrievable in bounded pages', async () => {
  const f = await fixture();
  try {
    const source = await f.importText('候选页面的原文证据');
    const taskId = await f.task(source.scan.manifest.manifestId);
    const read = await f.call('KnowledgeRead', {
      target: 'source',
      baseId: f.baseId,
      versionId: source.versionId,
      taskId,
    });
    const firstBody = '第一份草稿中文🙂\n'.repeat(100);
    const secondBody = '第二份草稿';
    const staged = await f.call('KnowledgeWritePage', {
      action: 'stage',
      baseId: f.baseId,
      taskId,
      operationKey: 'retrievable-draft',
      publish: false,
      candidates: [
        {
          pageId: 'page_first',
          title: '首份候选',
          content: firstBody,
          citationIds: read.citationIds,
        },
        {
          pageId: 'page_second',
          title: '另一候选',
          content: secondBody,
          citationIds: read.citationIds,
        },
      ],
    });
    const changeSetId = data(staged).changeSetId;
    let start = 0;
    let received = '';
    for (let page = 0; page < 100; page++) {
      const result = await f.call('KnowledgeWritePage', {
        action: 'get',
        baseId: f.baseId,
        taskId,
        changeSetId,
        ...(start ? { pageId: 'page_first', start } : {}),
        maxBytes: 256,
      });
      assert.ok(Buffer.byteLength(result.content ?? '') <= 256);
      assert.equal(data(result).pageId, 'page_first');
      received += result.content ?? '';
      if (data(result).nextStart === null) break;
      assert.ok(Number.isSafeInteger(data(result).nextStart));
      start = data(result).nextStart;
    }
    assert.equal(received === firstBody, true);
    const second = await f.call('KnowledgeWritePage', {
      action: 'get',
      baseId: f.baseId,
      taskId,
      changeSetId,
      pageId: 'page_second',
      maxBytes: 256,
    });
    assert.equal(second.content, secondBody);
  } finally {
    await f.close();
  }
});

test('建库已提交而绑定失败时，同键补绑定；撤权后写规划拒绝，选库可恢复绑定', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const input = { action: 'create', name: '独立库', operationKey: 'bind-retry' };
  const save = f.store.saveKnowledgeBinding;
  f.store.saveKnowledgeBinding = async () => {
    throw new Error('binding-offline');
  };
  await assert.rejects(f.call('KnowledgeBase', input), /binding-offline/);
  const created = (await f.store.listKnowledgeBases({})).items.find(
    (base) => base.name === input.name,
  )!;
  assert.ok(created);
  assert.equal(
    await f.store.getKnowledgeBinding({ sessionId: 'session', baseId: created.baseId }),
    null,
  );
  f.store.saveKnowledgeBinding = save;
  assert.equal((await f.call('KnowledgeBase', input)).baseId, created.baseId);
  assert.equal(
    (await f.store.listKnowledgeBases({})).items.filter((base) => base.name === input.name).length,
    1,
  );
  const taskId = await f.task();
  const binding = (await f.store.getKnowledgeBinding({ sessionId: 'session', baseId: f.baseId }))!;
  const original = await f.store.getKnowledgeTask(taskId);
  await save({ ...binding, revoked: true, revision: binding.revision + 1 });
  await assert.rejects(f.call('KnowledgeTask', { action: 'plan', baseId: f.baseId, taskId }), {
    code: 'knowledge-access-denied',
  });
  assert.deepEqual(await f.store.getKnowledgeTask(taskId), original);
  await f.call('KnowledgeBase', { action: 'select', baseId: f.baseId, access: 'read' });
  assert.equal(
    (await f.store.getKnowledgeBinding({ sessionId: 'session', baseId: f.baseId }))?.access,
    'read',
  );
  await f.call('KnowledgeBase', { action: 'create', operationKey: 'base', name: '测试库' });
  assert.equal(
    (await f.store.getKnowledgeBinding({ sessionId: 'session', baseId: f.baseId }))?.access,
    'write',
  );
});

test('知识搜索从已绑定库翻页到查完，撤销绑定后不能再取命中', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.importText('石墨样本一', 'one.txt');
  const b = await f.importText('石墨样本二', 'two.txt');
  const input = { baseId: f.baseId, query: '石墨', kinds: ['source'], limit: 1 };
  const first = await f.call('KnowledgeSearch', input);
  const firstPage = first.data as unknown as KnowledgeSearchResult;
  assert.equal(first.tool, 'KnowledgeSearch');
  assert.equal(first.action, 'search');
  assert.equal(first.baseId, f.baseId);
  assert.match(first.summary, /尚未查完/);
  assert.equal(firstPage.complete, false);
  assert.ok(firstPage.nextCursor);
  const second = await f.call('KnowledgeSearch', { ...input, cursor: firstPage.nextCursor });
  const secondPage = second.data as unknown as KnowledgeSearchResult;
  assert.match(second.summary, /查询已结束/);
  assert.equal(secondPage.complete, true);
  assert.equal(secondPage.nextCursor, null);
  assert.deepEqual([firstPage.items.length, secondPage.items.length], [1, 1]);
  assert.deepEqual(
    new Set([firstPage.items[0]!.versionId, secondPage.items[0]!.versionId]),
    new Set([a.versionId, b.versionId]),
  );
  const binding = (await f.store.getKnowledgeBinding({
    baseId: f.baseId,
    sessionId: f.scope.sessionId,
  }))!;
  await f.store.saveKnowledgeBinding({ ...binding, revoked: true, revision: binding.revision + 1 });
  await assert.rejects(f.call('KnowledgeSearch', { ...input, cursor: firstPage.nextCursor }), {
    code: 'knowledge-access-denied',
  });
});

test('查询超出回包预算仍有原文回执，未提供的范围不能保存检查点', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const source = await f.importText('文'.repeat(6000));
  const taskId = await f.task(source.scan.manifest.manifestId);
  const read = createKnowledgeTools(f.service).find((tool) => tool.name === 'KnowledgeRead')!;
  await assert.rejects(
    read.execute(
      { target: 'source', baseId: f.baseId, taskId, versionId: source.versionId, maxBytes: 8192 },
      { ...f.scope, knowledgeBudgetBytes: 8192 },
    ),
    { code: 'knowledge-result-budget' },
  );
  const receipts = (await f.store.listKnowledgeReceipts({ runId: f.scope.runId })).items;
  assert.equal(receipts.length, 1);
  assert.ok(receipts[0]!.content.length > 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge_deliveries').get()?.n, 0);
  await assert.rejects(
    f.call('KnowledgeTask', {
      action: 'checkpoint',
      baseId: f.baseId,
      taskId,
      operationKey: 'over',
      note: '未提供',
      receiptIds: [receipts[0]!.receiptId],
      ranges: receipts[0]!.ranges,
    }),
    /真实模型请求/,
  );
  assert.equal((await f.store.listKnowledgeCheckpoints({ taskId })).items.length, 0);
});

test('扫描使用获准目录，写回包超限仍可按返回的清单标识回查', async (t) => {
  const f = await fixture();
  t.after(f.close);
  for (let i = 0; i < 15; i++)
    await writeFile(join(f.sources, i + '-资料笔记'.repeat(10) + '.txt'), 'source');
  const scan = createKnowledgeTools(f.service).find((tool) => tool.name === 'KnowledgeImport')!;
  const input = {
    action: 'scan',
    baseId: f.baseId,
    operationKey: 'scan-budget',
    path: 'other-path',
  };
  const result = await scan.execute(input, {
    ...f.scope,
    knowledgeApprovedPath: f.sources,
    knowledgeBudgetBytes: 1,
  });
  assert.ok(result.type === 'knowledge');
  const details = result.data as { detailsOmitted: boolean; manifestId: string };
  assert.equal(details.detailsOmitted, true);
  const manifest = await f.store.getKnowledgeManifest(details.manifestId);
  assert.equal(manifest?.rootPath, f.sources);
  assert.equal((await f.store.listKnowledgeManifests({ baseId: f.baseId })).items.length, 1);
  const items = await f.store.listKnowledgeManifestEntries({
    manifestId: details.manifestId,
    limit: 30,
  });
  assert.equal(items.items.length, 15);
});

test('存完草稿后取消不发布；仍可回查，显式重试发布不会新增修订', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const source = await f.importText('原文');
  const taskId = await f.task(source.scan.manifest.manifestId);
  const read = await f.call('KnowledgeRead', {
    target: 'source',
    baseId: f.baseId,
    taskId,
    versionId: source.versionId,
  });
  await f.provide(read);
  const controller = new AbortController();
  const stage = f.store.stageKnowledgeChangeSet;
  f.store.stageKnowledgeChangeSet = async (input) => {
    const saved = await stage(input);
    controller.abort(new Error('after-stage'));
    return saved;
  };
  const input = {
    action: 'stage',
    baseId: f.baseId,
    taskId,
    operationKey: 'draft',
    candidates: [{ pageId: 'page', title: '页', content: '证据页', citationIds: read.citationIds }],
  };
  await assert.rejects(f.call('KnowledgeWritePage', input, controller.signal), /after-stage/);
  const [draft] = (await f.store.listKnowledgeChangeSets({ taskId })).items;
  assert.equal(draft?.status, 'draft');
  assert.equal((await f.store.listKnowledgePages({ baseId: f.baseId })).items.length, 0);
  const get = { baseId: f.baseId, taskId, changeSetId: draft!.changeSetId };
  assert.equal((await f.call('KnowledgeWritePage', { action: 'get', ...get })).content, '证据页');
  const published = await f.call('KnowledgeWritePage', { action: 'publish', ...get });
  assert.equal((published.data as { status: string }).status, 'published');
  assert.deepEqual(await f.call('KnowledgeWritePage', { action: 'publish', ...get }), published);
  assert.equal((await f.store.listKnowledgePageVersions({ pageId: 'page' })).items.length, 1);
});

test('完成核对返回仓储中的问题和未覆盖总数，并保留初始范围', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const source = await f.importText('未读材料');
  const taskId = await f.task(source.scan.manifest.manifestId);
  const before = (await f.store.getKnowledgeTask(taskId))!;
  const result = await f.call('KnowledgeTask', { action: 'finish', taskId, baseId: f.baseId });
  const saved = (await f.store.getKnowledgeTask(taskId))!;
  const info = result.data as {
    issues: string[];
    uncovered: unknown[];
    uncoveredCount: number;
    task: { status: string };
  };
  assert.equal(info.task.status, 'needs-attention');
  assert.equal(saved.status, info.task.status);
  assert.deepEqual(info.issues, saved.issues);
  assert.equal(info.uncoveredCount, before.ranges.length);
  assert.deepEqual(info.uncovered, before.ranges);
});
