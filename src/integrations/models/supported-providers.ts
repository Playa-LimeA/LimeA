import type { ProviderDefinition } from './catalog.ts';

export const MODEL_API_PROTOCOLS = ['chat-completions', 'anthropic', 'responses'] as const;
export type ModelApiProtocol = (typeof MODEL_API_PROTOCOLS)[number];

/**
 * 聚合平台默认用覆盖多厂商的 Chat Completions。Anthropic 官方渠道用 Messages，其余渠道优先 Responses，
 * 目录没有 Responses 地址时回落 Chat Completions（再没有才用 Anthropic）。
 */
export function getDefaultModelProtocol(
  provider: Pick<ProviderDefinition, 'vendor' | 'protocolBaseURLs' | 'aggregator'>,
): ModelApiProtocol {
  const urls = provider.protocolBaseURLs ?? {};
  if (provider.aggregator && urls['chat-completions']) return 'chat-completions';
  if (provider.vendor === 'anthropic') return urls.anthropic ? 'anthropic' : 'chat-completions';
  if (urls.responses) return 'responses';
  if (urls['chat-completions']) return 'chat-completions';
  if (urls.anthropic) return 'anthropic';
  return 'chat-completions';
}

/** 表示应用已安装的协议适配器；端点与渠道的实际能力另行判断。 */
export function getRunnableModelProtocols(): ModelApiProtocol[] {
  return [...MODEL_API_PROTOCOLS];
}
