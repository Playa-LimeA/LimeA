/**
 * 原生搜索接入范围：按渠道列出已经支持厂商服务端 web_search 工具的协议。
 * 目录只说明渠道是否提供该能力，协议与地址是否可用仍由这里把关；
 * 目录没有 Responses 地址的渠道不会命中。
 */
const NATIVE_SEARCH_PROTOCOLS: Record<string, readonly string[]> = {
  openai: ['responses'],
  deepseek: ['responses'],
  // Anthropic 兼容端点不支持这套托管工具；MiniMax 只接 Responses。
  minimax: ['responses'],
  'minimax-cn': ['responses'],
  // 中国站套餐与按量付费共用 api.minimax.cn/v1，实测同一把套餐密钥可用；
  // 国际站套餐暂未实测，未列入。
  'minimax-cn-coding-plan': ['responses'],
  xai: ['responses'],
  // 智谱 / Z.ai 的 Responses 兼容接口提供 Web Search 工具。
  zai: ['responses'],
  zhipuai: ['responses'],
  'zai-coding-plan': ['responses'],
  'zhipuai-coding-plan': ['responses'],
  // 百炼与火山方舟的 Responses 接口内置 web_search；套餐渠道没有 Responses 地址。
  alibaba: ['responses'],
  'alibaba-cn': ['responses'],
  volcengine: ['responses'],
  'volcengine-coding-plan': ['responses'],
};

export function supportsNativeWebSearch(input: {
  providerId: string;
  protocol: string | undefined;
  endpoint: string | undefined;
  officialEndpoint: string | undefined;
}): boolean {
  if (!NATIVE_SEARCH_PROTOCOLS[input.providerId]?.includes(input.protocol ?? '')) return false;
  try {
    const endpoint = new URL(input.endpoint ?? input.officialEndpoint ?? '');
    const official = new URL(input.officialEndpoint ?? '');
    return (
      ['https:', 'http:'].includes(endpoint.protocol) &&
      !endpoint.username &&
      !endpoint.password &&
      !endpoint.search &&
      !endpoint.hash &&
      endpoint.href.replace(/\/+$/, '') === official.href.replace(/\/+$/, '')
    );
  } catch {
    return false;
  }
}
