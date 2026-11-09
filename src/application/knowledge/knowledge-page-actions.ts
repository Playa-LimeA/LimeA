import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type {
  KnowledgeChangeSet,
  KnowledgeTask,
  KnowledgePageCandidate,
} from '../../shared/contracts/knowledge.ts';
import {
  KnowledgeError,
  type knowledgeWritePageInputSchema,
} from '../../shared/contracts/tools/knowledge.ts';
import { knowledgeId, requireKnowledge, boundedText, fingerprint } from './knowledge-helpers.ts';
import { reply } from './knowledge-result.ts';
import type { KnowledgeAccess } from './knowledge-access.ts';

type PageInput = ReturnType<typeof knowledgeWritePageInputSchema.parse>;
type PageStore = Pick<
  KnowledgeStore,
  | 'resolveKnowledgeCitation'
  | 'stageKnowledgeChangeSet'
  | 'getKnowledgeChangeSet'
  | 'publishKnowledgeChangeSet'
>;

async function stagePages(
  store: Pick<PageStore, 'resolveKnowledgeCitation' | 'stageKnowledgeChangeSet'>,
  task: KnowledgeTask,
  input: Extract<PageInput, { action: 'stage' }>,
  changeSetId: string,
) {
  const candidates: KnowledgePageCandidate[] = [];
  for (const [index, candidate] of input.candidates.entries()) {
    const citations = await Promise.all(
      candidate.citationIds.map(async (id) => {
        const value = requireKnowledge(await store.resolveKnowledgeCitation(id));
        if (value.baseId !== task.baseId) throw new KnowledgeError('knowledge-citation-invalid');
        return value;
      }),
    );
    if (!citations.length && !candidate.links.length)
      throw new KnowledgeError(
        'knowledge-evidence-required',
        '知识页需附来源引用；纯目录页需链接已有知识页',
      );
    for (const match of candidate.content.matchAll(/knowledge:([A-Za-z0-9_-]+)/gu))
      if (!candidate.citationIds.includes(match[1]!))
        throw new KnowledgeError('knowledge-citation-invalid', '正文引用未登记');
    candidates.push({
      pageId: candidate.pageId ?? knowledgeId('kp', changeSetId, String(index)),
      expectedRevision: candidate.expectedRevision ?? null,
      title: candidate.title,
      content: candidate.content,
      citations,
      links: candidate.links,
    });
  }
  return store.stageKnowledgeChangeSet({
    changeSetId,
    baseId: task.baseId,
    taskId: task.taskId,
    generation: task.generation,
    inputRevision: task.inputRevision,
    operationKey: input.operationKey,
    fingerprint: fingerprint(input),
    status: 'draft',
    candidates,
    revisionIds: [],
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

function readDraft(
  change: KnowledgeChangeSet,
  task: KnowledgeTask,
  input: Extract<PageInput, { action: 'get' }>,
  knowledgeBudgetBytes: ToolScope['knowledgeBudgetBytes'],
) {
  const candidate = requireKnowledge(
    input.pageId
      ? change.candidates.find((value) => value.pageId === input.pageId)
      : change.candidates[0],
  );
  const slice = boundedText(
    candidate.content,
    input.start ?? 0,
    Math.min(input.maxBytes ?? 8192, Math.max(256, (knowledgeBudgetBytes ?? 98304) - 4096)),
  );
  return reply(
    'KnowledgeWritePage',
    input.action,
    '已保存候选正文；status 决定其是否已正式发布。',
    {
      changeSetId: input.changeSetId,
      status: change.status,
      pageId: candidate.pageId,
      nextStart: slice.next,
      pages: change.candidates.map((value) => ({
        pageId: value.pageId,
        title: value.title,
        expectedRevision: value.expectedRevision,
      })),
      revisionIds: change.revisionIds,
      error: change.error,
    },
    { baseId: task.baseId, taskId: task.taskId, content: slice.text },
  );
}

export async function executePage(
  store: PageStore,
  taskFor: KnowledgeAccess['taskFor'],
  input: PageInput,
  scope: Pick<ToolScope, 'signal' | 'sessionId' | 'runId' | 'knowledgeBudgetBytes'>,
) {
  const task = await taskFor(input.baseId, input.taskId, scope, input.action !== 'get');
  let changeSetId: string;
  if (input.action === 'stage') {
    changeSetId = knowledgeId('kcs', task.taskId, input.operationKey);
    const staged = await stagePages(store, task, input, changeSetId);
    if (!input.publish)
      return reply(
        'KnowledgeWritePage',
        input.action,
        '候选页面已保存，尚未发布。',
        { changeSetId, status: staged.status },
        { baseId: task.baseId, taskId: task.taskId },
      );
  } else {
    changeSetId = input.changeSetId;
    const change = requireKnowledge(await store.getKnowledgeChangeSet(changeSetId));
    if (change.taskId !== task.taskId) throw new KnowledgeError('knowledge-task-scope');
    if (input.action === 'get') return readDraft(change, task, input, scope.knowledgeBudgetBytes);
  }
  scope.signal.throwIfAborted();
  const published = await store.publishKnowledgeChangeSet({ changeSetId, now: Date.now() });
  return reply(
    'KnowledgeWritePage',
    'publish',
    published.status === 'published'
      ? '知识页已正式保存。'
      : '草稿存在冲突或人工维护页，请在知识库管理中处理。',
    {
      changeSetId,
      status: published.status,
      pages: published.candidates.map((value) => ({ pageId: value.pageId, title: value.title })),
      revisionIds: published.revisionIds,
      error: published.error,
    },
    { baseId: task.baseId, taskId: task.taskId },
  );
}
