import type { ModelMessage } from 'ai';

/**
 * 每步默认结束。工具已执行或有新的交互要求时，调用方提交本步的完整上下文，
 * 确保助手消息和回执相邻、先于下一步的临时指令。取消后不再进入下一步。
 * 模型调用、工具授权、额度和持久化由各自的运行环境负责。
 */
export function* toolLoop(messages: ModelMessage[], signal: AbortSignal) {
  for (let stepOrdinal = 0; !signal.aborted; stepOrdinal++) {
    let continued = false;
    function continueWith(
      response: readonly ModelMessage[],
      results: readonly ModelMessage[] = [],
    ): number {
      if (continued) throw new Error('step-already-continued');
      continued = true;
      const resultsStart = messages.length + response.length;
      messages.push(...response, ...results);
      return resultsStart;
    }
    yield { stepOrdinal, continueWith };
    if (!continued) return;
  }
}
