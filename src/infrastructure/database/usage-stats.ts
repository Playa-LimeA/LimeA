import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import type { UsageBucket, UsageStore } from '../../application/ports/usage-store.ts';

const bucketSchema = z.object({
  dayIndex: z.number().int(),
  modelId: z.string().max(256).nullable(),
  succeededRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative(),
  totalRequests: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});

/** 普通请求计入成功用量；摘要失败或取消时若有已报告用量，也计入消耗。 */
export function createUsageStatsRepositories(db: DatabaseSync): {
  [K in keyof UsageStore]: (
    ...args: Parameters<UsageStore[K]>
  ) => Awaited<ReturnType<UsageStore[K]>>;
} {
  const queryUsageBuckets = (offsetMs: number): UsageBucket[] => {
    const available =
      Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='model_attempts'").get()) &&
      db
        .prepare('PRAGMA table_info(model_attempts)')
        .all()
        .some((column) => column['name'] === 'started_at');
    if (!available) return [];
    const hasCompactions = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_attempts'").get(),
    );
    const compactionUnion = hasCompactions
      ? `UNION ALL SELECT finished_at,model_id,status,input_tokens,output_tokens,
          reasoning_tokens,cache_read_tokens,cache_write_tokens,total_tokens,1 AS is_compaction
         FROM context_compaction_attempts WHERE finished_at IS NOT NULL`
      : '';
    const rows = db
      .prepare(
        `SELECT CAST((finished_at + ?) / 86400000 AS INTEGER) AS day_index,
        model_id,
        SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END) AS succeeded_requests,
        SUM(CASE WHEN status IN ('failed','timeout') THEN 1 ELSE 0 END) AS failed_requests,
        COUNT(*) AS total_requests,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(input_tokens,0) ELSE 0 END) AS input_tokens,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(output_tokens,0) ELSE 0 END) AS output_tokens,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(reasoning_tokens,0) ELSE 0 END) AS reasoning_tokens,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(cache_read_tokens,0) ELSE 0 END) AS cache_read_tokens,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(cache_write_tokens,0) ELSE 0 END) AS cache_write_tokens,
        SUM(CASE WHEN status='succeeded' OR (is_compaction=1 AND status IN ('failed','cancelled')) THEN coalesce(total_tokens,0) ELSE 0 END) AS total_tokens
      FROM (
        SELECT finished_at,model_id,status,input_tokens,output_tokens,reasoning_tokens,
          cache_read_tokens,cache_write_tokens,total_tokens,0 AS is_compaction
        FROM model_attempts WHERE finished_at IS NOT NULL
        ${compactionUnion}
      )
      GROUP BY day_index, model_id`,
      )
      .all(Math.trunc(offsetMs) as SQLInputValue);
    return rows.map((row) =>
      bucketSchema.parse({
        dayIndex: Number(row['day_index']),
        modelId: row['model_id'] == null ? null : String(row['model_id']),
        succeededRequests: Number(row['succeeded_requests']),
        failedRequests: Number(row['failed_requests']),
        totalRequests: Number(row['total_requests']),
        inputTokens: Number(row['input_tokens']),
        outputTokens: Number(row['output_tokens']),
        reasoningTokens: Number(row['reasoning_tokens']),
        cacheReadTokens: Number(row['cache_read_tokens']),
        cacheWriteTokens: Number(row['cache_write_tokens']),
        totalTokens: Number(row['total_tokens']),
      }),
    ) as UsageBucket[];
  };
  return { queryUsageBuckets };
}
