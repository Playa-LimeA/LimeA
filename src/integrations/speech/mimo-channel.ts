import { extname } from 'node:path';
import { z } from 'zod';
import type { SpeechChannelProvider } from '@limea/plugin-api';
import {
  BoundedResponseError,
  readBoundedResponse,
} from '../../infrastructure/web/bounded-response.ts';
import {
  MIMO_ENDPOINT,
  MIMO_MAX_REFERENCE_BYTES,
  MIMO_PROVIDER_ID,
  MIMO_REFERENCE_FIELD,
} from '../../shared/contracts/mimo-speech.ts';
import { SPEECH_MAX_AUDIO_BYTES } from '../../shared/contracts/speech.ts';
import { speechDescriptorSchema } from '../../shared/contracts/speech-channels.ts';
import { speechError } from '../../shared/contracts/speech-error.ts';
import { hasCompleteWavAudio } from '../../shared/wav-audio.ts';

const model = 'mimo-v2.5-tts-voiceclone';
const maxOutputBase64Length = Math.ceil(SPEECH_MAX_AUDIO_BYTES / 3) * 4;
const maxResponseBytes = maxOutputBase64Length + 64 * 1024;
const label = (zh: string, en: string) => ({ default: en, zh, en });
const referenceSchema = z.uuid();
const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.enum(['stop', 'length', 'content_filter']),
        message: z.object({ audio: z.object({ data: z.string() }).nullish() }).nullish(),
      }),
    )
    .min(1),
});

export const mimoDescriptor = speechDescriptorSchema.parse({
  id: MIMO_PROVIDER_ID,
  name: 'MiMo',
  serviceType: 'cloud',
  serviceIdentity: MIMO_ENDPOINT,
  schemaVersion: 1,
  capabilities: { streaming: false },
  fields: [
    {
      key: 'apiKey',
      type: 'secret',
      label: label('MiMo 密钥', 'MiMo API Key'),
      required: true,
    },
    {
      key: MIMO_REFERENCE_FIELD,
      type: 'file',
      label: label('参考音频', 'Reference audio'),
      description: label(
        '支持 MP3 或 WAV，最大约 7.5 MB。试听和朗读时会将样本发送至小米 MiMo。',
        'Use an MP3 or WAV file up to about 7.5 MB. Previews and read-aloud send the sample to Xiaomi MiMo.',
      ),
      maxLength: 36,
    },
  ],
});

export function createMimoChannel(fetcher: typeof fetch = globalThis.fetch): SpeechChannelProvider {
  const validate: SpeechChannelProvider['validateConfig'] = (configuration) =>
    configuration.credentials['apiKey'] ? { status: 'ready' } : { status: 'unconfigured' };

  return {
    id: MIMO_PROVIDER_ID,
    checkConfig: validate,
    validateConfig: validate,
    async synthesize(input, context) {
      const { signal } = context;
      signal.throwIfAborted();
      const apiKey = await context.credentials.get('apiKey');
      if (!apiKey) throw speechError('speech-key-required');
      const referenceId = referenceSchema.safeParse(
        context.configuration.options[MIMO_REFERENCE_FIELD],
      );
      if (!referenceId.success) throw speechError('speech-reference-invalid');
      const reference = await context.files.read(referenceId.data);
      const extension = extname(reference.name);
      if (
        (extension !== '.mp3' && extension !== '.wav') ||
        reference.bytes.byteLength === 0 ||
        reference.bytes.byteLength > MIMO_MAX_REFERENCE_BYTES
      )
        throw speechError('speech-reference-invalid');
      signal.throwIfAborted();

      const mediaType = extension === '.mp3' ? 'audio/mpeg' : 'audio/wav';
      const voice = `data:${mediaType};base64,${Buffer.from(reference.bytes).toString('base64')}`;
      let response: Response;
      try {
        response = await fetcher(`${MIMO_ENDPOINT}/v1/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: { 'api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'assistant', content: input.text }],
            audio: { format: 'wav', voice },
            stream: false,
          }),
        });
      } catch {
        signal.throwIfAborted();
        throw speechError('speech-connection-failed');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        signal.throwIfAborted();
        throw speechError('speech-provider-rejected');
      }

      let body: Buffer;
      try {
        body = await readBoundedResponse(response, maxResponseBytes, 'MiMo');
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof BoundedResponseError)
          throw speechError(
            error.reason === 'too-large' ? 'speech-response-too-large' : 'speech-invalid-response',
          );
        throw speechError('speech-connection-failed');
      }
      signal.throwIfAborted();

      let data: unknown;
      try {
        data = JSON.parse(body.toString('utf8'));
      } catch {
        throw speechError('speech-invalid-response');
      }
      const parsed = responseSchema.safeParse(data);
      const choice = parsed.success ? parsed.data.choices[0] : undefined;
      if (!choice) throw speechError('speech-invalid-response');
      if (choice.finish_reason !== 'stop') throw speechError('speech-provider-rejected');
      const base64 = choice.message?.audio?.data;
      if (base64 === undefined) throw speechError('speech-invalid-response');
      if (!base64.length) throw speechError('speech-empty-audio');
      if (base64.length > maxOutputBase64Length) throw speechError('speech-response-too-large');
      const audio = Buffer.from(base64, 'base64');
      if (audio.byteLength > SPEECH_MAX_AUDIO_BYTES) throw speechError('speech-response-too-large');
      if (audio.toString('base64') !== base64) throw speechError('speech-invalid-response');
      if (!hasCompleteWavAudio(audio)) throw speechError('speech-invalid-response');
      return { audio, format: 'wav' };
    },
  };
}
