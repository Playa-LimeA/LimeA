import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { KnowledgeTask } from '../../shared/contracts/knowledge.ts';
import {
  KnowledgeError,
  type knowledgeTaskInputSchema,
} from '../../shared/contracts/tools/knowledge.ts';
import { reply, taskSummary } from './knowledge-result.ts';
import { knowledgeId, requireKnowledge, citationFor, fingerprint } from './knowledge-helpers.ts';
import type { KnowledgeAccess } from './knowledge-access.ts';
import { listTasks, getTask } from './knowledge-task-query.ts';
import { collectTaskPlan } from './knowledge-task-plan.ts';

type TaskInput = ReturnType<typeof knowledgeTaskInputSchema.parse>;
type TaskStore = Pick<
  KnowledgeStore,
  | 'listKnowledgeTasks'
  | 'listKnowledgeChangeSets'
  | 'listKnowledgeCheckpoints'
  | 'getKnowledgeTask'
  | 'createKnowledgeTask'
  | 'updateKnowledgeTask'
  | 'finishKnowledgeTask'
  | 'saveKnowledgeCheckpoint'
  | 'getKnowledgeTextBlock'
  | 'getKnowledgeSourceVersion'
  | 'getKnowledgeManifest'
  | 'listKnowledgeManifestEntries'
  | 'listKnowledgeExtractions'
  | 'listKnowledgeTextBlocks'
> &
  Pick<ConversationStore, 'getRun'>;

