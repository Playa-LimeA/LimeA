export function speechError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { name: 'SpeechFailure', code });
}
export function speechErrorCode(error: unknown): string {
  // contextBridge 复制 Error 时仅保留标准字段；预加载层把受控错误码放在 message 中。
  const code =
    error && typeof error === 'object'
      ? 'code' in error
        ? error.code
        : 'message' in error
          ? error.message
          : undefined
      : undefined;
  return typeof code === 'string' && /^(?:speech-[a-z-]{1,48}|minimax-\d{1,8})$/.test(code)
    ? code
    : 'speech-operation-failed';
}
