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
  return typeof code === 'string' && (knownSpeechCodes.has(code) || /^minimax-\d{1,8}$/.test(code))
    ? code
    : 'speech-operation-failed';
}

export const SPEECH_CHANNEL_ERRORS = [
  'speech-provider-unavailable',
  'speech-plugin-incompatible',
  'speech-plugin-restart-required',
  'speech-plugin-load-failed',
  'speech-provider-duplicate',
  'speech-config-invalid',
  'speech-config-required',
  'speech-config-migration-failed',
  'speech-query-busy',
  'speech-operation-unsupported',
  'speech-action-invalid',
  'speech-action-limit-exceeded',
  'speech-panel-load-failed',
  'speech-panel-mount-failed',
  'speech-resource-denied',
  'speech-response-too-large',
  'speech-audio-format-unsupported',
  'speech-timeout',
] as const;

const knownSpeechCodes = new Set<string>([
  'speech-character-unbound',
  'speech-profile-unavailable',
  ...SPEECH_CHANNEL_ERRORS,
  'speech-busy',
  'speech-cache-invalid',
  'speech-cache-missing',
  'speech-cancelled',
  'speech-closed',
  'speech-connection-failed',
  'speech-disabled',
  'speech-empty-audio',
  'speech-invalid-input',
  'speech-invalid-response',
  'speech-key-required',
  'speech-message-unavailable',
  'speech-operation-failed',
  'speech-playback-failed',
  'speech-provider-rejected',
  'speech-reference-invalid',
  'speech-request-exists',
  'speech-secret-storage-unavailable',
  'speech-settings-conflict',
  'speech-settings-invalid',
  'speech-stream-interrupted',
  'speech-task-invalid',
  'speech-task-unconfirmed',
  'speech-text-invalid',
  'speech-voice-required',
]);
