export const MODEL_API_PROTOCOLS = ['chat-completions', 'anthropic', 'responses'] as const;
export type ModelApiProtocol = (typeof MODEL_API_PROTOCOLS)[number];

/** 目录收录与实际调用分开；列表和模型工厂共用当前已接通渠道及协议的判定。 */
export function isChatProviderImplemented(
  providerId: string,
  sdkPackage: string,
  protocol: ModelApiProtocol = 'chat-completions',
): boolean {
  return (
    protocol === 'chat-completions' &&
    providerId === 'deepseek' &&
    sdkPackage === '@ai-sdk/openai-compatible'
  );
}

export function getDefaultModelProtocol(sdkPackage: string): ModelApiProtocol {
  return sdkPackage === '@ai-sdk/anthropic' ? 'anthropic' : 'chat-completions';
}

export function getRunnableModelProtocols(
  providerId: string,
  sdkPackage: string,
): ModelApiProtocol[] {
  return MODEL_API_PROTOCOLS.filter((protocol) =>
    isChatProviderImplemented(providerId, sdkPackage, protocol),
  );
}
