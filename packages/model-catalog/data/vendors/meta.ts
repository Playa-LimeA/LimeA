import { BASE, REASONING, type ProviderEndpointRule, type ProviderRule } from './registry.ts';

const baseURL = 'https://api.meta.ai/v1';

export const ENDPOINT_RULES: ProviderEndpointRule[] = [
  {
    providerId: 'meta',
    protocolBaseURLs: {
      'chat-completions': baseURL,
      responses: baseURL,
      anthropic: baseURL,
    },
    confidence: 'verified',
    source:
      'https://dev.meta.ai/docs/protocols 列出三种协议的 /v1 端点。AI SDK 只追加 /messages，因此 Messages 的根地址也带 /v1。',
  },
];

export const RULES: ProviderRule[] = [
  {
    providerId: 'meta',
    patch: {
      ...BASE,
      reasoning: REASONING.effortNo,
      hostedTools: { webSearch: 'supported' },
    },
    confidence: 'verified',
    source:
      'https://dev.meta.ai/docs/reasoning 说明 Muse 支持推理档位且不能关闭。https://dev.meta.ai/docs/protocols/responses 和 https://dev.meta.ai/docs/protocols/messages 支持流式回复、自动选择工具和托管搜索。各协议的具名工具选择和工具增量能力不做统一推断。',
  },
];
