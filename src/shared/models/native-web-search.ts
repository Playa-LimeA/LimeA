/** 已验证的接入范围；界面与实际模型工厂共用，不以目录支持代替适配器验证。 */
export function supportsNativeWebSearch(input: {
  providerId: string;
  apiModelId: string;
  protocol: string | undefined;
  endpoint: string | undefined;
  officialEndpoint: string | undefined;
}): boolean {
  if (
    input.providerId !== 'deepseek' ||
    input.apiModelId !== 'deepseek-v4-pro' ||
    input.protocol !== 'responses'
  )
    return false;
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
