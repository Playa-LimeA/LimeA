import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { randomUUID } from 'node:crypto';
import type {
  KnowledgeRetrievalReceipt,
  KnowledgeRange,
  KnowledgeCitation,
} from '../../shared/contracts/knowledge.ts';
import {
  type knowledgeReadInputSchema,
  type KnowledgeToolResult,
  KnowledgeError,
} from '../../shared/contracts/tools/knowledge.ts';
import { boundedText, citationFor, requireKnowledge } from './knowledge-helpers.ts';
import { reply } from './knowledge-result.ts';
import { runVisibleToSession } from '../conversations/branch-access.ts';
import type { KnowledgeAccess } from './knowledge-access.ts';

type ReadStore = Pick<
  KnowledgeStore,
  | 'saveKnowledgeReceipt'
  | 'getKnowledgeSourceVersion'
  | 'getKnowledgeExtraction'
  | 'listKnowledgeExtractions'
  | 'listKnowledgeTextBlocks'
  | 'getKnowledgeTextBlock'
  | 'getKnowledgePage'
  | 'getKnowledgeCheckpoint'
  | 'resolveKnowledgeCitation'
  | 'getKnowledgeReceipt'
> &
  Pick<ConversationStore, 'getRun' | 'getToolExecution'> &
  Partial<Pick<ConversationStore, 'canSessionReadRun'>>;
type ReadScope = Pick<ToolScope, 'sessionId' | 'runId' | 'knowledgeBudgetBytes'>;

