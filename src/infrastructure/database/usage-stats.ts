import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import type {
  PluginCallBucket,
  UsageBucket,
  UsageStore,
} from '../../application/ports/usage-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import {
  favoriteCharacterUsageSchema,
  type FavoriteCharacterUsage,
} from '../../shared/contracts/usage-stats.ts';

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
  function usageAttempts(): string | null {
    if (
      !db
        .prepare('PRAGMA table_info(model_attempts)')
        .all()
        .some((column) => column['name'] === 'started_at')
    )
      return null;
    const columns =
      'run_id,finished_at,model_id,status,input_tokens,output_tokens,reasoning_tokens,cache_read_tokens,cache_write_tokens,total_tokens';
    const modelAttempts = `SELECT ${columns},status='succeeded' AS counted FROM model_attempts WHERE finished_at IS NOT NULL`;
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_attempts'").get())
      return modelAttempts;
    return `${modelAttempts} UNION ALL
      SELECT ${columns},status IN ('succeeded','failed','cancelled') AS counted
      FROM context_compaction_attempts WHERE finished_at IS NOT NULL`;
  }

  const readBuckets = (offsetMs: number, attempts: string | null): UsageBucket[] => {
    if (!attempts) return [];
    const rows = db
      .prepare(
        `SELECT CAST((finished_at + ?) / 86400000 AS INTEGER) AS day_index,
        model_id,
        SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END) AS succeeded_requests,
        SUM(CASE WHEN status IN ('failed','timeout') THEN 1 ELSE 0 END) AS failed_requests,
        COUNT(*) AS total_requests,
        SUM(CASE WHEN counted THEN coalesce(input_tokens,0) ELSE 0 END) AS input_tokens,
        SUM(CASE WHEN counted THEN coalesce(output_tokens,0) ELSE 0 END) AS output_tokens,
        SUM(CASE WHEN counted THEN coalesce(reasoning_tokens,0) ELSE 0 END) AS reasoning_tokens,
        SUM(CASE WHEN counted THEN coalesce(cache_read_tokens,0) ELSE 0 END) AS cache_read_tokens,
        SUM(CASE WHEN counted THEN coalesce(cache_write_tokens,0) ELSE 0 END) AS cache_write_tokens,
        SUM(CASE WHEN counted THEN coalesce(total_tokens,0) ELSE 0 END) AS total_tokens
      FROM (${attempts})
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

  function readFavoriteCharacters(attempts: string | null): FavoriteCharacterUsage[] {
    if (!attempts || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='run_characters'").get())
      return [];
    // 用运行时绑定的角色归属历史。取前四后才读最新修订，删除的角色仍保留其用量。
    const rows = db
      .prepare(
        `
      WITH per_run AS (
        SELECT run_id, SUM(total_tokens) AS tokens FROM (${attempts})
        WHERE counted AND total_tokens > 0 GROUP BY run_id
      ), ranked AS (
        SELECT json_extract(c.snapshot,'$.characterId') AS character_id, SUM(p.tokens) AS total_tokens
        FROM per_run p JOIN run_characters c USING(run_id)
        WHERE json_extract(c.snapshot,'$.characterId') NOT IN (?, '')
        GROUP BY character_id ORDER BY total_tokens DESC, character_id LIMIT 4
      )
      SELECT r.character_id, r.total_tokens, json_extract(v.summary,'$.name') AS name,
             json_extract(v.summary,'$.work') AS work, json_extract(v.summary,'$.avatar') AS avatar
      FROM ranked r LEFT JOIN character_library l USING(character_id)
      LEFT JOIN character_revisions v ON v.character_id=r.character_id AND v.revision=l.latest_revision
      ORDER BY r.total_tokens DESC, r.character_id`,
      )
      .all(BLANK_CHARACTER_ID);
    return rows.map((row) =>
      favoriteCharacterUsageSchema.parse({
        characterId: row['character_id'],
        totalTokens: row['total_tokens'],
        name: row['name'],
        work: row['work'] == null ? null : JSON.parse(String(row['work'])),
        avatar: row['avatar'] == null ? null : JSON.parse(String(row['avatar'])),
      }),
    );
  }

  function readPluginCalls(): PluginCallBucket[] {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='tool_executions'").get()) return [];
    // 认领才写入 started_at。同一插件的所有工具共享 plugin_<16 位命名空间>_ 前缀。
    const rows = db
      .prepare(
        `
      SELECT substr(name, 8, 16) AS namespace, COUNT(*) AS calls,
             MAX(json_extract(result_json, '$.pluginId')) AS historical_plugin_id
      FROM tool_executions
      WHERE started_at IS NOT NULL AND name GLOB 'plugin_*'
      GROUP BY namespace ORDER BY calls DESC, namespace
    `,
      )
      .all();
    return rows.map((row) => ({
      namespace: String(row['namespace']),
      calls: Number(row['calls']),
      historicalPluginId:
        row['historical_plugin_id'] == null ? null : String(row['historical_plugin_id']),
    }));
  }

  return {
    queryUsageBuckets: (offsetMs) => readBuckets(offsetMs, usageAttempts()),
    queryProfileUsage(offsetMs, includePluginCalls) {
      const attempts = usageAttempts();
      return {
        buckets: readBuckets(offsetMs, attempts),
        favoriteCharacters: readFavoriteCharacters(attempts),
        ...(includePluginCalls && { pluginCalls: readPluginCalls() }),
      };
    },
  };
}
