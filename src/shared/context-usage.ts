import type { ChatMessage } from './contracts/chat.ts';
import type { ContextBreakdown, ModelAttemptSummary } from './contracts/model-attempts.ts';

/** 本地估算只供展示与阈值判断，不是模型真实分词。 */
export function estimateContextTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  let chinese = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index);
    if (character >= 0x3400 && character <= 0x9fff) chinese++;
  }
  return Math.ceil((text.length + chinese) / 3);
}
export interface ContextUsagePoint {
  runId: string;
  modelId: string;
  input: number;
  output: number | null;
  finishedAt: number | null;
  breakdown?: ContextBreakdown;
}

/** 只取目标模型成功返回的输入用量，不把其他模型的数字当成当前基线。 */
export function findContextUsagePoint(
  runId: string,
  modelId: string,
  attempts: readonly ModelAttemptSummary[],
): ContextUsagePoint | null {
  const latest = attempts.findLast(
    (attempt) =>
      attempt.status === 'succeeded' &&
      attempt.modelId === modelId &&
      attempt.usage?.inputTokens != null,
  );
  if (latest?.usage?.inputTokens == null) return null;
  return {
    runId,
    modelId: latest.modelId,
    input: latest.usage.inputTokens,
    output: latest.usage.outputTokens,
    finishedAt: latest.finishedAt,
    ...(latest.contextBreakdown ? { breakdown: latest.contextBreakdown } : {}),
  };
}

/** 输入各项按供应商输入用量同比例校准；输出和本轮增量归入消息。 */
export function contextUsageBreakdown(base: ContextUsagePoint, used: number) {
  if (!base.breakdown) return [];
  const entries = Object.entries(base.breakdown) as [keyof ContextBreakdown, number][];
  const estimatedInput = entries.reduce((sum, [, value]) => sum + value, 0);
  if (!estimatedInput || used <= 0) return [];
  const values = entries.map(([key, value]) => ({
    key,
    value:
      (value / estimatedInput) * base.input +
      (key === 'messages'
        ? (base.output ?? 0) + Math.max(0, used - base.input - (base.output ?? 0))
        : 0),
  }));
  const total = values.reduce((sum, item) => sum + item.value, 0);
  return values
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)
    .map((item) => ({
      key: item.key,
      percentage: (item.value / total) * 100,
    }));
}

/** 只在同模型实测基线上估算新增内容；界面快照可能不包含完整工具结果。 */
export function currentContextUsage(input: {
  base: ContextUsagePoint;
  activeRunId: string | null;
  running: boolean;
  messages: readonly ChatMessage[];
}): { used: number; estimated: boolean } {
  const { base, activeRunId, running, messages } = input;
  const measured = base.input + (base.output ?? 0);
  if (!running || !activeRunId) return { used: measured, estimated: false };
  const assistant = messages.findLast(
    (message) => message.role === 'assistant' && message.runId === activeRunId,
  );
  const user = messages.findLast(
    (message) => message.role === 'user' && message.runId === activeRunId,
  );
  const currentStep = base.runId === activeRunId;
  if (currentStep && base.finishedAt === null) return { used: measured, estimated: false };
  const additions: unknown[] = [];
  if (!currentStep && user?.content) additions.push(user.content);
  if (assistant) {
    if (assistant.parts.length) {
      for (const part of assistant.parts) {
        if (currentStep && part.endedAt !== null && part.endedAt <= base.finishedAt!) continue;
        if (part.kind === 'tool')
          additions.push({ input: part.tool?.input ?? part.text, result: part.tool?.result });
        else if (part.text) additions.push(part.text);
      }
    } else if (!currentStep && assistant.content) additions.push(assistant.content);
  }
  if (currentStep && additions.length === 0) return { used: measured, estimated: false };
  return {
    used: measured + (additions.length ? estimateContextTokens(additions) : 0),
    estimated: true,
  };
}
