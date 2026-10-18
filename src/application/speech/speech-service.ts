import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, unlink, lstat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { SpeechStore } from '../ports/speech-store.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { SpeechProvider } from '../ports/speech-provider.ts';
import { markdownToSpeechText } from '../../integrations/speech/markdown-to-speech-text.ts';
import {
  speechConfigSchema,
  startSpeechSchema,
  speechCloneSchema,
  MINIMAX_PROVIDER_ID,
  SPEECH_MAX_AUDIO_BYTES,
  SPEECH_CACHE_BYTES,
  SPEECH_TIMEOUT_MS,
  type SpeechState,
  type SpeechEvent,
  type SpeechSettingsView,
  type SpeechCloneInput,
  type StartSpeechInput,
  type SpeechTask,
} from '../../shared/contracts/speech.ts';
import { speechError, speechErrorCode } from '../../shared/contracts/speech-error.ts';
import type { SpeechVoiceCatalog } from '../../shared/contracts/speech-voices.ts';

async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(speechError('speech-cancelled'));
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, cancelled.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function createSpeechService(options: {
  store: SpeechStore & Pick<ConversationStore, 'getMessage'>;
  dataDirectory: string;
  provider: SpeechProvider;
  resolveCredential: (ciphertext: string) => Promise<string | null>;
  emit: (event: SpeechEvent) => void;
}) {
  const { store } = options;
  const directory = join(options.dataDirectory, 'speech-audio');
  let state: SpeechState;
  let disposed = false;
  let current:
    { id: string; controller: AbortController; completion: Promise<unknown> } | undefined;
  let writes = Promise.resolve();
  let voiceQuery: { controller: AbortController; completion: Promise<void> } | undefined;
  const credentialScope = (value: string) => createHash('sha256').update(value).digest('hex');
  const emptyVoices = (): SpeechVoiceCatalog => ({
    providerId: options.provider.id,
    refreshedAt: null,
    voices: [],
  });
  const getVoices = async (): Promise<SpeechVoiceCatalog> => {
    const credential = state.credential;
    if (!credential) return emptyVoices();
    const catalog = await store.getSpeechVoiceCatalog({
      providerId: options.provider.id,
      credentialScope: credentialScope(credential),
    });
    return state.credential === credential ? catalog : emptyVoices();
  };
  const settings = (): SpeechSettingsView => ({
    ...state.config,
    revision: state.revision,
    credentialConfigured: Boolean(state.credential),
  });
  const emit = (event: SpeechEvent) => {
    try {
      options.emit(event);
    } catch {
      /* 窗口关闭不改变持久结果。 */
    }
  };
  const audioPath = (key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw speechError('speech-invalid-input');
    return join(directory, `${key}.mp3`);
  };
  const discard = async (key: string) => {
    await unlink(audioPath(key)).catch((e: unknown) => {
      if (!e || typeof e !== 'object' || !('code' in e) || e.code !== 'ENOENT') throw e;
    });
    await store.removeSpeechCache(key);
  };
  async function prune() {
    const entries = await store.listSpeechCache();
    let total = entries.reduce((n, e) => n + e.bytes, 0);
    for (const entry of entries) {
      if (total <= SPEECH_CACHE_BYTES) break;
      await discard(entry.cacheKey);
      total -= entry.bytes;
    }
  }
  async function readAudio(key: string): Promise<Buffer | null> {
    audioPath(key);
    const entry = (await store.listSpeechCache()).find((e) => e.cacheKey === key);
    if (!entry) return null;
    try {
      const info = await lstat(audioPath(key));
      if (!info.isFile() || info.size !== entry.bytes || info.size > SPEECH_MAX_AUDIO_BYTES)
        throw speechError('speech-cache-invalid');
      const audio = await readFile(audioPath(key));
      await store.saveSpeechCache({ ...entry, usedAt: Date.now() });
      return audio;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        await store.removeSpeechCache(key);
        return null;
      }
      throw error;
    }
  }
  async function persistAudio(key: string, audio: Uint8Array) {
    if (!audio.length || audio.length > SPEECH_MAX_AUDIO_BYTES)
      throw speechError('speech-response-too-large');
    const temporary = join(directory, `${key}.${randomUUID()}.partial`);
    try {
      await writeFile(temporary, audio, { flag: 'wx' });
      await rename(temporary, audioPath(key));
      await store.saveSpeechCache({ cacheKey: key, bytes: audio.length, usedAt: Date.now() });
      await prune();
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  const admitted = async (
    id: string,
    kind: SpeechTask['kind'],
    input: unknown,
    execute: (signal: AbortSignal) => Promise<unknown>,
  ) => {
    if (disposed) throw speechError('speech-closed');
    if (current) throw speechError('speech-busy');
    const controller = new AbortController();
    const done = Promise.withResolvers<unknown>();
    const active = { id, controller, completion: done.promise };
    current = active;
    let intentSaved = false;
    const timer = setTimeout(() => controller.abort(), SPEECH_TIMEOUT_MS);
    try {
      if (await store.getSpeechTask(id)) throw speechError('speech-request-exists');
      await store.prepareSpeechTask({
        requestId: id,
        kind,
        status: 'running',
        input: JSON.stringify(input),
        result: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      intentSaved = true;
      controller.signal.throwIfAborted();
      const result = await untilAborted(execute(controller.signal), controller.signal);
      controller.signal.throwIfAborted();
      await store.finishSpeechTask({
        requestId: id,
        status: 'succeeded',
        result: JSON.stringify(result),
      });
      return result;
    } catch (error) {
      if (intentSaved)
        await store
          .finishSpeechTask({
            requestId: id,
            status: controller.signal.aborted ? 'cancelled' : 'failed',
            result: JSON.stringify({
              code: controller.signal.aborted ? 'speech-cancelled' : speechErrorCode(error),
            }),
          })
          .catch(() => {});
      throw controller.signal.aborted ? speechError('speech-cancelled') : error;
    } finally {
      clearTimeout(timer);
      if (current === active) current = undefined;
      done.resolve(undefined);
    }
  };
  const resolveKey = async (captured: SpeechState, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!captured.credential) throw speechError('speech-key-required');
    const key = await untilAborted(options.resolveCredential(captured.credential), signal);
    if (!key) throw speechError('speech-key-required');
    signal.throwIfAborted();
    return key;
  };
  return {
    settings,
    getVoices,
    async refreshVoices(): Promise<SpeechVoiceCatalog> {
      if (disposed) throw speechError('speech-closed');
      if (voiceQuery) throw speechError('speech-busy');
      const captured = structuredClone(state);
      if (!captured.credential) throw speechError('speech-key-required');
      const controller = new AbortController();
      const done = Promise.withResolvers<void>();
      voiceQuery = { controller, completion: done.promise };
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const apiKey = await resolveKey(captured, controller.signal);
        const voices = await untilAborted(
          options.provider.listVoices({ apiKey, signal: controller.signal }),
          controller.signal,
        );
        controller.signal.throwIfAborted();
        await store.replaceSpeechVoices({
          providerId: options.provider.id,
          credentialScope: credentialScope(captured.credential),
          expectedRevision: captured.revision,
          refreshedAt: Date.now(),
          voices,
        });
        return await getVoices();
      } catch (error) {
        throw controller.signal.aborted ? speechError('speech-cancelled') : error;
      } finally {
        clearTimeout(timer);
        voiceQuery = undefined;
        done.resolve();
      }
    },
    async initialize() {
      state = await store.getSpeechState();
      await store.recoverSpeechTasks();
      await mkdir(directory, { recursive: true });
      const entries = await store.listSpeechCache();
      const keys = new Set(entries.map((e) => `${e.cacheKey}.mp3`));
      for (const name of await readdir(directory)) {
        if (
          !keys.has(name) &&
          (/^[a-f0-9]{64}\.mp3$/.test(name) || /^[a-f0-9]{64}\.[a-f0-9-]{36}\.partial$/.test(name))
        ) {
          const file = join(directory, name);
          if ((await lstat(file)).isFile()) await unlink(file);
        }
      }
      for (const entry of entries) {
        try {
          await lstat(audioPath(entry.cacheKey));
        } catch {
          await store.removeSpeechCache(entry.cacheKey);
        }
      }
      await prune();
    },
    save(input: { config: unknown; expectedRevision: number; credential?: string | null }) {
      const action = writes.then(async () => {
        if (disposed) throw speechError('speech-closed');
        const config = speechConfigSchema.parse(input.config);
        state = await store.saveSpeechState({
          expectedRevision: input.expectedRevision,
          state: {
            revision: input.expectedRevision + 1,
            config,
            credential: input.credential === undefined ? state.credential : input.credential,
          },
        });
        return settings();
      });
      writes = action.then(
        () => {},
        () => {},
      );
      return action;
    },
    async start(raw: StartSpeechInput) {
      const input = startSpeechSchema.parse(raw);
      const captured = structuredClone(state);
      if (!captured.config.enabled || (input.automatic && !captured.config.autoRead))
        throw speechError('speech-disabled');
      if (!captured.config.voiceId) throw speechError('speech-voice-required');
      let text = input.text;
      if (input.messageId) {
        const message = await store.getMessage(input.messageId);
        if (
          !message ||
          message.sessionId !== input.sessionId ||
          message.role !== 'assistant' ||
          message.status !== 'complete'
        )
          throw speechError('speech-message-unavailable');
        const last = message.parts.findLast(
          (part) =>
            part.kind !== 'search' &&
            (part.kind === 'tool' || part.text.trim() || part.state === 'truncated'),
        );
        if (!last || last.kind !== 'text' || last.state !== 'complete')
          throw speechError('speech-message-unavailable');
        text = last.text;
      }
      const converted = markdownToSpeechText(text);
      if (!converted.text || converted.text.length > 8000) throw speechError('speech-text-invalid');
      const { enabled: _enabled, autoRead: _auto, streaming: _stream, ...sound } = captured.config;
      const cacheKey = createHash('sha256')
        .update(
          JSON.stringify({
            provider: MINIMAX_PROVIDER_ID,
            sound,
            text: converted.text,
            converter: converted.converterVersion,
            enhancer: 1,
            account: createHash('sha256')
              .update(captured.credential ?? '')
              .digest('hex'),
          }),
        )
        .digest('hex');
      // start 先准入并保存意图，音频事件可能先于返回回执到达；客户端以 requestId 对齐。
      const started = Promise.withResolvers<void>();
      void admitted(
        input.requestId,
        'synthesis',
        { ...input, text: converted.text, sound, settingsRevision: captured.revision, cacheKey },
        async (signal) => {
          started.resolve();
          const cached = await readAudio(cacheKey);
          if (cached) return { cacheKey, cached: true };
          const apiKey = await resolveKey(captured, signal);
          const audio = await options.provider.synthesize({
            config: captured.config,
            text: converted.text,
            apiKey,
            signal,
            onChunk(chunk) {
              if (!signal.aborted && captured.config.streaming)
                emit({
                  requestId: input.requestId,
                  type: 'chunk',
                  base64: Buffer.from(chunk).toString('base64'),
                });
            },
          });
          signal.throwIfAborted();
          await persistAudio(cacheKey, audio);
          return { cacheKey, cached: false };
        },
      )
        .then((result) => {
          const value = result as { cacheKey: string; cached: boolean };
          emit({ requestId: input.requestId, type: 'complete', ...value });
        })
        .catch((error: unknown) => {
          started.reject(error);
          const code = speechErrorCode(error);
          emit(
            code === 'speech-cancelled'
              ? { requestId: input.requestId, type: 'cancelled' }
              : { requestId: input.requestId, type: 'error', code },
          );
        });
      await started.promise;
      return { requestId: input.requestId };
    },
    async cancel(requestId?: string) {
      if (!requestId) {
        voiceQuery?.controller.abort();
        await voiceQuery?.completion;
      }
      const active = current;
      if (active && (!requestId || active.id === requestId)) {
        active.controller.abort();
        await active.completion;
      }
    },
    async audio(key: string) {
      const audio = await readAudio(key);
      if (!audio) throw speechError('speech-cache-missing');
      return { base64: audio.toString('base64') };
    },
    async upload(path: string) {
      const captured = structuredClone(state);
      const requestId = randomUUID();
      return (await admitted(
        requestId,
        'upload',
        { path, settingsRevision: captured.revision },
        async (signal) => {
          const info = await lstat(path);
          if (
            !info.isFile() ||
            info.size <= 0 ||
            info.size > 20 * 1024 * 1024 ||
            !/\.(wav|m4a|mp3)$/i.test(path)
          )
            throw speechError('speech-reference-invalid');
          const audio = await readFile(path);
          signal.throwIfAborted();
          if (audio.length > 20 * 1024 * 1024) throw speechError('speech-reference-invalid');
          const apiKey = await resolveKey(captured, signal);
          const fileId = await options.provider.upload({
            audio,
            name: basename(path),
            apiKey,
            signal,
          });
          return { fileId, name: basename(path) };
        },
      )) as { fileId: string; name: string };
    },
    async clone(raw: SpeechCloneInput) {
      const input = speechCloneSchema.parse(raw);
      const captured = structuredClone(state);
      return (await admitted(
        input.requestId,
        'clone',
        { ...input, settingsRevision: captured.revision },
        async (signal) => {
          const apiKey = await resolveKey(captured, signal);
          return options.provider.clone({ ...input, apiKey, signal, model: captured.config.model });
        },
      )) as { voiceId: string };
    },
    async dispose() {
      disposed = true;
      current?.controller.abort();
      voiceQuery?.controller.abort();
      await Promise.all([writes, current?.completion, voiceQuery?.completion]);
    },
  };
}
