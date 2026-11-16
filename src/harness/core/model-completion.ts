import type { ModelFailureCode } from '../ports/model-driver.ts';

/** 只依据协议事实与本步骤输出判断，不猜测自然语言是否“像完成了”。 */
export function modelCompletionFailure(input: {
  finishReason?: string | undefined;
  hasText: boolean;
  hasToolCalls: boolean;
  allowEmpty?: boolean;
}): ModelFailureCode | undefined {
  if (input.finishReason === 'length') return 'model-output-limit';
  if (input.finishReason === 'content-filter') return 'model-output-blocked';
  if (
    input.finishReason === 'error' ||
    input.finishReason === 'other' ||
    input.finishReason === 'interrupted'
  )
    return 'invalid-response';
  if (!input.allowEmpty && !input.hasText && !input.hasToolCalls) return 'model-empty-response';
  return undefined;
}
