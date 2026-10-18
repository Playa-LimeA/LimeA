// MiniMax 协议处理移植自 Cyrene-Agent，MIT，Copyright (c) 2026 Playa。
// 保留 task_start/task_continue/task_finish 顺序，连接与请求体复用 ws、fetch、FormData。
import { WebSocket } from 'ws';
import { z } from 'zod';
import type { SpeechProvider } from '../../application/ports/speech-provider.ts';
import {
  MINIMAX_ENDPOINT,
  MINIMAX_PROVIDER_ID,
  SPEECH_MAX_AUDIO_BYTES,
  SPEECH_TIMEOUT_MS,
} from '../../shared/contracts/speech.ts';
import { speechError } from '../../shared/contracts/speech-error.ts';
import { enhanceMiniMaxText } from './minimax-vocal-enhancer.ts';
import { SPEECH_MAX_VOICES, speechVoiceSchema } from '../../shared/contracts/speech-voices.ts';

const messageSchema = z.object({
  event: z.string().optional(),
  is_final: z.boolean().optional(),
  data: z.object({ audio: z.string().optional() }).optional(),
  base_resp: z
    .object({ status_code: z.number().int(), status_msg: z.string().optional() })
    .optional(),
});
export function createMiniMaxProvider(
  dependencies: {
    socketUrl?: string;
    endpoint?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
  } = {},
): SpeechProvider {
  const endpoint = dependencies.endpoint ?? MINIMAX_ENDPOINT;
  const fetcher = dependencies.fetch ?? globalThis.fetch;
  const jsonPost = async (
    path: string,
    apiKey: string,
    body: string | FormData,
    signal: AbortSignal,
    json = false,
    requestEndpoint = endpoint,
    maxResponseBytes = 1024 * 1024,
  ) => {
    const response = await fetcher(`${requestEndpoint}${path}`, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
    });
    if (!response.ok)
      throw speechError(response.status === 401 ? 'minimax-1004' : 'speech-provider-rejected');
    const chunks: Uint8Array[] = [];
    let length = 0;
    if (!response.body) throw speechError('speech-invalid-response');
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > maxResponseBytes) throw speechError('speech-response-too-large');
      chunks.push(chunk);
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const base = z
      .object({ base_resp: z.object({ status_code: z.number().int() }) })
      .safeParse(data);
    if (!base.success) throw speechError('speech-invalid-response');
    if (base.data.base_resp.status_code !== 0)
      throw speechError(`minimax-${base.data.base_resp.status_code}`);
    return data;
  };
  return {
    id: MINIMAX_PROVIDER_ID,
    async listVoices({ apiKey, signal }) {
      // 音色管理使用中国站当前官方地址，不迁移已绑定旧地址的合成凭据。
      const data = await jsonPost(
        '/v1/get_voice',
        apiKey,
        JSON.stringify({ voice_type: 'all' }),
        signal,
        true,
        dependencies.endpoint ?? 'https://api.minimax.cn',
        4 * 1024 * 1024,
      );
      const voice = z.object({
        voice_id: z.string().trim().min(1).max(256),
        voice_name: z.string().trim().max(512).optional(),
        description: z.array(z.string().max(2048)).max(32).optional().default([]),
        created_time: z.string().max(128).nullable().optional(),
      });
      const list = z.array(voice).max(SPEECH_MAX_VOICES);
      const parsed = z
        .object({
          system_voice: list,
          voice_cloning: list.optional().default([]),
          voice_generation: list.optional().default([]),
        })
        .safeParse(data);
      if (!parsed.success) throw speechError('speech-invalid-response');
      const groups = [
        ['system_voice', 'system'],
        ['voice_cloning', 'cloned'],
        ['voice_generation', 'generated'],
      ] as const;
      const voices = groups.flatMap(([key, kind]) =>
        parsed.data[key].map((item) =>
          speechVoiceSchema.parse({
            providerId: MINIMAX_PROVIDER_ID,
            voiceId: item.voice_id,
            name: item.voice_name || item.voice_id,
            kind,
            description: item.description,
            createdTime: item.created_time ?? null,
          }),
        ),
      );
      if (
        voices.length > SPEECH_MAX_VOICES ||
        new Set(voices.map((v) => v.voiceId)).size !== voices.length
      )
        throw speechError('speech-invalid-response');
      return voices;
    },
    synthesize({ config, text, apiKey, signal, onChunk }) {
      return new Promise<Uint8Array>((resolve, reject) => {
        if (signal.aborted) {
          reject(speechError('speech-cancelled'));
          return;
        }
        const socket = new WebSocket(
          dependencies.socketUrl ?? 'wss://api.minimaxi.com/ws/v1/t2a_v2',
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            maxPayload: 1024 * 1024,
            followRedirects: false,
            handshakeTimeout: dependencies.timeoutMs ?? SPEECH_TIMEOUT_MS,
          },
        );
        let finished = false;
        let phase = 'connected';
        let bytes = 0;
        const audio: Buffer[] = [];
        const settle = (error?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', aborted);
          if (error) {
            socket.terminate();
            reject(error);
          } else {
            socket.close();
            resolve(Buffer.concat(audio));
          }
        };
        const aborted = () => settle(speechError('speech-cancelled'));
        const timer = setTimeout(
          () => settle(speechError('speech-timeout')),
          dependencies.timeoutMs ?? SPEECH_TIMEOUT_MS,
        );
        signal.addEventListener('abort', aborted, { once: true });
        socket.on('error', () => settle(speechError('speech-connection-failed')));
        socket.on('close', () => {
          if (!finished) settle(speechError('speech-stream-interrupted'));
        });
        socket.on('message', (raw) => {
          if (finished) return;
          try {
            const msg = messageSchema.parse(JSON.parse(raw.toString()));
            if (msg.base_resp && msg.base_resp.status_code !== 0) {
              settle(speechError(`minimax-${msg.base_resp.status_code}`));
              return;
            }
            if (msg.event === 'task_failed') {
              settle(speechError('speech-provider-rejected'));
              return;
            }
            if (msg.event === 'connected_success' && phase === 'connected') {
              phase = 'started';
              socket.send(
                JSON.stringify({
                  event: 'task_start',
                  model: config.model,
                  voice_setting: {
                    voice_id: config.voiceId,
                    speed: config.speed,
                    vol: config.volume,
                    pitch: config.pitch,
                  },
                  audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
                }),
              );
              return;
            }
            if (msg.event === 'task_started' && phase === 'started') {
              phase = 'audio';
              socket.send(
                JSON.stringify({
                  event: 'task_continue',
                  text: enhanceMiniMaxText(text, { enabled: config.vocalEnhance }),
                }),
              );
              return;
            }
            if (msg.data?.audio) {
              if (phase !== 'audio' || !/^(?:[a-f\d]{2})+$/i.test(msg.data.audio))
                throw speechError('speech-invalid-response');
              const chunk = Buffer.from(msg.data.audio, 'hex');
              bytes += chunk.length;
              if (bytes > SPEECH_MAX_AUDIO_BYTES) throw speechError('speech-response-too-large');
              audio.push(chunk);
              onChunk(chunk);
            }
            if (msg.is_final || msg.event === 'task_finished') {
              if (!bytes || phase !== 'audio') throw speechError('speech-empty-audio');
              socket.send(JSON.stringify({ event: 'task_finish' }));
              settle();
            }
          } catch (error) {
            settle(
              error instanceof Error && error.name === 'SpeechFailure'
                ? error
                : speechError('speech-invalid-response'),
            );
          }
        });
      });
    },
    async upload({ audio, name, apiKey, signal }) {
      const form = new FormData();
      form.append('purpose', 'voice_clone');
      form.append('file', new Blob([Uint8Array.from(audio)]), name);
      const data = await jsonPost('/v1/files/upload', apiKey, form, signal);
      const parsed = z
        .object({ file: z.object({ file_id: z.union([z.string(), z.number().int().safe()]) }) })
        .parse(data);
      return String(parsed.file.file_id);
    },
    async clone(input) {
      const fileId = Number(input.fileId);
      if (!Number.isSafeInteger(fileId)) throw speechError('speech-invalid-input');
      await jsonPost(
        '/v1/voice_clone',
        input.apiKey,
        JSON.stringify({
          file_id: fileId,
          voice_id: input.voiceId,
          text: input.text,
          model: input.model,
        }),
        input.signal,
        true,
      );
      return { voiceId: input.voiceId };
    },
  };
}
