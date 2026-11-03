/** 只决定请求预算；解析、分词估算与协议编码仍复用现有模型适配层。 */
export function outputCeiling(...limits: (number | null | undefined)[]): number | undefined {
  const values = limits.filter(
    (value): value is number => value != null && Number.isSafeInteger(value) && value > 0,
  );
  return values.length ? Math.min(...values) : undefined;
}

/** 最大输出是可用上限，不代表压缩时要预留同样大的空间。 */
export function outputReserve(
  limit: number | undefined,
  contextWindow: number | undefined,
): number {
  return contextWindow ? Math.min(limit ?? contextWindow, Math.floor(contextWindow * 0.1)) : 0;
}

export function requestOutputBudget(input: {
  limit: number | undefined;
  contextWindow: number | undefined;
  estimatedInput: number;
}): number | undefined {
  if (!input.contextWindow) return input.limit;
  // 估算不是真实分词，尤其工具定义可能被高估。保留一小段输出空间，
  // 不仅凭估算拒绝请求或压到 1 token；服务端仍是最终容量裁决方。
  const remaining = Math.max(
    1,
    outputReserve(input.limit, input.contextWindow),
    Math.floor(input.contextWindow * 0.95) - input.estimatedInput,
  );
  return Math.min(input.limit ?? remaining, remaining);
}
