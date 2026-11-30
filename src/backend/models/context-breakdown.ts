import { asSchema } from '@ai-sdk/provider-utils';
import type { ModelMessage } from 'ai';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ContextBreakdown } from '../../shared/contracts/model-attempts.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import { estimateContextTokens } from '../../shared/context-usage.ts';

/** 文件数据可能是巨大的二进制或 base64，不能按文本字符估算。 */
export function estimateRequestMessages(messages: readonly ModelMessage[]): number {
  if (!messages.length) return 0;
  const text = JSON.stringify(messages, function (key, value: unknown) {
    if (
      (key === 'data' || key === 'image') &&
      (this as { type?: string }).type &&
      ['file', 'image'].includes((this as { type: string }).type)
    )
      return undefined;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
    return value;
  });
  return estimateContextTokens(text);
}

/** 只估算可见文本和本地工具定义；图片与供应商托管工具的实际用量不可见。 */
export async function estimateRequestBreakdown(input: {
  messages: readonly ModelMessage[];
  tools?: readonly ToolDefinition[];
  language: ToolPromptLanguage;
  system: string;
  skills?: string;
}): Promise<ContextBreakdown | undefined> {
  try {
    const messages = estimateRequestMessages(input.messages);
    const tools = await Promise.all(
      (input.tools ?? []).map(async (definition) => ({
        name: definition.name,
        description: definition.descriptionByLanguage?.[input.language] ?? definition.description,
        schema: await asSchema(
          definition.inputSchemaByLanguage?.[input.language] ?? definition.inputSchema,
        ).jsonSchema,
      })),
    );
    return {
      messages,
      tools: tools.length ? estimateContextTokens(tools) : 0,
      system: input.system ? estimateContextTokens(input.system) : 0,
      skills: input.skills ? estimateContextTokens(input.skills) : 0,
    };
  } catch {
    // 统计失败不得影响真实模型调用。
    return undefined;
  }
}
