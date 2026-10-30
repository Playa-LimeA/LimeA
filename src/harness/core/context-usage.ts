/** 本地估算只供阈值判断，不是模型真实分词。 */
export function estimateContextTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  const chinese = (text.match(/[\u3400-\u9fff]/gu) ?? []).length;
  return Math.ceil((text.length + chinese) / 3);
}
