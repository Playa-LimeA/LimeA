import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { KnowledgeBase } from '../../shared/contracts/knowledge.ts';
import { KnowledgeError } from '../../shared/contracts/tools/knowledge.ts';
import { requireKnowledge } from './knowledge-helpers.ts';

export type KnowledgeAccess = ReturnType<typeof createKnowledgeAccess>;

export function createKnowledgeAccess(
  store: Pick<KnowledgeStore, 'getKnowledgeBase' | 'getKnowledgeBinding' | 'getKnowledgeTask'>,
) {
  async function baseFor(baseId: string, includeDisabled = false): Promise<KnowledgeBase> {
    const base = requireKnowledge(await store.getKnowledgeBase(baseId), '知识库不存在');
    if (base.status === 'deleting' || (!includeDisabled && base.status !== 'active'))
      throw new KnowledgeError('knowledge-base-disabled', '知识库已停用或正在删除');
    return base;
  }
  async function bound(baseId: string, sessionId: string, write = false) {
    const base = await baseFor(baseId);
    const binding = await store.getKnowledgeBinding({ baseId, sessionId });
    if (!binding || binding.revoked || (write && binding.access !== 'write'))
      throw new KnowledgeError(
        'knowledge-access-denied',
        '请先通过 KnowledgeBase select 为当前会话选择并授权该知识库',
      );
    return base;
  }
  async function taskFor(
    baseId: string,
    taskId: string,
    scope: Pick<ToolScope, 'sessionId' | 'runId'>,
    write = true,
  ) {
    await bound(baseId, requireKnowledge(scope.sessionId), write);
    const task = requireKnowledge(await store.getKnowledgeTask(taskId), '整理任务不存在');
    if (task.baseId !== baseId || task.sessionId !== scope.sessionId)
      throw new KnowledgeError('knowledge-task-scope', '任务不属于当前会话和知识库');
    if (write && (task.status !== 'active' || task.runIds.at(-1) !== scope.runId))
      throw new KnowledgeError('knowledge-task-paused', '任务未在当前运行激活，请先读取并 resume');
    return task;
  }
  return { baseFor, bound, taskFor };
}
