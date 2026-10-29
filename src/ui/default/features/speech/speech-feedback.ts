import { SPEECH_CHANNEL_ERRORS } from '../../../../shared/contracts/speech-error';
import type { TFunction } from 'i18next';
export function speechFeedback(t: TFunction<'shell'>, code: string): string {
  if (code === 'speech-character-unbound') return t('speechProfiles.unbound');
  if (code === 'speech-profile-unavailable') return t('speechProfiles.unavailable');
  if (SPEECH_CHANNEL_ERRORS.includes(code as (typeof SPEECH_CHANNEL_ERRORS)[number]))
    return t(`speechPlugins.errors.${code as (typeof SPEECH_CHANNEL_ERRORS)[number]}`);
  if (code === 'speech-text-invalid') return t('speech.textInvalid');
  if (code === 'minimax-1004' || code === 'minimax-2049') return t('speech.keyInvalid');
  if (code === 'minimax-1008') return t('speech.balanceLow');
  if (code === 'minimax-2056') return t('speech.planLimit');
  if (code === 'speech-key-required') return t('speech.keyRequired');
  if (code === 'speech-voice-required') return t('speech.voiceRequired');
  if (code === 'speech-disabled') return t('speech.disabled');
  if (code === 'speech-busy') return t('speech.busy');
  if (code === 'speech-reference-invalid') return t('speech.referenceInvalid');
  if (code === 'speech-secret-storage-unavailable') return t('speech.secretUnavailable');
  if (code === 'speech-settings-conflict') return t('speech.conflict');
  if (code === 'speech-playback-failed') return t('speech.playbackFailed');
  return t('speech.failed', { code: code || 'speech-operation-failed' });
}