async function createTask(
  store: Pick<KnowledgeStore, 'getKnowledgeTask' | 'createKnowledgeTask'>,
  input: Extract<TaskInput, { action: 'create' }>,
  sessionId: string,
  runId: ToolScope['runId'],
) {
  const taskId = knowledgeId('kt', sessionId, input.baseId, input.operationKey);
  const previous = await store.getKnowledgeTask(taskId);
  if (previous && previous.goal !== input.goal)
    throw new KnowledgeError('knowledge-operation-conflict');
  const task =
    previous ??
    (await store.createKnowledgeTask({
      taskId,
      baseId: input.baseId,
      sessionId,
      goal: input.goal,
      status: 'active',
      generation: 1,
      inputRevision: 1,
      ruleVersion: 'knowledge-v1',
      manifestIds: [],
      versionIds: [],
      ranges: [],
      exclusions: [],
      runIds: [requireKnowledge(runId)],
      issues: ['尚未规划素材范围'],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));
  return reply(
    'KnowledgeTask',
    input.action,
    '任务已保存；导入后调用 plan 固定负责范围。',
    taskSummary(task),
    { baseId: input.baseId, taskId },
  );
}

async function resumeTask(
  store: Pick<KnowledgeStore, 'updateKnowledgeTask'> & Pick<ConversationStore, 'getRun'>,
  task: KnowledgeTask,
  runId: ToolScope['runId'],
) {
  if (['completed', 'partial', 'cancelled'].includes(task.status))
    throw new KnowledgeError(
      'knowledge-task-terminal',
      '已完成、部分完成或取消的任务不能继续；请明确创建新的整理任务',
    );
  const lastRun = task.runIds.at(-1);
  if (lastRun && lastRun !== runId && (await store.getRun(lastRun))?.status === 'running')
    throw new KnowledgeError('knowledge-task-busy', '此任务仍在另一个运行中');
  const updated = await store.updateKnowledgeTask({
    task: {
      ...task,
      status: 'active',
      generation:
        task.status === 'active' && task.runIds.at(-1) === runId
          ? task.generation
          : task.generation + 1,
      runIds: [...new Set([...task.runIds, requireKnowledge(runId)])],
      updatedAt: Date.now(),
    },
    expectedGeneration: task.generation,
    expectedInputRevision: task.inputRevision,
  });
  return reply(
    'KnowledgeTask',
    'resume',
    '已恢复本次任务；先核对已保存检查点与未决变更。',
    taskSummary(updated),
    { baseId: task.baseId, taskId: task.taskId },
  );
}

async function pauseTask(store: Pick<KnowledgeStore, 'updateKnowledgeTask'>, task: KnowledgeTask) {
  const updated = await store.updateKnowledgeTask({
    task: { ...task, status: 'paused', updatedAt: Date.now() },
    expectedGeneration: task.generation,
    expectedInputRevision: task.inputRevision,
  });
  return reply(
    'KnowledgeTask',
    'pause',
    '已保存暂停状态，后续写入需 resume。',
    taskSummary(updated),
    { taskId: task.taskId, baseId: task.baseId },
  );
}

async function finishTask(store: Pick<KnowledgeStore, 'finishKnowledgeTask'>, task: KnowledgeTask) {
  const result = await store.finishKnowledgeTask({
    taskId: task.taskId,
    generation: task.generation,
    now: Date.now(),
  });
  return reply(
    'KnowledgeTask',
    'finish',
    result.task.status === 'completed'
      ? '本次明确范围已完成。'
      : '仍有未覆盖范围或待处理事项，不能宣称全文完成。',
    {
      task: taskSummary(result.task),
      issues: result.issues.slice(0, 30),
      uncovered: result.uncovered.slice(0, 20),
      uncoveredCount: result.uncovered.length,
    },
    { baseId: task.baseId, taskId: task.taskId },
  );
}

async function planTask(
  store: Pick<KnowledgeStore, 'updateKnowledgeTask'> & Parameters<typeof collectTaskPlan>[0],
  task: KnowledgeTask,
  input: Extract<TaskInput, { action: 'plan' }>,
  signal: AbortSignal,
) {
  const { ranges, usableVersions, issues } = await collectTaskPlan(store, task, input, signal);
  signal.throwIfAborted();
  const updated = await store.updateKnowledgeTask({
    task: {
      ...task,
      inputRevision: task.inputRevision + 1,
      manifestIds: input.manifestIds,
      versionIds: usableVersions,
      ranges,
      exclusions: issues,
      issues,
      updatedAt: Date.now(),
    },
    expectedGeneration: task.generation,
    expectedInputRevision: task.inputRevision,
  });
  return reply(
    'KnowledgeTask',
    input.action,
    '已固定全部可提取范围；使用 KnowledgeRead 逐块阅读并保存检查点。',
    { task: taskSummary(updated), ranges: ranges.slice(0, 20) },
    { baseId: task.baseId, taskId: task.taskId },
  );
}

async function saveCheckpoint(
  store: Pick<
    KnowledgeStore,
    'getKnowledgeTextBlock' | 'getKnowledgeSourceVersion' | 'saveKnowledgeCheckpoint'
  >,
  task: KnowledgeTask,
  input: Extract<TaskInput, { action: 'checkpoint' }>,
) {
  const ranges = input.ranges;
  const citations = await Promise.all(
    ranges
      .filter((range) => range.end > range.start)
      .map((range) => citationFor(store, task.baseId, range)),
  );
  const checkpoint = await store.saveKnowledgeCheckpoint({
    checkpointId: knowledgeId('kcp', task.taskId, input.operationKey),
    taskId: task.taskId,
    baseId: task.baseId,
    generation: task.generation,
    inputRevision: task.inputRevision,
    operationKey: input.operationKey,
    fingerprint: fingerprint(input),
    note: input.note,
    ranges,
    receiptIds: input.receiptIds,
    parentCheckpointIds: input.parentCheckpointIds,
    citations,
    pageIds: input.pageIds,
    noNewContentReason: input.noNewContentReason ?? null,
    createdAt: Date.now(),
  });
  return reply(
    'KnowledgeTask',
    input.action,
    '本批材料笔记与证据已保存，可以继续下一批。',
    {
      checkpointId: checkpoint.checkpointId,
      rangeCount: checkpoint.ranges.length,
      citationIds: checkpoint.citations.map((item) => item.citationId),
    },
    { baseId: task.baseId, taskId: task.taskId },
  );
}

export async function executeTask(
  store: TaskStore,
  { bound, taskFor }: Pick<KnowledgeAccess, 'bound' | 'taskFor'>,
  input: TaskInput,
  sessionId: string,
  scope: Pick<ToolScope, 'sessionId' | 'runId' | 'signal'>,
) {
  await bound(input.baseId, sessionId, !['list', 'get'].includes(input.action));
  if (input.action === 'list') return listTasks(store, sessionId, input);
  if (input.action === 'create') return createTask(store, input, sessionId, scope.runId);
  const task = await taskFor(
    input.baseId,
    input.taskId,
    scope,
    !['get', 'resume'].includes(input.action),
  );
  if (input.action === 'get') return getTask(store, task, input, scope.signal);
  if (input.action === 'resume') return resumeTask(store, task, scope.runId);
  if (input.action === 'pause') return pauseTask(store, task);
  if (input.action === 'finish') return finishTask(store, task);
  if (input.action === 'plan') return planTask(store, task, input, scope.signal);
  return saveCheckpoint(store, task, input);
}
