import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { KnowledgeTask, KnowledgeRange } from '../../shared/contracts/knowledge.ts';
import {
  KnowledgeError,
  type knowledgeTaskInputSchema,
} from '../../shared/contracts/tools/knowledge.ts';
import { boundedText, fingerprint } from './knowledge-helpers.ts';
import { reply, taskSummary } from './knowledge-result.ts';

type TaskInput = ReturnType<typeof knowledgeTaskInputSchema.parse>;
type TaskQuery = Extract<TaskInput, { action: 'get' }>;

export async function listTasks(
  store: Pick<KnowledgeStore, 'listKnowledgeTasks'>,
  sessionId: string,
  input: Extract<TaskInput, { action: 'list' }>,
) {
  const result = await store.listKnowledgeTasks({
    baseId: input.baseId,
    ...(input.cursor ? { cursor: input.cursor } : {}),
    limit: input.limit ?? 10,
  });
  return reply(
    'KnowledgeTask',
    input.action,
    '整理任务概要；详情和待处理范围可继续读取。',
    {
      ...result,
      items: result.items.filter((task) => task.sessionId === sessionId).map(taskSummary),
    },
    { baseId: input.baseId },
  );
}

function missingRanges(range: KnowledgeRange, covered: KnowledgeRange[]): KnowledgeRange[] {
  let start = range.start;
  const remaining: KnowledgeRange[] = [];
  for (const part of covered
    .filter(
      (value) =>
        value.blockId === range.blockId &&
        value.extractionId === range.extractionId &&
        value.versionId === range.versionId,
    )
    .sort((a, b) => a.start - b.start)) {
    if (part.start > start)
      remaining.push({ ...range, start, end: Math.min(part.start, range.end) });
    start = Math.max(start, part.end);
    if (start >= range.end) break;
  }
  if (start < range.end) remaining.push({ ...range, start });
  return remaining;
}

async function readRanges(
  store: Pick<KnowledgeStore, 'listKnowledgeCheckpoints'>,
  task: KnowledgeTask,
  input: TaskQuery,
  signal: AbortSignal,
) {
  const covered: KnowledgeRange[] = [];
  const pointIds: string[] = [];
  let pointCursor: string | undefined;
  do {
    signal.throwIfAborted();
    const points = await store.listKnowledgeCheckpoints({
      taskId: task.taskId,
      ...(pointCursor ? { cursor: pointCursor } : {}),
      limit: 100,
    });
    for (const point of points.items)
      if (point.inputRevision === task.inputRevision) {
        covered.push(...point.ranges);
        pointIds.push(point.checkpointId);
      }
    pointCursor = points.nextCursor ?? undefined;
  } while (pointCursor);
  const items = input.pendingOnly
    ? task.ranges.flatMap((range) => missingRanges(range, covered))
    : task.ranges.map((range) => ({
        ...range,
        covered: missingRanges(range, covered).length === 0,
      }));
  const revision = fingerprint([task.taskId, task.inputRevision, input.pendingOnly, pointIds]);
  const [position, cursorRevision] = (input.cursor ?? '0').split(':');
  const offset = Number(position);
  if (!Number.isSafeInteger(offset) || offset < 0 || (input.cursor && cursorRevision !== revision))
    throw new KnowledgeError(
      'knowledge-cursor-invalid',
      '处理范围发生变化，请从首页重新查询待处理范围',
    );
  const limit = input.limit ?? 20;
  const ranges = items.slice(offset, offset + limit);
  return reply(
    'KnowledgeTask',
    input.action,
    '任务负责范围分页，已处理状态以检查点为准。',
    {
      taskId: task.taskId,
      items: ranges,
      nextCursor:
        offset + ranges.length < items.length ? `${offset + ranges.length}:${revision}` : null,
    },
    { baseId: task.baseId, taskId: task.taskId },
  );
}

export async function getTask(
  store: Pick<KnowledgeStore, 'listKnowledgeCheckpoints' | 'listKnowledgeChangeSets'>,
  task: KnowledgeTask,
  input: TaskQuery,
  signal: AbortSignal,
) {
  if (input.section === 'changes') {
    const page = await store.listKnowledgeChangeSets({
      taskId: task.taskId,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      limit: input.limit ?? 10,
    });
    return reply(
      'KnowledgeTask',
      input.action,
      '变更组分页；通过 KnowledgeWritePage get 回查草稿正文。',
      {
        ...page,
        items: page.items.map((value) => ({
          changeSetId: value.changeSetId,
          status: value.status,
          revisionIds: value.revisionIds,
          error: value.error,
          pageIds: value.candidates.map((candidate) => candidate.pageId),
        })),
      },
      { baseId: task.baseId, taskId: task.taskId },
    );
  }
  if (input.section === 'ranges') return readRanges(store, task, input, signal);
  const checkpoints = await store.listKnowledgeCheckpoints({
    taskId: task.taskId,
    ...(input.cursor ? { cursor: input.cursor } : {}),
    limit: input.limit ?? 10,
  });
  const changes = await store.listKnowledgeChangeSets({ taskId: task.taskId, limit: 10 });
  return reply(
    'KnowledgeTask',
    input.action,
    '任务与已保存成果；读取 checkpoint 可查看材料笔记。',
    {
      task: taskSummary(task),
      checkpoints: {
        ...checkpoints,
        items: checkpoints.items.map((point) => ({
          checkpointId: point.checkpointId,
          note: boundedText(point.note, 0, 512).text,
          rangeCount: point.ranges.length,
          pageIds: point.pageIds,
        })),
      },
      changes: changes.items.map((change) => ({
        changeSetId: change.changeSetId,
        status: change.status,
        revisionIds: change.revisionIds,
        error: change.error,
      })),
      plannedRanges: task.ranges.slice(0, 20),
      rangeCount: task.ranges.length,
    },
    { baseId: input.baseId, taskId: task.taskId },
  );
}
