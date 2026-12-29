import { BASE, type ProviderEndpointRule, type ProviderRule } from './registry.ts';

// 同一渠道下的模型可能支持不同协议。端点只用作地址预设，不推定所有模型通用。
export const ENDPOINT_RULES: ProviderEndpointRule[] = [
  {
    providerId: 'openrouter',
    protocolBaseURLs: {
      'chat-completions': 'https://openrouter.ai/api/v1',
      responses: 'https://openrouter.ai/api/v1',
      anthropic: 'https://openrouter.ai/api/v1',
    },
    confidence: 'verified',
    source:
      'https://openrouter.ai/docs/quickstart 、https://openrouter.ai/docs/api/reference/responses/overview 和 https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration （Messages 使用 Bearer）。',
  },
  {
    providerId: 'siliconflow-cn',
    protocolBaseURLs: {
      'chat-completions': 'https://api.siliconflow.cn/v1',
      anthropic: 'https://api.siliconflow.cn/v1',
    },
    confidence: 'verified',
    source:
      'https://docs.siliconflow.cn/docs/userguide/quickstart 和 https://docs.siliconflow.cn/docs/api/messages-post （Messages 使用 Bearer）。',
  },
  {
    providerId: 'siliconflow',
    protocolBaseURLs: {
      'chat-completions': 'https://api.siliconflow.com/v1',
      anthropic: 'https://api.siliconflow.com/v1',
    },
    confidence: 'verified',
    source:
      'https://docs.siliconflow.com/en/userguide/quickstart 和 https://docs.siliconflow.com/en/usercases/use-siliconcloud-in-ClaudeCode （国际站单独配置 ANTHROPIC_API_KEY）。',
  },
  {
    providerId: 'aihubmix',
    protocolBaseURLs: {
      'chat-completions': 'https://aihubmix.com/v1',
      responses: 'https://aihubmix.com/v1',
      anthropic: 'https://aihubmix.com/v1',
    },
    confidence: 'verified',
    source:
      'https://docs.aihubmix.com/en/api/Model-Mapping-Fallback 和 https://docs.aihubmix.com/en/api/Anthropic-Compatible 列出三种兼容接口。',
  },
  {
    providerId: '302ai',
    protocolBaseURLs: {
      'chat-completions': 'https://api.302.ai/v1',
      responses: 'https://api.302.ai/v1',
      anthropic: 'https://api.302.ai/v1',
    },
    confidence: 'verified',
    source:
      'https://doc.302.ai/3704971m0 、https://doc.302.ai/308390849e0 和 https://doc.302.ai/326664263e0 （Messages 使用 Bearer）。',
  },
  {
    providerId: 'vercel',
    protocolBaseURLs: {
      'chat-completions': 'https://ai-gateway.vercel.sh/v1',
      responses: 'https://ai-gateway.vercel.sh/v1',
      anthropic: 'https://ai-gateway.vercel.sh/v1',
    },
    confidence: 'verified',
    source:
      'https://vercel.com/docs/ai-gateway/sdks-and-apis 和 https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api 列出三种协议。',
  },
  {
    providerId: 'zenmux',
    protocolBaseURLs: {
      'chat-completions': 'https://zenmux.ai/api/v1',
      responses: 'https://zenmux.ai/api/v1',
      anthropic: 'https://zenmux.ai/api/anthropic/v1',
    },
    confidence: 'verified',
    source:
      'https://zenmux.ai/docs/guide/quickstart.html 列出三种协议，Messages 另走 /api/anthropic/v1。',
  },
  {
    providerId: 'opencode',
    protocolBaseURLs: {
      'chat-completions': 'https://opencode.ai/inference/openai/v1',
      responses: 'https://opencode.ai/inference/openai/v1',
      anthropic: 'https://opencode.ai/inference/anthropic/v1',
    },
    confidence: 'verified',
    source:
      'https://opencode.ai/docs/console/models/ 列出 Zen 按量付费模型。https://opencode.ai/docs/console/harnesses 区分按量和 Go 的根地址，并说明三种协议路径与会话标识。',
  },
  {
    providerId: 'opencode-go',
    protocolBaseURLs: {
      'chat-completions': 'https://opencode.ai/inference/go/openai/v1',
      responses: 'https://opencode.ai/inference/go/openai/v1',
      anthropic: 'https://opencode.ai/inference/go/anthropic/v1',
    },
    confidence: 'verified',
    source:
      'https://opencode.ai/docs/console/harnesses 列出 Go 套餐三种协议路径。https://opencode.ai/docs/console/go/ 要求编程智能体标明客户端身份并为同一会话发送稳定的 x-opencode-session。',
  },
];

// 不继承原厂的搜索、缓存或工具特性。工具调用和推理档位取各平台自己的模型记录。
export const RULES: ProviderRule[] = ENDPOINT_RULES.map(({ providerId, source }) => ({
  providerId,
  patch: BASE,
  confidence: 'inferred',
  source: `${source} 按兼容接口采用流式与工具自动选择基线，未逐模型实测。`,
}));
