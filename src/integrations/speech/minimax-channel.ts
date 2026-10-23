import type { SpeechChannelProvider } from '@limea/plugin-api';
import type { SpeechProvider } from '../../application/ports/speech-provider.ts';
import {
  DEFAULT_SPEECH_CONFIG,
  speechConfigSchema,
  MINIMAX_ENDPOINT,
} from '../../shared/contracts/speech.ts';
import { speechDescriptorSchema } from '../../shared/contracts/speech-channels.ts';
import { speechError } from '../../shared/contracts/speech-error.ts';

const label = (zh: string, en: string) => ({ default: en, zh, en });
export const minimaxDescriptor = speechDescriptorSchema.parse({
  id: 'limea.minimax',
  name: 'MiniMax',
  serviceType: 'cloud',
  serviceIdentity: MINIMAX_ENDPOINT,
  schemaVersion: 1,
  voiceField: 'voiceId',
  modelField: 'model',
  capabilities: { streaming: true, listVoices: true, uploadReference: true, cloneVoice: true },
  fields: [
    {
      key: 'apiKey',
      type: 'secret',
      label: label('MiniMax 密钥', 'MiniMax API Key'),
      required: true,
    },
    {
      key: 'voiceId',
      type: 'text',
      label: label('音色 ID', 'Voice ID'),
      required: true,
      maxLength: 256,
      default: '',
    },
    {
      key: 'model',
      type: 'select',
      label: label('语音模型', 'Speech model'),
      default: DEFAULT_SPEECH_CONFIG.model,
      choices: [
        { value: 'speech-2.8-turbo', label: 'Speech 2.8 Turbo' },
        { value: 'speech-2.8-hd', label: 'Speech 2.8 HD' },
      ],
    },
    {
      key: 'speed',
      type: 'number',
      label: label('语速', 'Speed'),
      description: label('1 为原速，越大越快。', '1 is normal speed; higher is faster.'),
      default: 1,
      min: 0.5,
      max: 2,
      step: 0.1,
    },
    {
      key: 'volume',
      type: 'number',
      label: label('音量', 'Volume'),
      description: label('1 为默认音量。', '1 is the default level.'),
      default: 1,
      min: 0,
      max: 2,
      step: 0.1,
    },
    {
      key: 'pitch',
      type: 'number',
      label: label('音调', 'Pitch'),
      description: label(
        '0 为原声，正数提高音调。',
        '0 is original pitch; positive values raise it.',
      ),
      default: 0,
      min: -12,
      max: 12,
      step: 1,
    },
    {
      key: 'vocalEnhance',
      type: 'toggle',
      label: label('语气增强', 'Vocal enhancement'),
      description: label('增强语音的情感表达。', 'Adds more emotional expression.'),
      default: true,
    },
  ],
});
export function createMiniMaxChannel(provider: SpeechProvider): SpeechChannelProvider {
  const validate: SpeechChannelProvider['validateConfig'] = (c) => {
    if (!speechConfigSchema.safeParse({ ...DEFAULT_SPEECH_CONFIG, ...c.options }).success)
      return { status: 'invalid' };
    if (!c.credentials['apiKey'] || !c.options['voiceId']) return { status: 'unconfigured' };
    return { status: 'ready' };
  };
  const key = async (context: Parameters<SpeechChannelProvider['synthesize']>[1]) => {
    const value = await context.credentials.get('apiKey');
    if (!value) throw speechError('speech-key-required');
    return value;
  };
  return {
    id: provider.id,
    checkConfig: validate,
    validateConfig: validate,
    async synthesize(input, context) {
      const config = speechConfigSchema.parse({
        ...DEFAULT_SPEECH_CONFIG,
        ...context.configuration.options,
        streaming: input.streaming,
      });
      return {
        audio: await provider.synthesize({
          text: input.text,
          config,
          apiKey: await key(context),
          signal: context.signal,
          onChunk: input.onChunk,
        }),
        format: 'mp3',
      };
    },
    async listVoices(context) {
      return (
        await provider.listVoices({ apiKey: await key(context), signal: context.signal })
      ).map((v) => ({
        voiceId: v.voiceId,
        name: v.name,
        kind: v.kind,
        description: v.description,
        createdTime: v.createdTime ?? null,
      }));
    },
    async uploadReference(input, context) {
      const { bytes: audio, name } = await context.files.read(input.reference);
      if (!/\.(wav|m4a|mp3)$/i.test(name)) throw speechError('speech-reference-invalid');
      const fileId = await provider.upload({
        audio,
        name,
        apiKey: await key(context),
        signal: context.signal,
      });
      return { fileId, name };
    },
    async cloneVoice(input, context) {
      if (
        !/^\d{1,18}$/.test(input.fileId) ||
        !/^[A-Za-z][A-Za-z0-9_-]{6,254}[A-Za-z0-9]$/.test(input.voiceId)
      )
        throw speechError('speech-invalid-input');
      return provider.clone({
        ...input,
        requestId: crypto.randomUUID(),
        apiKey: await key(context),
        signal: context.signal,
        model: String(context.configuration.options['model']),
      });
    },
  };
}
