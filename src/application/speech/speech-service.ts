import { synchronousSpeechValue } from './channel-config.ts';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, unlink, lstat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { SpeechReferenceAudioReader, SpeechStore } from '../ports/speech-store.ts';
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
  type SpeechEvent,
  type SpeechCloneInput,
  type StartSpeechInput,
  type SpeechTextPreferences,
  type SpeechTask,
} from '../../shared/contracts/speech.ts';
import { speechError, speechErrorCode } from '../../shared/contracts/speech-error.ts';
import {
  replaceSpeechVoicesSchema,
  type SpeechVoiceCatalog,
} from '../../shared/contracts/speech-voices.ts';
import { createSpeechChannels, type SpeechCredentialRequest } from './channel-settings.ts';
import {
  createMiniMaxChannel,
  minimaxDescriptor,
} from '../../integrations/speech/minimax-channel.ts';
import { createMimoChannel, mimoDescriptor } from '../../integrations/speech/mimo-channel.ts';
import { MIMO_PROVIDER_ID, MIMO_REFERENCE_FIELD } from '../../shared/contracts/mimo-speech.ts';
import { createAbilityPluginHost } from '../../plugins/backend/plugin-host.ts';
import type {
  MimoReferenceSelection,
  SaveSpeechChannelInput,
  SpeechSelection,
} from '../../shared/contracts/speech-channels.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type { JsonValue } from '@limea/plugin-api';

