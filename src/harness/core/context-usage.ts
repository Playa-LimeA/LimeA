/** 本地估算只供阈值判断，不是模型真实分词。 */
export function estimateContextTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  const chinese = (text.match(/[\u3400-\u9fff]/gu) ?? []).length;
  return Math.ceil((text.length + chinese) / 3);
}

/** 留出普通回答的输出预算和窗口余量，用户阈值只决定更早触发的时机。 */
export function compactionThreshold(window: number, percent: number, maxOutputTokens = 0): number {
  return Math.max(0, Math.min((window * percent) / 100, window * 0.9 - maxOutputTokens));
}
