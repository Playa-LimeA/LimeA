/**
 * 已验证的原生搜索接入范围。目录只说明渠道支持服务端工具，协议与地址是否可用
 * 仍由这里把关，避免把目录事实当成适配器验证。
 */
const NATIVE_SEARCH_PROTOCOLS: Record<string, readonly string[]> = {
  deepseek: ['responses'],
  // MiniMax 的 Anthropic 服务端工具结果不带 encrypted_content，AI SDK 解析会失败；
  // max_uses 还会触发 pause_turn 续跑，暂只接 Responses。
  minimax: ['responses'],
  'minimax-cn': ['responses'],
  // 中国站套餐与按量付费共用 api.minimax.cn/v1，实测同一把套餐密钥可用；
  // 国际站套餐走 api.minimax.io，暂未实测。
  'minimax-cn-coding-plan': ['responses'],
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
