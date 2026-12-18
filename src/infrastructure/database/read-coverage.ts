import type { DatabaseSync } from 'node:sqlite';
import {
  EMPTY_TOOL_RESULT_MODEL_BUDGET,
  reduceToolResultModelView,
  type ToolResultModelBudget,
} from '../../shared/contracts/tools/model-view.ts';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';

interface ReadPageRow {
  executionId: string;
  runId: string;
  startLine: number;
  nextOffset: number | null;
  revision: string | null;
}

/**
 * 按调用顺序重放单个运行的每运行工具结果模型预算，并返回每个成功结果是否
 * 面向模型发生了截断或降级。
 */
function createRunTruncationLookup(
  db: DatabaseSync,
  sessionId: string,
): (runId: string) => Map<string, boolean> {
  const cache = new Map<string, Map<string, boolean>>();
  return (runId: string) => {
    const cached = cache.get(runId);
    if (cached) return cached;
    const rows = db
      .prepare(
        `SELECT t.execution_id AS executionId, t.name AS name, t.result_json AS resultJson,
                CASE WHEN pr.execution_id IS NOT NULL THEN 1 ELSE 0 END AS pruned
         FROM messages m
         JOIN message_parts p ON p.message_id=m.message_id AND p.tool_execution_id IS NOT NULL
         JOIN tool_executions t ON t.execution_id=p.tool_execution_id
         LEFT JOIN tool_result_model_prunes pr ON pr.execution_id=t.execution_id AND pr.session_id=?
         LEFT JOIN run_step_checkpoints cp ON cp.run_id=m.run_id AND cp.session_id=m.session_id
         WHERE m.session_id=? AND m.run_id=? AND m.role='assistant'
           AND t.status='succeeded' AND t.result_json IS NOT NULL
           AND (cp.through_part_ordinal IS NULL OR t.ordinal > cp.through_part_ordinal)
         ORDER BY m.sequence ASC, p.ordinal ASC, t.execution_id ASC`,
      )
      .all(sessionId, sessionId, runId);
    const truncated = new Map<string, boolean>();
    let budget: ToolResultModelBudget = EMPTY_TOOL_RESULT_MODEL_BUDGET;
    for (const row of rows) {
      const executionId = String(row['executionId']);
      const name = String(row['name']);
      let rawResult: unknown;
      try {
        rawResult = JSON.parse(String(row['resultJson']));
      } catch {
        // 无法解析的结果不能证明对模型完整可见，保守记为已截断。
        truncated.set(executionId, true);
        continue;
      }
      const step = reduceToolResultModelView({
        toolName: name,
        rawResult,
        executionId,
        budget,
        pruned: Number(row['pruned']) === 1,
      });
      truncated.set(executionId, step.truncated);
      budget = step.budget;
    }
    cache.set(runId, truncated);
    return truncated;
  };
}

/**
 * 评估最新 Read 页面的模型可见性，以及是否能沿连续 Read(offset) 链覆盖整个文件：
 * - `visible`：最新一页本身未被模型视图截断或预算降级；
 * - `complete`：在 `visible` 基础上，该页到达文件末尾（truncated === false），且
 *   沿连续 Read(offset) 链回溯到 startLine 为 1 的每一页共享同一文件版本、
 *   均未被截断或降级。
 */
export function readModelViewCoverage(
  db: DatabaseSync,
  input: {
    sessionId: string;
    filePath: string;
    latest: ReadResult;
    latestExecutionId: string;
    latestRunId: string;
  },
): { visible: boolean; complete: boolean } {
  const { latest } = input;
  const lookup = createRunTruncationLookup(db, input.sessionId);
  const isModelVisible = (runId: string, executionId: string): boolean => {
    if (lookup(runId).get(executionId) !== false) return false;
    const row = db
      .prepare(
        `SELECT m.sequence AS sequence, t.ordinal AS ordinal,
                MAX(COALESCE(c.through_sequence, 0), COALESCE(ah.through_sequence, 0)) AS compactedThrough,
                cp.through_part_ordinal AS checkpointThrough
         FROM message_parts p
         JOIN messages m ON m.message_id=p.message_id
         JOIN tool_executions t ON t.execution_id=p.tool_execution_id
         LEFT JOIN context_compactions c ON c.session_id=m.session_id
         LEFT JOIN context_archive_heads ah ON ah.session_id=m.session_id
         LEFT JOIN run_step_checkpoints cp ON cp.run_id=m.run_id AND cp.session_id=m.session_id
         WHERE m.session_id=? AND m.run_id=? AND t.execution_id=?
         LIMIT 1`,
      )
      .get(input.sessionId, runId, executionId);
    if (!row) return false;
    const sequence = Number(row['sequence']);
    const compactedThrough = row['compactedThrough'];
    const checkpointThrough = row['checkpointThrough'];
    if (compactedThrough !== null && sequence <= Number(compactedThrough)) return false;
    if (checkpointThrough !== null && Number(row['ordinal']) <= Number(checkpointThrough))
      return false;
    return true;
  };
  const latestVisible = isModelVisible(input.latestRunId, input.latestExecutionId);
  const revision = latest.revision;
  if (!latestVisible || !revision || latest.truncated)
    return { visible: latestVisible, complete: false };
  if (latest.startLine === 1) return { visible: true, complete: true };

  const rows = db
    .prepare(
      `SELECT t.execution_id AS executionId, m.run_id AS runId,
              json_extract(t.result_json,'$.startLine') AS startLine,
              json_extract(t.result_json,'$.nextOffset') AS nextOffset,
              json_extract(t.result_json,'$.revision') AS revision
       FROM tool_executions t
       JOIN message_parts p ON p.tool_execution_id=t.execution_id
       JOIN messages m ON m.message_id=p.message_id
       WHERE m.session_id=? AND t.name='Read' AND t.status='succeeded'
         AND json_extract(t.result_json,'$.filePath')=?
       ORDER BY m.sequence ASC, p.ordinal ASC, t.execution_id ASC`,
    )
    .all(input.sessionId, input.filePath);
  const pages: ReadPageRow[] = [];
  for (const row of rows) {
    const executionId = typeof row['executionId'] === 'string' ? row['executionId'] : null;
    const runId = typeof row['runId'] === 'string' ? row['runId'] : null;
    const startLine = typeof row['startLine'] === 'number' ? row['startLine'] : null;
    if (!executionId || !runId || startLine === null) continue;
    pages.push({
      executionId,
      runId,
      startLine,
      nextOffset: typeof row['nextOffset'] === 'number' ? row['nextOffset'] : null,
      revision: typeof row['revision'] === 'string' ? row['revision'] : null,
    });
  }
  const latestRow = pages.at(-1);
  if (!latestRow || latestRow.executionId !== input.latestExecutionId)
    return { visible: true, complete: false };
  let currentIndex = pages.length - 1;
  let neededStart = latest.startLine;
  let steps = 0;
  while (neededStart > 1) {
    if (steps++ > pages.length) return { visible: true, complete: false };
    let found = -1;
    for (let index = currentIndex - 1; index >= 0; index--) {
      const candidate = pages[index]!;
      if (candidate.revision !== revision) continue;
      if (candidate.nextOffset !== neededStart) continue;
      if (candidate.startLine >= neededStart) continue;
      if (!isModelVisible(candidate.runId, candidate.executionId)) continue;
      found = index;
      break;
    }
    if (found < 0) return { visible: true, complete: false };
    currentIndex = found;
    neededStart = pages[found]!.startLine;
  }
  return { visible: true, complete: true };
}
