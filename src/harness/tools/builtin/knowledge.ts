import type { ToolDefinition, ToolScope } from '../../ports/tool.ts';
import {
  knowledgeTools,
  knowledgeToolSchemas,
  knowledgeToolResultSchema,
  KnowledgeError,
  type KnowledgeToolName,
  type KnowledgeToolInput,
  type KnowledgeToolResult,
} from '../../../shared/contracts/tools/knowledge.ts';

export interface KnowledgeToolService {
  execute(
    name: KnowledgeToolName,
    input: KnowledgeToolInput,
    scope: ToolScope,
  ): Promise<KnowledgeToolResult>;
}
const descriptions: Record<KnowledgeToolName, string> = {
  KnowledgeBase:
    'List, create or select a knowledge library. Select read access for questions, write access for user-authorized curation. A newly created library is usable immediately. Use stable operationKey values when retrying.',
  KnowledgeImport:
    'Save original local text/Markdown/PDF materials into a selected knowledge library. Scan creates or advances a complete durable manifest; import processes saved manifest entries. Continue until status reports no pending entries. Original bytes survive external file deletion.',
  KnowledgeRead:
    'Read a bounded immutable source range, knowledge page, checkpoint, citation or archived receipt. Results include receipt and citation IDs plus continuation information. Reading alone does not mark material processed.',
  KnowledgeSearch:
    'Search authorized current knowledge pages, original source blocks and material notes. Results are bounded; follow the cursor when complete=false. A missing keyword match does not prove that the material lacks the information.',
  KnowledgeWritePage:
    'Stage and optionally publish a small coherent group of cited knowledge pages. Supply expectedRevision for updates after reading the old page. Human-maintained pages and conflicts remain drafts. Stable operationKey prevents duplicate retry publication.',
  KnowledgeTask:
    'Create, inspect, plan, checkpoint and resume a durable knowledge curation task. Plan fixes all source ranges. Checkpoints must refer to source ranges actually delivered to a successful model request. Finish verifies coverage and published outcomes; do not claim completion when it reports issues.',
};
export function createKnowledgeTools(service: KnowledgeToolService): ToolDefinition[] {
  return knowledgeTools.map((name) => ({
    name,
    description: descriptions[name],
    inputSchema: knowledgeToolSchemas[name],
    async execute(input, scope) {
      const parsed = knowledgeToolSchemas[name].parse(input);
      const action = 'action' in parsed ? parsed.action : '';
      const query =
        name === 'KnowledgeRead' ||
        name === 'KnowledgeSearch' ||
        ['list', 'get', 'status'].includes(action);
      const remaining = scope.knowledgeBudgetBytes ?? 98304;
      if (query && remaining < 8192)
        throw new KnowledgeError(
          'knowledge-context-budget',
          '知识工作集接近上限。整理任务请先保存已读范围的检查点；查询任务请结束本轮并在下一轮按原引用继续。',
        );
      try {
        const result = knowledgeToolResultSchema.parse({
          ...(await service.execute(name, parsed, scope)),
          ...(scope.runId ? { runId: scope.runId } : {}),
        });
        const limit = query
          ? Math.min(30000, remaining - 4096)
          : Math.min(30000, Math.max(2048, remaining));
        if (new TextEncoder().encode(JSON.stringify(result)).byteLength <= limit) return result;
        if (query)
          throw new KnowledgeError(
            'knowledge-result-budget',
            '结果超过本轮剩余预算，请减小 limit/maxBytes；本次原文读取回执已经保存，但未向模型提供正文，不计处理覆盖。',
          );
        const data =
          result.data && typeof result.data === 'object' && !Array.isArray(result.data)
            ? result.data
            : {};
        const manifest =
          data.manifest && typeof data.manifest === 'object' && !Array.isArray(data.manifest)
            ? data.manifest
            : {};
        return knowledgeToolResultSchema.parse({
          type: 'knowledge',
          tool: name,
          action: result.action,
          summary:
            '操作已记录。详细清单超过反馈预算，请用对应 status/get 接口按较小 limit 分页读取；不要据此宣称全部完成。',
          ...(result.baseId ? { baseId: result.baseId } : {}),
          ...(result.taskId ? { taskId: result.taskId } : {}),
          ...(scope.runId ? { runId: scope.runId } : {}),
          data: {
            detailsOmitted: true,
            manifestId: data.manifestId ?? manifest.manifestId ?? null,
            changeSetId: data.changeSetId ?? null,
            checkpointId: data.checkpointId ?? null,
            scanComplete: data.scanComplete ?? null,
            hasPending: data.hasPending ?? null,
            status: data.status ?? null,
          },
        });
      } catch (error) {
        if (error instanceof KnowledgeError) throw error;
        if (
          error instanceof Error &&
          'detail' in error &&
          error.detail &&
          typeof error.detail === 'object' &&
          'code' in error.detail &&
          typeof error.detail.code === 'string' &&
          error.detail.code.startsWith('knowledge-')
        )
          throw new KnowledgeError(error.detail.code, error.message);
        if (
          error instanceof Error &&
          'code' in error &&
          typeof error.code === 'string' &&
          /^(knowledge|source|manifest|pdf|extraction)-/u.test(error.code)
        )
          throw new KnowledgeError(`knowledge-${error.code}`, error.message);
        throw error;
      }
    },
  }));
}
