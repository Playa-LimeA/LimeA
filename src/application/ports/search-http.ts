import type { ScopedSearchHttpClient } from '@limea/plugin-api';

/**
 * 为一次外部搜索创建只能访问已批准来源的网络客户端。实现负责地址解析、公网地址校验、
 * 响应体上限与取消；应用层只按搜索计划传入端点与批准的来源。
 */
export type SearchHttpFactory = (options: {
  endpoint: string;
  approvedOrigin: string;
  fullAccess?: boolean;
  signal: AbortSignal;
}) => ScopedSearchHttpClient;
