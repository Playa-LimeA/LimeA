import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { KnowledgeAccess } from './knowledge-access.ts';
import { type knowledgeImportInputSchema } from '../../shared/contracts/tools/knowledge.ts';
import { requireKnowledge } from './knowledge-helpers.ts';
import { reply } from './knowledge-result.ts';
import type { createKnowledgeImporter } from './knowledge-import.ts';

export async function executeImport(
  store: Pick<KnowledgeStore, 'listKnowledgeManifests'>,
  importer: ReturnType<typeof createKnowledgeImporter>,
  { bound, taskFor }: Pick<KnowledgeAccess, 'bound' | 'taskFor'>,
  input: ReturnType<typeof knowledgeImportInputSchema.parse>,
  sessionId: string,
  scope: Pick<ToolScope, 'signal' | 'runId' | 'sessionId' | 'knowledgeApprovedPath'>,
) {
  await bound(input.baseId, sessionId, input.action !== 'status');
  if ('taskId' in input && input.taskId) await taskFor(input.baseId, input.taskId, scope);
  if (input.action === 'status') {
    const data = input.manifestId
      ? await importer.status({
          baseId: input.baseId,
          manifestId: input.manifestId,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: input.limit ?? 20,
        })
      : await store.listKnowledgeManifests({
          baseId: input.baseId,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          limit: input.limit ?? 20,
        });
    return reply('KnowledgeImport', input.action, '完整清单和导入状态以数据库记录为准。', data, {
      baseId: input.baseId,
    });
  }
  if (input.action === 'extract') {
    const data = await importer.extract(
      { baseId: input.baseId, manifestId: input.manifestId, entryId: input.entryId },
      scope.signal,
    );
    return reply(
      'KnowledgeImport',
      input.action,
      '已从受管原文重新提取文字，外部原路径无需存在。',
      data,
      {
        baseId: input.baseId,
      },
    );
  }
  const approvedPath = requireKnowledge(scope.knowledgeApprovedPath, '缺少本次导入路径授权');
  if (input.action === 'scan') {
    const data = await importer.scan(
      {
        baseId: input.baseId,
        approvedPath,
        operationKey: `${sessionId}:${input.operationKey}`,
        ...(input.manifestId ? { manifestId: input.manifestId } : {}),
        recursive: input.recursive,
        limit: 20,
      },
      scope.signal,
    );
    return reply(
      'KnowledgeImport',
      input.action,
      data.scanComplete
        ? '目录扫描已完成，可分批导入清单。'
        : '扫描尚未结束，使用同一 manifestId 继续 scan。',
      { ...data, manifest: { ...data.manifest, pendingDirectories: undefined } },
      { baseId: input.baseId },
    );
  }
  const data = await importer.import(
    {
      baseId: input.baseId,
      manifestId: input.manifestId,
      approvedPath,
      ...(input.entryIds ? { entryIds: input.entryIds } : {}),
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      ...(input.retryFailed !== undefined ? { retryFailed: input.retryFailed } : {}),
      limit: 10,
    },
    scope.signal,
  );
  return reply(
    'KnowledgeImport',
    input.action,
    '原文与提取结果已登记；请检查失败项，并继续剩余导入。',
    data,
    { baseId: input.baseId },
  );
}
