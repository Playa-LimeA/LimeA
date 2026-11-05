import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContextArchiveStore } from '../../../application/ports/context-archive-store.ts';
import type { ContextArchiveQueryResult } from '../../../shared/contracts/context-archive.ts';
import {
  ContextArchiveError,
  contextArchiveInputSchema,
} from '../../../shared/contracts/tools/context-archive.ts';
import {
  parseToolInput,
  parseToolResult,
  summarizeToolResult,
} from '../../../shared/contracts/tools/tool.ts';
import { modeAllowsTool } from '../../../shared/conversation-modes.ts';
import { createContextArchiveTool } from './context-archive.ts';

const scope = {
  workspaceRoot: '',
  runId: 'real-run',
  sessionId: 'scope-session',
  signal: new AbortController().signal,
};
function fixture(response: ContextArchiveQueryResult = { action: 'list', head: null, items: [] }) {
  const calls: Parameters<ContextArchiveStore['queryContextArchive']>[0][] = [];
  const tool = createContextArchiveTool({
    async queryContextArchive(input) {
      calls.push(input);
      return response;
    },
  });
  return { tool, calls };
}

test('归档工具只注入真实运行，不接受模型指定会话、运行、普通库或所有者', async () => {
  const { tool, calls } = fixture();
  for (const field of ['runId', 'sessionId', 'baseId', 'owner', 'ownerSessionId']) {
    await assert.rejects(tool.execute({ action: 'list', [field]: 'other' }, scope));
    assert.equal(calls.length, 0);
  }
  const result = await tool.execute({ action: 'list' }, scope);
  assert.equal(result.type, 'context-archive');
  assert.deepEqual(calls, [{ action: 'list', limit: 10, runId: 'real-run' }]);
  await assert.rejects(
    tool.execute({ action: 'list' }, { workspaceRoot: '', signal: scope.signal }),
    (error: ContextArchiveError) => error.code === 'context-archive-run-required',
  );
  assert.equal(calls.length, 1);
});

test('归档分页参数保留读取范围和引用游标，未知动作与超限参数被拒绝', async () => {
  const { tool, calls } = fixture({ action: 'read', head: null, content: '正文' });
  await tool.execute(
    {
      action: 'read',
      target: 'source',
      id: 'source-a',
      start: 123,
      referencesCursor: 'references-a',
    },
    scope,
  );
  assert.deepEqual(calls[0], {
    runId: 'real-run',
    action: 'read',
    target: 'source',
    id: 'source-a',
    start: 123,
    maxBytes: 4096,
    referencesLimit: 8,
    referencesCursor: 'references-a',
  });
  assert.equal(contextArchiveInputSchema.safeParse({ action: 'delete', id: 'a' }).success, false);
  assert.equal(
    contextArchiveInputSchema.safeParse({ action: 'read', target: 'page', id: 'a', maxBytes: 8193 })
      .success,
    false,
  );
  assert.equal(
    contextArchiveInputSchema.safeParse({ action: 'search', query: '   ' }).success,
    false,
  );
  assert.equal(contextArchiveInputSchema.safeParse({ action: 'list', limit: 21 }).success, false);
  assert.deepEqual(parseToolInput('ContextArchive', { action: 'search', query: '决定' }), {
    action: 'search',
    query: '决定',
    limit: 10,
  });
});

test('归档预算限制涵盖元数据与编码后的完整结果，不只检查正文', async () => {
  const exhausted = fixture();
  await assert.rejects(
    exhausted.tool.execute({ action: 'list' }, { ...scope, knowledgeBudgetBytes: 1023 }),
    (error: ContextArchiveError) => error.code === 'context-archive-context-budget',
  );
  assert.equal(exhausted.calls.length, 0, '预算不足不能读取数据库后再假装已提供');
  const oversizedMetadata = fixture({
    action: 'list',
    head: null,
    items: [{ id: 'id', kind: 'page', title: '中文'.repeat(3000), length: 10 }],
  });
  await assert.rejects(
    oversizedMetadata.tool.execute({ action: 'list' }, scope),
    (error: ContextArchiveError) => error.code === 'context-archive-result-budget',
  );
  const escaped = fixture({ action: 'read', head: null, content: '\\'.repeat(5000) });
  await assert.rejects(
    escaped.tool.execute(
      { action: 'read', target: 'page', id: 'page' },
      { ...scope, knowledgeBudgetBytes: 6000 },
    ),
    (error: ContextArchiveError) => error.code === 'context-archive-result-budget',
  );
  assert.throws(
    () =>
      parseToolResult('ContextArchive', {
        type: 'context-archive',
        action: 'read',
        summary: '结果',
        content: '中文'.repeat(3000),
      }),
    (error: ContextArchiveError) => error.code === 'context-archive-result-budget',
    '持久化入口也必须独立拒绝超大结果',
  );
});