async function receipt(
  store: Pick<KnowledgeStore, 'saveKnowledgeReceipt'>,
  scope: ReadScope,
  value: Omit<KnowledgeRetrievalReceipt, 'receiptId' | 'sessionId' | 'runId' | 'createdAt'>,
) {
  return store.saveKnowledgeReceipt({
    ...value,
    receiptId: randomUUID(),
    sessionId: requireKnowledge(scope.sessionId),
    runId: scope.runId ?? null,
    createdAt: Date.now(),
  });
}
export async function readKnowledge(
  store: ReadStore,
  { bound, taskFor }: Pick<KnowledgeAccess, 'bound' | 'taskFor'>,
  input: ReturnType<typeof knowledgeReadInputSchema.parse>,
  scope: ReadScope,
): Promise<KnowledgeToolResult> {
  await bound(input.baseId, requireKnowledge(scope.sessionId));
  if ('taskId' in input && input.taskId) await taskFor(input.baseId, input.taskId, scope, false);
  const maxBytes = Math.min(
    input.maxBytes ?? 8192,
    Math.max(0, (scope.knowledgeBudgetBytes ?? 98304) - 4096),
  );
  if (maxBytes < 256)
    throw new KnowledgeError(
      'knowledge-context-budget',
      '当前知识工作集已满，请先保存已读范围的检查点；普通问答可结束本轮后继续。',
    );
  if (input.target === 'operation') {
    const execution = requireKnowledge(await store.getToolExecution(input.executionId));
    const owner = requireKnowledge(await store.getRun(execution.runId));
    const savedInput = execution.input as Record<string, unknown> | undefined;
    if (
      !(await runVisibleToSession(store, owner, scope.sessionId ?? '')) ||
      !execution.name.startsWith('Knowledge') ||
      savedInput?.baseId !== input.baseId
    )
      throw new KnowledgeError('knowledge-access-denied');
    const snapshot = JSON.stringify({
      executionId: execution.executionId,
      name: execution.name,
      status: execution.status,
      input: execution.input,
      result: execution.result,
      errorCode: execution.errorCode,
      errorMessage: execution.errorMessage,
    });
    const slice = boundedText(snapshot, input.start ?? 0, maxBytes);
    return reply(
      'KnowledgeRead',
      'operation',
      '原始执行记录；失败或未知不证明没有副作用，重试前核对业务回执。',
      { executionId: execution.executionId, status: execution.status, nextStart: slice.next },
      { baseId: input.baseId, content: slice.text },
    );
  }
  let body: string;
  let ranges: KnowledgeRange[] = [];
  let citations: KnowledgeCitation[] = [];
  let kind: KnowledgeRetrievalReceipt['kind'] = 'source';
  let pageId: string | null = null;
  let revisionId: string | null = null;
  let checkpointId: string | null = null;
  let pageRange: KnowledgeRetrievalReceipt['pageRange'];
  let data: Record<string, unknown>;
  if (input.target === 'source') {
    const version = requireKnowledge(await store.getKnowledgeSourceVersion(input.versionId));
    if (version.baseId !== input.baseId || version.status !== 'sealed')
      throw new KnowledgeError('knowledge-source-invalid');
    const extraction = input.extractionId
      ? requireKnowledge(await store.getKnowledgeExtraction(input.extractionId))
      : requireKnowledge(
          (await store.listKnowledgeExtractions(version.versionId)).find((value) => value.current),
        );
    if (extraction.versionId !== version.versionId)
      throw new KnowledgeError('knowledge-extraction-invalid');
    const listed = input.blockId
      ? null
      : await store.listKnowledgeTextBlocks({
          extractionId: extraction.extractionId,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: 1,
        });
    const block = input.blockId
      ? requireKnowledge(await store.getKnowledgeTextBlock(input.blockId))
      : requireKnowledge(listed?.items[0], '此范围没有文本块');
    if (block.extractionId !== extraction.extractionId)
      throw new KnowledgeError('knowledge-block-invalid');
    const slice = boundedText(block.text, input.start ?? 0, maxBytes);
    const following =
      slice.next === null && input.blockId
        ? await store.listKnowledgeTextBlocks({
            extractionId: extraction.extractionId,
            cursor: block.blockId,
            limit: 1,
          })
        : null;
    body = slice.text;
    if (slice.end > (input.start ?? 0)) {
      const range = {
        versionId: version.versionId,
        extractionId: extraction.extractionId,
        blockId: block.blockId,
        start: input.start ?? 0,
        end: slice.end,
      };
      ranges = [range];
      citations = [await citationFor(store, input.baseId, range)];
    }
    data = {
      versionId: version.versionId,
      extractionId: extraction.extractionId,
      blockId: block.blockId,
      range: ranges[0] ?? null,
      page: block.page,
      startLine: block.startLine,
      status: block.status,
      limitations: extraction.limitations,
      next:
        slice.next !== null
          ? { blockId: block.blockId, start: slice.next }
          : listed?.nextCursor
            ? { cursor: listed.nextCursor }
            : following?.items.length
              ? { cursor: block.blockId }
              : null,
    };
  } else if (input.target === 'page') {
    const page = requireKnowledge(
      await store.getKnowledgePage({
        pageId: input.pageId,
        ...(input.revisionId ? { revisionId: input.revisionId } : {}),
      }),
    );
    if (page.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
    const slice = boundedText(page.content, input.start ?? 0, maxBytes);
    body = slice.text;
    citations = page.citations;
    kind = 'page';
    pageId = page.pageId;
    revisionId = page.revisionId;
    pageRange = { start: input.start ?? 0, end: slice.end, totalLength: page.content.length };
    data = {
      pageId,
      revisionId,
      title: page.title,
      start: input.start ?? 0,
      end: slice.end,
      totalLength: page.content.length,
      nextStart: slice.next,
      author: page.author,
      evidence: 'knowledge-page-not-original-recheck',
    };
  } else if (input.target === 'checkpoint') {
    const point = requireKnowledge(await store.getKnowledgeCheckpoint(input.checkpointId));
    if (point.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
    const slice = boundedText(point.note, input.start ?? 0, maxBytes);
    body = slice.text;
    citations = point.citations;
    kind = 'checkpoint';
    checkpointId = point.checkpointId;
    data = {
      checkpointId,
      nextStart: slice.next,
      evidence: 'saved-material-note-not-original-recheck',
    };
  } else if (input.target === 'citation') {
    const citation = requireKnowledge(await store.resolveKnowledgeCitation(input.citationId));
    if (citation.baseId !== input.baseId) throw new KnowledgeError('knowledge-access-denied');
    const slice = boundedText(citation.quote, 0, maxBytes);
    const range = {
      versionId: citation.versionId,
      extractionId: citation.extractionId,
      blockId: citation.blockId,
      start: citation.start,
      end: citation.start + slice.end,
    };
    body = slice.text;
    ranges = [range];
    citations = [await citationFor(store, input.baseId, range)];
    data = {
      range,
      next:
        slice.next === null
          ? null
          : {
              target: 'source',
              versionId: range.versionId,
              blockId: range.blockId,
              start: range.end,
            },
    };
  } else {
    const previous = requireKnowledge(await store.getKnowledgeReceipt(input.receiptId));
    if (previous.baseId !== input.baseId || previous.sessionId !== scope.sessionId)
      throw new KnowledgeError('knowledge-access-denied');
    const slice = boundedText(previous.content, input.start ?? 0, maxBytes);
    body = slice.text;
    kind = previous.kind;
    pageId = previous.pageId;
    revisionId = previous.revisionId;
    checkpointId = previous.checkpointId;
    if (previous.pageRange)
      pageRange = {
        start: previous.pageRange.start + (input.start ?? 0),
        end: previous.pageRange.start + slice.end,
        totalLength: previous.pageRange.totalLength,
      };
    if (previous.kind === 'source' && previous.ranges.length === 1) {
      const range = previous.ranges[0]!;
      ranges = [
        { ...range, start: range.start + (input.start ?? 0), end: range.start + slice.end },
      ];
      if (body) citations = [await citationFor(store, input.baseId, ranges[0]!)];
    } else citations = previous.citations;
    data = {
      originalReceiptId: previous.receiptId,
      nextStart: slice.next,
      start: input.start ?? 0,
      end: slice.end,
      totalLength: previous.content.length,
    };
  }
  const saved = await receipt(store, scope, {
    baseId: input.baseId,
    taskId: input.taskId ?? null,
    kind,
    ranges,
    pageId,
    revisionId,
    checkpointId,
    ...(pageRange ? { pageRange } : {}),
    content: body,
    citations,
  });
  return reply(
    'KnowledgeRead',
    input.target,
    '已返回指定版本的有界内容；需要更多内容时使用继续位置。',
    data,
    {
      baseId: input.baseId,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      content: body,
      receiptId: saved.receiptId,
      citationIds: citations.map((value) => value.citationId).slice(0, 100),
    },
  );
}
