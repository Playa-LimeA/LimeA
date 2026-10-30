export { estimateContextTokens } from '../../shared/context-usage.ts';

/** 留出普通回答的输出预算和窗口余量，用户阈值只决定更早触发的时机。 */
export function compactionThreshold(window: number, percent: number, maxOutputTokens = 0): number {
  return Math.max(0, Math.min((window * percent) / 100, window * 0.9 - maxOutputTokens));
}
