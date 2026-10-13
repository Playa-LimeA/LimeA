export const MODEL_API_PROTOCOLS = ['chat-completions', 'anthropic', 'responses'] as const;
export type ModelApiProtocol = (typeof MODEL_API_PROTOCOLS)[number];

export function getDefaultModelProtocol(sdkPackage: string): ModelApiProtocol {
  return sdkPackage === '@ai-sdk/anthropic' ? 'anthropic' : 'chat-completions';
}

/** 表示应用已安装的协议适配器；端点与渠道的实际能力另行判断。 */
export function getRunnableModelProtocols(): ModelApiProtocol[] {
  return [...MODEL_API_PROTOCOLS];
}
