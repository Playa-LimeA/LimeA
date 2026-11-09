import type { KnowledgeTask } from '../../shared/contracts/knowledge.ts';
import {
  type KnowledgeToolName,
  type KnowledgeToolResult,
} from '../../shared/contracts/tools/knowledge.ts';
import { boundedText, jsonData } from './knowledge-helpers.ts';

export function reply(
  tool: KnowledgeToolName,
  action: string,
  summary: string,
  data?: unknown,
  rest: Partial<KnowledgeToolResult> = {},
): KnowledgeToolResult {
  return {
    type: 'knowledge',
    tool,
    action,
    summary,
    ...(data === undefined ? {} : { data: jsonData(data) }),
    ...rest,
  };
}
export function taskSummary(task: KnowledgeTask) {
  const { ranges, runIds, versionIds, manifestIds, ...summary } = task;
  return {
    ...summary,
    exclusions: summary.exclusions.slice(0, 10).map((value) => boundedText(value, 0, 256).text),
    issues: summary.issues.slice(0, 10).map((value) => boundedText(value, 0, 256).text),
    issueCount: summary.issues.length,
    rangeCount: ranges.length,
    sourceCount: versionIds.length,
    manifestCount: manifestIds.length,
    currentRunId: runIds.at(-1) ?? null,
  };
}
