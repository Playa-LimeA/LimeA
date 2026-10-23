/**
 * 原生搜索工具只由协议决定是否可以配置；具体模型和服务端是否支持由用户自行确认。
 */
export function canAttemptNativeWebSearch(protocol: string | undefined): boolean {
  return protocol === 'responses' || protocol === 'anthropic';
}
