import type { UIMessageChunk } from 'ai';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';

/** 应用投影唯一合成标准工具内容与权威执行状态；SDK 不决定执行终态。 */
export function toolUpdateChunks(
  part: ChatMessagePart,
  previous?: ChatMessagePart,
): UIMessageChunk[] {
  const view = part.tool!;
  const chunks: UIMessageChunk[] = [];
  if (view.input && !previous?.tool?.input)
    chunks.push({
      type: 'tool-input-available',
      toolCallId: part.partId,
      toolName: view.name,
      input: view.input,
      dynamic: true,
    });
  if (view.status === previous?.tool?.status) return chunks;
  if (view.status === 'succeeded')
    chunks.push({
      type: 'tool-output-available',
      toolCallId: part.partId,
      output: view.result,
      dynamic: true,
    });
  else if (['failed', 'cancelled', 'unknown'].includes(view.status)) {
    if (view.input)
      chunks.push({
        type: 'tool-output-error',
        toolCallId: part.partId,
        errorText: view.errorMessage ?? view.errorCode ?? 'read-io-failed',
        dynamic: true,
      });
    else if (view.status === 'failed')
      chunks.push({
        type: 'tool-input-error',
        toolCallId: part.partId,
        toolName: view.name,
        input: part.text,
        errorText: view.errorMessage ?? view.errorCode ?? 'read-invalid-input',
        dynamic: true,
      });
  }
  return chunks;
}