test('小模型窗口可按剩余预算读取和搜索，编码膨胀时自动缩小范围并保留继续位置', async () => {
  const { tool: search, calls } = fixture({
    action: 'search',
    head: null,
    items: [],
    complete: true,
  });
  await search.execute(
    { action: 'search', query: '历史决定' },
    { ...scope, knowledgeBudgetBytes: 6000 },
  );
  assert.equal(calls.length, 1);
  const reads: Array<{ maxBytes?: number; referencesLimit?: number }> = [];
  const text = '\0'.repeat(8192);
  const read = createContextArchiveTool({
    async queryContextArchive(input) {
      assert.equal(input.action, 'read');
      if (input.action !== 'read') throw new Error('read expected');
      reads.push(input);
      const length = input.maxBytes!;
      return {
        action: 'read',
        head: null,
        content: text.slice(0, length),
        start: 0,
        nextStart: length,
      };
    },
  });
  const result = await read.execute(
    { action: 'read', target: 'source', id: 'source' },
    { ...scope, knowledgeBudgetBytes: 6000 },
  );
  assert.equal(result.type, 'context-archive');
  if (result.type !== 'context-archive') throw new Error('archive expected');
  assert.ok(result.content!.length >= 256);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 6000 - 512);
  assert.ok(reads.length > 1, 'JSON转义膨胀必须再次缩小，而非永久阻断小窗口');
  assert.equal((result.data as { nextStart: number }).nextStart, result.content!.length);
  const small = await read.execute(
    { action: 'read', target: 'source', id: 'source' },
    { ...scope, knowledgeBudgetBytes: 2500 },
  );
  assert.ok(Buffer.byteLength(JSON.stringify(small)) <= 2500 - 512);
  assert.equal(reads.at(-1)!.referencesLimit, 1);
});

test('归档读取在取消后不返回正文，仓储隔离错误保留可识别代码', async () => {
  const aborted = new AbortController();
  aborted.abort();
  const { tool, calls } = fixture();
  await assert.rejects(tool.execute({ action: 'list' }, { ...scope, signal: aborted.signal }));
  assert.equal(calls.length, 0);
  const during = new AbortController();
  const cancels = createContextArchiveTool({
    async queryContextArchive() {
      during.abort();
      return { action: 'read', head: null, content: '不要返回' };
    },
  });
  await assert.rejects(
    cancels.execute(
      { action: 'read', target: 'source', id: 'a' },
      { ...scope, signal: during.signal },
    ),
  );
  const denied = createContextArchiveTool({
    async queryContextArchive() {
      throw Object.assign(new Error('不可读取'), {
        detail: { code: 'context-archive-unavailable' },
      });
    },
  });
  await assert.rejects(
    denied.execute({ action: 'read', target: 'page', id: 'foreign' }, scope),
    (error: ContextArchiveError) =>
      error instanceof ContextArchiveError && error.code === 'context-archive-unavailable',
  );
});

test('归档详情按需加载，持久工具摘要不重复正文或来源列表', () => {
  const result = parseToolResult('ContextArchive', {
    type: 'context-archive',
    action: 'read',
    summary: '已读本会话材料',
    content: '秘密原文',
    data: { references: [{ id: 'source-a' }], nextStart: 500 },
  });
  assert.deepEqual(summarizeToolResult(result), {
    type: 'context-archive',
    action: 'read',
    summary: '已读本会话材料',
  });
  for (const mode of ['work', 'chat', 'learn'] as const)
    assert.equal(modeAllowsTool(mode, 'ContextArchive'), true);
  assert.equal(modeAllowsTool('group', 'ContextArchive'), false);
});