async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason ?? speechError('speech-cancelled'));
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, cancelled.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function delay(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await untilAborted(
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
      signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

export function createSpeechService(options: {
  characterForSession?: (sessionId: string) => Promise<string>;
  characterExists?: (characterId: string) => Promise<boolean>;
  store: SpeechStore & Pick<ConversationStore, 'getMessage'>;
  dataDirectory: string;
  provider: SpeechProvider;
  mimoFetch?: typeof fetch;
  readMimoReference: SpeechReferenceAudioReader;
  resolveCredential: (
    ciphertext: string,
    binding?: Omit<SpeechCredentialRequest, 'ciphertext'>,
  ) => Promise<string | null>;
  host?: ReturnType<typeof createAbilityPluginHost>;
  emit: (event: SpeechEvent) => void;
}) {
  const { store } = options;
  const directory = join(options.dataDirectory, 'speech-audio');
  let disposed = false;
  const host = options.host ?? createAbilityPluginHost();
  host.registerSpeechBuiltin(createMiniMaxChannel(options.provider), minimaxDescriptor);
  host.registerSpeechBuiltin(createMimoChannel(options.mimoFetch), mimoDescriptor);
  let current:
    | { id: string; providerId: string; controller: AbortController; completion: Promise<unknown> }
    | undefined;
  let voiceQuery:
    | {
        key: string;
        providerId: string;
        controller: AbortController;
        completion: Promise<unknown>;
        subscribers: Set<AbortController>;
      }
    | undefined;
  const subscriptions = new Map<string, AbortController>();
  const subscribed = <T>(
    id: string,
    action: (caller: AbortController) => Promise<T>,
  ): Promise<T> => {
    if (subscriptions.has(id)) return Promise.reject(speechError('speech-request-exists'));
    const caller = new AbortController();
    subscriptions.set(id, caller);
    return action(caller).finally(() => {
      if (subscriptions.get(id) === caller) subscriptions.delete(id);
    });
  };
  const channels = createSpeechChannels({
    store,
    host,
    resolveCredential: options.resolveCredential,
    readMimoReference: options.readMimoReference,
    readFile: async (reference, providerId) => {
      const record = await store.getSpeechFile(reference);
      if (!record || record.providerId !== providerId)
        throw speechError('speech-reference-invalid');
      const info = await lstat(record.path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size !== record.bytes ||
        info.mtimeMs !== record.modifiedAt
      )
        throw speechError('speech-reference-invalid');
      const bytes = await readFile(record.path);
      if (bytes.byteLength > 20 * 1024 * 1024) throw speechError('speech-reference-invalid');
      return { bytes, name: basename(record.path) };
    },
  });
  const quarantined = new Map<string, Set<symbol>>();
  const invoke = async <T>(
    providerId: string,
    signal: AbortSignal,
    execute: () => Promise<T>,
  ): Promise<T> => {
    const external = host.speechProviders.get(providerId)?.pluginId !== 'limea.builtin';
    const token = Symbol();
    const abort = () => {
      if (external) {
        const tokens = quarantined.get(providerId) ?? new Set();
        tokens.add(token);
        quarantined.set(providerId, tokens);
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    const work = Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return execute();
      })
      .finally(() => {
        signal.removeEventListener('abort', abort);
        const tokens = quarantined.get(providerId);
        tokens?.delete(token);
        if (tokens?.size === 0) quarantined.delete(providerId);
      });
    return untilAborted(work, signal);
  };
  const settings = () => channels.legacy();
  const checked = async (profileId?: string) => {
    if (disposed) throw speechError('speech-closed');
    const c = await channels.capture(profileId);
    if (quarantined.has(c.entry.provider.id)) throw speechError('speech-provider-unavailable');
    return c;
  };
  const offDisable = host.onDisable((_pluginId) => {
    // 注册在撤销前被捕获，运行保留所属渠道身份。
    for (const active of [current, voiceQuery])
      if (active && !host.speechProviders.has(active.providerId))
        active.controller.abort(speechError('speech-provider-unavailable'));
  });
  const snapshot = (c: Awaited<ReturnType<typeof checked>>) => ({
    pluginId: c.entry.pluginId,
    providerId: c.entry.provider.id,
    configurationId: c.configuration.configurationId,
    configurationRevision: c.configuration.revision,
    pluginVersion: c.entry.version,
    pluginDigest: c.entry.digest,
    options: c.configuration.options,
    credentialScope: channels.scope(c.entry, c.configuration),
  });
  const assertActive = (c: Awaited<ReturnType<typeof checked>>) => {
    if (host.speechProviders.get(c.entry.provider.id) !== c.entry)
      throw speechError('speech-provider-unavailable');
  };
  const getVoices = async (): Promise<SpeechVoiceCatalog> => {
    const captured = await checked();
    const scope = channels.scope(captured.entry, captured.configuration);
    const value = await store.getSpeechVoiceCatalog({
      providerId: captured.entry.provider.id,
      credentialScope: scope,
    });
    if (channels.state.revision !== captured.revision)
      return { providerId: captured.entry.provider.id, refreshedAt: null, voices: [] };
    return value;
  };
  const readOperation = async <T>(
    key: string,
    providerId: string,
    execute: (signal: AbortSignal) => Promise<T>,
    timeoutMs = 30000,
    caller = new AbortController(),
  ): Promise<T> => {
    if (disposed) throw speechError('speech-closed');
    caller.signal.throwIfAborted();
    let active = voiceQuery;
    if (active && (!key.startsWith('voices:') || active.key !== key))
      throw speechError('speech-query-busy');
    if (!active) {
      const controller = new AbortController(),
        done = Promise.withResolvers<T>();
      active = { key, providerId, controller, completion: done.promise, subscribers: new Set() };
      voiceQuery = active;
      const captured = active;
      const timer = setTimeout(() => controller.abort(speechError('speech-timeout')), timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        if (voiceQuery === captured) voiceQuery = undefined;
      };
      void Promise.resolve()
        .then(() => invoke(providerId, controller.signal, () => execute(controller.signal)))
        .then(
          (v) => {
            cleanup();
            done.resolve(v);
          },
          (e) => {
            cleanup();
            done.reject(e);
          },
        );
    }
    const joined = active;
    joined.subscribers.add(caller);
    const detach = () => {
      joined.subscribers.delete(caller);
      if (!joined.subscribers.size)
        joined.controller.abort(caller.signal.reason ?? speechError('speech-cancelled'));
    };
    caller.signal.addEventListener('abort', detach, { once: true });
    try {
      return await untilAborted(joined.completion as Promise<T>, caller.signal);
    } finally {
      caller.signal.removeEventListener('abort', detach);
      detach();
    }
  };
  const emit = (event: SpeechEvent) => {
    try {
      options.emit(event);
    } catch {
      /* 窗口关闭不改变持久结果。 */
    }
  };
  const audioPath = (key: string, format: 'mp3' | 'wav' = 'mp3') => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw speechError('speech-invalid-input');
    return join(directory, `${key}.${format}`);
  };
  const discard = async (key: string) => {
    const entry = (await store.listSpeechCache()).find((e) => e.cacheKey === key);
    await unlink(audioPath(key, entry?.format)).catch((e: unknown) => {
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
      const info = await lstat(audioPath(key, entry.format));
      if (!info.isFile() || info.size !== entry.bytes || info.size > SPEECH_MAX_AUDIO_BYTES)
        throw speechError('speech-cache-invalid');
      const audio = await readFile(audioPath(key, entry.format));
      if (audio.byteLength !== entry.bytes || audio.byteLength > SPEECH_MAX_AUDIO_BYTES)
        throw speechError('speech-cache-invalid');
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
  const cacheWrites = new Map<string, Promise<void>>();
  async function writeAudio(
    key: string,
    audio: Uint8Array,
    format: 'mp3' | 'wav',
    signal: AbortSignal,
  ) {
    if (!audio.length || audio.length > SPEECH_MAX_AUDIO_BYTES)
      throw speechError('speech-response-too-large');
    const temporary = join(directory, `${key}.${randomUUID()}.partial`);
    try {
      signal.throwIfAborted();
      await writeFile(temporary, audio, { flag: 'wx' });
      signal.throwIfAborted();
      await rename(temporary, audioPath(key, format));
      signal.throwIfAborted();
      await store.saveSpeechCache({
        cacheKey: key,
        bytes: audio.length,
        usedAt: Date.now(),
        format,
      });
      await prune();
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  function persistAudio(
    key: string,
    audio: Uint8Array,
    format: 'mp3' | 'wav',
    signal: AbortSignal,
  ) {
    const task = (cacheWrites.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => writeAudio(key, audio, format, signal));
    cacheWrites.set(key, task);
    void task
      .finally(() => {
        if (cacheWrites.get(key) === task) cacheWrites.delete(key);
      })
      .catch(() => {});
    return task;
  }
  const admitted = async (
    id: string,
    kind: SpeechTask['kind'],
    input: unknown,
    execute: (signal: AbortSignal) => Promise<unknown>,
    providerId = channels.state.selectedProviderId,
    timeoutMs = SPEECH_TIMEOUT_MS,
  ) => {
    if (disposed) throw speechError('speech-closed');
    if (current) throw speechError('speech-busy');
    const controller = new AbortController();
    const done = Promise.withResolvers<unknown>();
    const active = { id, providerId, controller, completion: done.promise };
    current = active;
    let intentSaved = false;
    const timer = setTimeout(() => controller.abort(speechError('speech-timeout')), timeoutMs);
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
      const result = await invoke(providerId, controller.signal, () => execute(controller.signal));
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
            status: quarantined.has(providerId)
              ? 'unknown'
              : controller.signal.aborted &&
                  speechErrorCode(controller.signal.reason) === 'speech-cancelled'
                ? 'cancelled'
                : 'failed',
            result: JSON.stringify({
              code: controller.signal.aborted
                ? speechErrorCode(controller.signal.reason)
                : speechErrorCode(error),
            }),
          })
          .catch(() => {});
      throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
      clearTimeout(timer);
      if (current === active) current = undefined;
      done.resolve(undefined);
    }
  };
  async function uploadReference(
    c: Awaited<ReturnType<typeof checked>>,
    reference: string,
    requestId: string,
  ): Promise<{ fileId: string; name: string }> {
    if (!c.entry.provider.uploadReference) throw speechError('speech-operation-unsupported');
    assertActive(c);
    return admitted(
      requestId,
      'upload',
      {
        ...snapshot(c),
        reference,
        settingsRevision: c.revision,
      },
      async (signal) => {
        const result = await c.entry.provider.uploadReference!(
          { reference },
          channels.context(c.entry, c.configuration, signal),
        );
        signal.throwIfAborted();
        const checked = z
          .object({ fileId: z.string().min(1).max(512), name: z.string().min(1).max(512) })
          .strict()
          .safeParse(result);
        if (!checked.success) throw speechError('speech-invalid-response');
        return checked.data;
      },
      c.entry.provider.id,
    ) as Promise<{ fileId: string; name: string }>;
  }
  async function cloneReference(
    c: Awaited<ReturnType<typeof checked>>,
    input: SpeechCloneInput,
  ): Promise<{ voiceId: string }> {
    if (!c.entry.provider.cloneVoice) throw speechError('speech-operation-unsupported');
    assertActive(c);
    return admitted(
      input.requestId,
      'clone',
      {
        ...input,
        ...snapshot(c),
        settingsRevision: c.revision,
      },
      async (signal) => {
        const result = await c.entry.provider.cloneVoice!(
          input,
          channels.context(c.entry, c.configuration, signal),
        );
        signal.throwIfAborted();
        const checked = z
          .object({ voiceId: z.string().min(1).max(256) })
          .strict()
          .safeParse(result);
        if (!checked.success) throw speechError('speech-invalid-response');
        return checked.data;
      },
      c.entry.provider.id,
    ) as Promise<{ voiceId: string }>;
  }
  async function refreshVoiceCatalog(
    c: Awaited<ReturnType<typeof checked>>,
    caller: AbortController,
  ): Promise<SpeechVoiceCatalog> {
    if (!c.entry.provider.listVoices) throw speechError('speech-operation-unsupported');
    const scope = channels.scope(c.entry, c.configuration);
    return readOperation(
      'voices:' + c.entry.provider.id + ':' + scope,
      c.entry.provider.id,
      async (signal) => {
        const voices = await c.entry.provider.listVoices!(
          channels.context(c.entry, c.configuration, signal),
        );
        signal.throwIfAborted();
        const input = replaceSpeechVoicesSchema.parse({
          providerId: c.entry.provider.id,
          credentialScope: scope,
          expectedRevision: c.revision,
          refreshedAt: Date.now(),
          voices: voices.map((v) => ({ ...v, providerId: c.entry.provider.id })),
        });
        if (Buffer.byteLength(JSON.stringify(input)) > 4 * 1024 * 1024)
          throw speechError('speech-response-too-large');
        if (channels.state.revision !== c.revision) throw speechError('speech-settings-conflict');
        await store.replaceSpeechVoices(input);
        const result = await store.getSpeechVoiceCatalog({
          providerId: c.entry.provider.id,
          credentialScope: scope,
        });
        signal.throwIfAborted();
        if (channels.state.revision !== c.revision) throw speechError('speech-settings-conflict');
        return result;
      },
      30000,
      caller,
    );
  }
  return {
    async profileCommand(
      input: import('../../shared/contracts/speech-channels.ts').SpeechProfileCommand,
    ) {
      if (disposed) throw speechError('speech-closed');
      if (
        input.type === 'bind' &&
        (!options.characterExists || !(await options.characterExists(input.characterId)))
      )
        throw speechError('speech-invalid-input');
      return channels.profileCommand(input);
    },
    settings,
    channels: async () => {
      if (disposed) throw speechError('speech-closed');
      const view = await channels.view();
      return {
        ...view,
        channels: view.channels.map((c) =>
          quarantined.has(c.descriptor.id)
            ? { ...c, status: 'failed' as const, reason: 'speech-provider-unavailable' }
            : c,
        ),
      };
    },
    savePreferences: (input: Parameters<typeof channels.savePreferences>[0]) => {
      if (disposed) throw speechError('speech-closed');
      return channels.savePreferences(input);
    },
    prepareChannel: (input: SaveSpeechChannelInput) => {
      if (disposed) throw speechError('speech-closed');
      return channels.prepare(input);
    },
    saveChannel: (input: SaveSpeechChannelInput, credentials: Record<string, string | null>) => {
      if (disposed) throw speechError('speech-closed');
      return channels.save(input, credentials);
    },
    prepareMimoReference(input: MimoReferenceSelection) {
      if (disposed) throw speechError('speech-closed');
      channels.requireMimoReferenceSelection(input);
    },
    stageMimoReference(input: MimoReferenceSelection, path: string) {
      if (disposed) throw speechError('speech-closed');
      return channels.stageMimoReference(input, path);
    },
    getVoices,
    refreshVoices(requestId: string = randomUUID()): Promise<SpeechVoiceCatalog> {
      return subscribed(requestId, async (caller) => {
        const c = await checked();
        caller.signal.throwIfAborted();
        return refreshVoiceCatalog(c, caller);
      });
    },
    async initialize() {
      await channels.initialize(await store.getSpeechState());
      await store.pruneSpeechReferenceAudio();
      await store.recoverSpeechTasks();
      await mkdir(directory, { recursive: true });
      const entries = await store.listSpeechCache();
      const keys = new Set(entries.map((e) => `${e.cacheKey}.${e.format ?? 'mp3'}`));
      for (const name of await readdir(directory)) {
        if (
          !keys.has(name) &&
          (/^[a-f0-9]{64}\.(mp3|wav)$/.test(name) ||
            /^[a-f0-9]{64}\.[a-f0-9-]{36}\.partial$/.test(name))
        ) {
          const file = join(directory, name);
          if ((await lstat(file)).isFile()) await unlink(file);
        }
      }
      for (const entry of entries) {
        try {
          await lstat(audioPath(entry.cacheKey, entry.format));
        } catch {
          await store.removeSpeechCache(entry.cacheKey);
        }
      }
      await prune();
    },
    async save(input: { config: unknown; expectedRevision: number; credential?: string | null }) {
      if (disposed) throw speechError('speech-closed');
      const config = speechConfigSchema.parse(input.config);
      const { enabled, autoRead, streaming, ...sound } = config;
      const credentials = input.credential === undefined ? {} : { apiKey: input.credential };
      await channels.save(
        {
          expectedRevision: input.expectedRevision,
          providerId: MINIMAX_PROVIDER_ID,
          enabled,
          autoRead,
          streaming,
          options: sound,
          secrets:
            input.credential === undefined
              ? {}
              : { apiKey: input.credential ? 'configured' : null },
        },
        credentials,
      );
      return settings();
    },
    async start(raw: StartSpeechInput, textPreferences?: SpeechTextPreferences) {
      const input = startSpeechSchema.parse(raw);
      return subscribed(input.requestId, async (caller) => {
        if (disposed) throw speechError('speech-closed');
        caller.signal.throwIfAborted();
        let profileId = input.profileId;
        let text = input.text;
        if (input.messageId) {
          if (profileId) throw speechError('speech-invalid-input');
          let message = await store.getMessage(input.messageId);
          caller.signal.throwIfAborted();
          // 持久化约每 250ms 落盘一次，界面可能先于数据库看到分块完成；按段朗读时可取消地短暂等待落盘。
          for (let attempt = 0; input.partId && attempt < 6; attempt++) {
            const part = message?.parts.find((p) => p.partId === input.partId);
            if (!message || message.status !== 'partial' || part?.state === 'complete') break;
            await delay(100, caller.signal);
            message = await store.getMessage(input.messageId);
            caller.signal.throwIfAborted();
          }
          if (
            !message ||
            message.sessionId !== input.sessionId ||
            message.role !== 'assistant' ||
            message.teamReceiptOnly ||
            message.command?.modelVisible === false ||
            (!input.partId && message.status !== 'complete')
          )
            throw speechError('speech-message-unavailable');
          if (input.partId) {
            // 按段朗读允许消息仍在生成；文字只取自已完成的正文分块，不信任界面文字。
            const part = message.parts.find((p) => p.partId === input.partId);
            if (!part || part.kind !== 'text' || part.state !== 'complete' || !part.text.trim())
              throw speechError('speech-message-unavailable');
            text = part.text;
          } else if (isTeamGroupSessionId(message.sessionId)) {
            // 群聊已发布气泡展示整条回复的全部正文分块（含工具调用前的正文）。
            const textParts = message.parts.filter(
              (part) => part.kind === 'text' && part.state === 'complete' && part.text.trim(),
            );
            if (textParts.length > 0) text = textParts.map((part) => part.text).join('\n\n');
            else if (!message.parts.length && message.content.trim()) text = message.content;
            else throw speechError('speech-message-unavailable');
          } else {
            const last = message.parts.findLast(
              (part) =>
                part.kind !== 'search' &&
                (part.kind === 'tool' || part.text.trim() || part.state === 'truncated'),
            );
            if (!last || last.kind !== 'text' || last.state !== 'complete')
              throw speechError('speech-message-unavailable');
            text = last.text;
          }
          const characterId = await options.characterForSession?.(message.sessionId);
          caller.signal.throwIfAborted();
          profileId = characterId ? channels.state.characterBindings[characterId] : undefined;
          if (!profileId) {
            if (input.automatic) {
              emit({ requestId: input.requestId, type: 'cancelled' });
              return { requestId: input.requestId };
            }
            throw speechError('speech-character-unbound');
          }
        }
        if (input.automatic && !input.messageId) throw speechError('speech-invalid-input');
        const captured = await checked(profileId);
        caller.signal.throwIfAborted();
        if (!captured.enabled || (input.automatic && !captured.autoRead))
          throw speechError('speech-disabled');
        if (
          captured.entry.provider.id === MIMO_PROVIDER_ID &&
          (!captured.profileId ||
            typeof captured.configuration.options[MIMO_REFERENCE_FIELD] !== 'string')
        )
          throw speechError('speech-reference-invalid');
        channels.requireReady(captured.entry, captured.configuration);
        const converted = markdownToSpeechText(text, input.messageId ? textPreferences : undefined);
        if (!converted.text) {
          if (input.automatic) {
            emit({ requestId: input.requestId, type: 'cancelled' });
            return { requestId: input.requestId };
          }
          throw speechError('speech-text-invalid');
        }
        if (converted.text.length > 8000) throw speechError('speech-text-invalid');
        const sound = Object.fromEntries(
          Object.entries(captured.configuration.options).sort(([a], [b]) => a.localeCompare(b)),
        );
        const scope = channels.scope(captured.entry, captured.configuration);
        const cacheKey = createHash('sha256')
          .update(
            JSON.stringify({
              provider: captured.entry.provider.id,
              profileId: captured.profileId,
              configurationId: captured.configuration.configurationId,
              version: captured.entry.version,
              digest: captured.entry.digest,
              sound,
              text: converted.text,
              converter: converted.converterVersion,
              scope,
              formats: 1,
            }),
          )
          .digest('hex');
        // start 先准入并保存意图，音频事件可能先于返回回执到达；客户端以 requestId 对齐。
        assertActive(captured);
        caller.signal.throwIfAborted();
        const started = Promise.withResolvers<void>();
        void admitted(
          input.requestId,
          'synthesis',
          {
            ...input,
            text: converted.text,
            sound,
            settingsRevision: captured.revision,
            providerId: captured.entry.provider.id,
            pluginId: captured.entry.pluginId,
            configurationId: captured.configuration.configurationId,
            configurationRevision: captured.configuration.revision,
            ...(captured.profileId
              ? { profileId: captured.profileId, profileRevision: captured.profileRevision }
              : {}),
            pluginVersion: captured.entry.version,
            pluginDigest: captured.entry.digest,
            cacheKey,
          },
          async (signal) => {
            started.resolve();
            const cached = await readAudio(cacheKey);
            if (cached) return { cacheKey, cached: true };
            let streamedBytes = 0;
            const audioResult = await captured.entry.provider.synthesize(
              {
                text: converted.text,
                streaming: captured.streaming && captured.entry.descriptor.capabilities.streaming,
                onChunk(chunk) {
                  if (signal.aborted) return;
                  if (!(chunk instanceof Uint8Array)) {
                    const error = speechError('speech-invalid-response');
                    current?.controller.abort(error);
                    throw error;
                  }
                  streamedBytes += chunk.byteLength;
                  if (streamedBytes > SPEECH_MAX_AUDIO_BYTES) {
                    const error = speechError('speech-response-too-large');
                    current?.controller.abort(error);
                    throw error;
                  }
                  if (!captured.entry.descriptor.capabilities.streaming) {
                    const error = speechError('speech-operation-unsupported');
                    current?.controller.abort(error);
                    throw error;
                  }
                  if (captured.streaming)
                    emit({
                      requestId: input.requestId,
                      type: 'chunk',
                      base64: Buffer.from(chunk).toString('base64'),
                    });
                },
              },
              channels.context(captured.entry, captured.configuration, signal, captured.profileId),
            );
            signal.throwIfAborted();
            if (
              !audioResult ||
              !['mp3', 'wav'].includes(audioResult.format) ||
              !(audioResult.audio instanceof Uint8Array)
            )
              throw speechError('speech-audio-format-unsupported');
            if (streamedBytes && audioResult.format !== 'mp3')
              throw speechError('speech-audio-format-unsupported');
            await persistAudio(cacheKey, audioResult.audio, audioResult.format, signal);
            return { cacheKey, cached: false };
          },
          captured.entry.provider.id,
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
      });
    },
    async cancel(requestId?: string) {
      if (requestId) subscriptions.get(requestId)?.abort(speechError('speech-cancelled'));
      else for (const c of subscriptions.values()) c.abort(speechError('speech-cancelled'));
      if (!requestId) {
        channels.clearMimoReference();
        voiceQuery?.controller.abort(speechError('speech-cancelled'));
        await voiceQuery?.completion.catch(() => {});
      }
      const active = current;
      if (active && (!requestId || active.id === requestId)) {
        active.controller.abort(speechError('speech-cancelled'));
        await active.completion;
      }
    },
    async audio(key: string) {
      const audio = await readAudio(key);
      if (!audio) throw speechError('speech-cache-missing');
      const entry = (await store.listSpeechCache()).find((e) => e.cacheKey === key);
      return { base64: audio.toString('base64'), format: entry?.format ?? 'mp3' };
    },
    async chooseFile(path: string, selection?: SpeechSelection) {
      const c = await checked();
      if (c.entry.provider.id === MIMO_PROVIDER_ID)
        throw speechError('speech-operation-unsupported');
      if (
        selection &&
        (selection.providerId !== c.entry.provider.id ||
          selection.revision !== c.configuration.revision)
      )
        throw speechError('speech-settings-conflict');
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 20 * 1024 * 1024)
        throw speechError('speech-reference-invalid');
      const reference = randomUUID();
      await store.saveSpeechFile({
        reference,
        providerId: c.entry.provider.id,
        path,
        bytes: info.size,
        modifiedAt: info.mtimeMs,
      });
      return reference;
    },
    action(input: {
      requestId?: string | undefined;
      providerId: string;
      revision: number;
      name: string;
      input: JsonValue;
    }) {
      return subscribed(input.requestId ?? randomUUID(), async (caller) => {
        const c = await checked();
        caller.signal.throwIfAborted();
        if (c.entry.provider.id !== input.providerId || c.configuration.revision !== input.revision)
          throw speechError('speech-settings-conflict');
        const d = c.entry.descriptor.actions.find((a) => a.name === input.name);
        if (input.name === 'listVoices')
          return JSON.parse(JSON.stringify(await refreshVoiceCatalog(c, caller))) as JsonValue;
        if (input.name === 'uploadReference') {
          const value = z.object({ reference: z.string().uuid() }).strict().parse(input.input);
          return uploadReference(c, value.reference, input.requestId ?? randomUUID());
        }
        if (input.name === 'cloneVoice') {
          const value = z
            .object({
              fileId: z.string().min(1).max(512),
              voiceId: z.string().min(1).max(256),
              text: z.string().min(1).max(500),
            })
            .strict()
            .parse(input.input);
          return cloneReference(c, { ...value, requestId: input.requestId ?? randomUUID() });
        }
        if (input.name === 'listModels') {
          if (!c.entry.provider.listModels) throw speechError('speech-operation-unsupported');
          return readOperation(
            'models:' + c.entry.provider.id,
            c.entry.provider.id,
            async (signal) => {
              const value = await c.entry.provider.listModels!(
                channels.context(c.entry, c.configuration, signal),
              );
              if (
                !Array.isArray(value) ||
                value.length > 5000 ||
                Buffer.byteLength(JSON.stringify(value)) > 4194304 ||
                value.some(
                  (v) =>
                    typeof v.value !== 'string' ||
                    v.value.length > 256 ||
                    typeof v.label !== 'string' ||
                    v.label.length > 512,
                )
              )
                throw speechError('speech-invalid-response');
              signal.throwIfAborted();
              return value;
            },
            30000,
            caller,
          );
        }
        if (!d || !c.entry.provider.actions?.[input.name])
          throw speechError('speech-action-invalid');
        if (
          synchronousSpeechValue(
            c.entry.provider.actions[input.name]!.validateInput(input.input),
          ) !== true
        )
          throw speechError('speech-action-invalid');
        if (Buffer.byteLength(JSON.stringify(input.input)) > d.maxInputBytes)
          throw speechError('speech-action-limit-exceeded');
        const execute = async (signal: AbortSignal) => {
          const context = channels.context(c.entry, c.configuration, signal);
          let reports = 0;
          context.reportProgress = (value) => {
            if (signal.aborted || ++reports > 64 || !input.requestId) return;
            if (!value || typeof value !== 'object') return;
            const fraction =
              typeof value.fraction === 'number' && Number.isFinite(value.fraction)
                ? Math.max(0, Math.min(1, value.fraction))
                : undefined;
            const message =
              typeof value.message === 'string' ? value.message.slice(0, 512) : undefined;
            emit({
              requestId: input.requestId,
              type: 'progress',
              ...(fraction === undefined ? {} : { fraction }),
              ...(message === undefined ? {} : { message }),
            });
          };
          const result = await c.entry.provider.actions![input.name]!.run(input.input, context);
          signal.throwIfAborted();
          if (
            !z.json().safeParse(result).success ||
            synchronousSpeechValue(
              c.entry.provider.actions![input.name]!.validateOutput(result),
            ) !== true
          )
            throw speechError('speech-invalid-response');
          if (Buffer.byteLength(JSON.stringify(result)) > d.maxOutputBytes)
            throw speechError('speech-action-limit-exceeded');
          return result;
        };
        return d.readOnly
          ? readOperation(
              'action:' + c.entry.provider.id + ':' + input.name,
              c.entry.provider.id,
              execute,
              d.timeoutMs,
              caller,
            )
          : (admitted(
              input.requestId ?? randomUUID(),
              'action',
              {
                ...snapshot(c),
                action: input.name,
                inputBytes: Buffer.byteLength(JSON.stringify(input.input)),
              },
              execute,
              c.entry.provider.id,
              d.timeoutMs,
            ) as Promise<JsonValue>);
      });
    },
    async upload(path: string, selection?: SpeechSelection) {
      const c = await checked();
      if (
        selection &&
        (selection.providerId !== c.entry.provider.id ||
          selection.revision !== c.configuration.revision)
      )
        throw speechError('speech-settings-conflict');
      if (!c.entry.provider.uploadReference) throw speechError('speech-operation-unsupported');
      const info = await lstat(path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size <= 0 ||
        info.size > 20 * 1024 * 1024 ||
        !/\.(wav|m4a|mp3)$/i.test(path)
      )
        throw speechError('speech-reference-invalid');
      const reference = randomUUID();
      await store.saveSpeechFile({
        reference,
        providerId: c.entry.provider.id,
        path,
        bytes: info.size,
        modifiedAt: info.mtimeMs,
      });
      assertActive(c);
      return uploadReference(c, reference, randomUUID());
    },
    async clone(raw: SpeechCloneInput) {
      const input = speechCloneSchema.parse(raw);
      const c = await checked();
      if (!c.entry.provider.cloneVoice) throw speechError('speech-operation-unsupported');
      return cloneReference(c, input);
    },
    async dispose() {
      disposed = true;
      channels.clearMimoReference();
      for (const c of subscriptions.values()) c.abort(speechError('speech-cancelled'));
      offDisable();
      current?.controller.abort(speechError('speech-cancelled'));
      voiceQuery?.controller.abort(speechError('speech-cancelled'));
      await Promise.allSettled([
        ...cacheWrites.values(),
        channels.settled(),
        current?.completion,
        voiceQuery?.completion,
      ]);
      if (!options.host) await host.dispose();
    },
  };
}
