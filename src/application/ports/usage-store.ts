import type { FavoriteCharacterUsage } from '../../shared/contracts/usage-stats.ts';

/** 用量统计的原始聚合行；普通请求只统计成功用量。 */
export interface UsageBucket {
  /** 按调用端时区归日后的天数序号（epoch 天数）。 */
  dayIndex: number;
  modelId: string | null;
  succeededRequests: number;
  failedRequests: number;
  /** 全部已结束请求的数量，含取消、超时与中断。 */
  totalRequests: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface PluginCallBucket {
  namespace: string;
  historicalPluginId: string | null;
  calls: number;
}

export interface UsageStore {
  /** 传入调用端时区相对 UTC 的偏移毫秒数，返回全量按天、按模型的聚合行。 */
  queryUsageBuckets(offsetMs: number): Promise<UsageBucket[]>;
  queryProfileUsage(
    offsetMs: number,
    includePluginCalls?: boolean,
  ): Promise<{
    buckets: UsageBucket[];
    favoriteCharacters: FavoriteCharacterUsage[];
    pluginCalls?: PluginCallBucket[];
  }>;
}
