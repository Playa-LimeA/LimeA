import { randomUUID } from 'node:crypto';
import type { SpeechEvent } from '../../../shared/contracts/speech.ts';
import type { GameSpeechEvent } from '../../../shared/contracts/game-center.ts';
import { GameCenterError } from './model-calls.ts';

/**
 * 游戏中心的朗读通道。文本由各游戏从对局状态里取，音色按角色绑定取，
 * 请求编号在这里生成，窗口只能按编号停止或取回自己发起的朗读。
 */

/** 语音服务里游戏中心用得到的部分。 */
export interface GameSpeechPort {
  library(): Promise<{
    enabled: boolean;
    profiles: { profileId: string; name: string }[];
    characterBindings: Record<string, string>;
  }>;
  start(input: { requestId: string; text: string; profileId: string }): Promise<unknown>;
  cancel(requestId: string): Promise<void>;
  audio(cacheKey: string): Promise<{ base64: string; format: 'mp3' | 'wav' }>;
}

/** 同时最多记住这么多条请求，防止窗口不取音频时一直累积。 */
const MAX_TRACKED = 32;
/** 停止或取回之后仍按编号认领迟到的事件，不让它们流到主窗口。 */
const MAX_OWNED = 256;

export function createGameSpeech(options: {
  port: GameSpeechPort;
  emit: (event: GameSpeechEvent) => void;
  id?: () => string;
}) {
  const id = options.id ?? randomUUID;
  /** requestId → 合成完成后的缓存编号（完成前为 undefined）。 */
  const requests = new Map<string, string | undefined>();
  /** 本通道发起过的所有编号（含已停止、已取回的），用于事件分流。 */
  const owned = new Set<string>();

  function forget(requestId: string) {
    requests.delete(requestId);
  }

  function own(requestId: string) {
    owned.add(requestId);
    if (owned.size > MAX_OWNED) {
      const oldest = owned.values().next().value;
      if (oldest !== undefined) owned.delete(oldest);
    }
  }

  /**
   * 语音服务的事件先经过这里：属于游戏中心的事件改推给游戏中心窗口并返回 true，
   * 其余返回 false，照旧发给主窗口。
   */
  function route(event: SpeechEvent): boolean {
    if (!owned.has(event.requestId)) return false;
    // 已经停止的请求：认领事件但不再转发。
    if (!requests.has(event.requestId)) return true;
    if (event.type === 'complete') {
      requests.set(event.requestId, event.cacheKey);
      options.emit({ requestId: event.requestId, type: 'complete' });
    } else if (event.type === 'error') {
      forget(event.requestId);
      options.emit({ requestId: event.requestId, type: 'error', code: event.code });
    } else if (event.type === 'cancelled') {
      forget(event.requestId);
      options.emit({ requestId: event.requestId, type: 'cancelled' });
    }
    // 分块和进度不转发：台词很短，界面等完整音频再播。
    return true;
  }

  async function voices(
    characterIds: readonly string[],
  ): Promise<{ enabled: boolean; voices: Record<string, string | null> }> {
    const library = await options.port.library().catch(() => null);
    if (!library) return { enabled: false, voices: {} };
    const names = new Map<string, string>(
      library.profiles.map((profile) => [profile.profileId, profile.name]),
    );
    return {
      enabled: library.enabled,
      voices: Object.fromEntries(
        characterIds.map((characterId): [string, string | null] => {
          const profileId = library.characterBindings[characterId];
          return [characterId, (profileId && names.get(profileId)) || null];
        }),
      ),
    };
  }

  /**
   * 读一句台词，返回本次的请求编号。characterId 用角色绑定的音色；profileId 只给剧本杀旁白用，
   * 值来自主进程保存的设置，不来自窗口。
   */
  async function speak(
    input: { characterId: string; text: string } | { profileId: string; text: string },
  ): Promise<string> {
    const library = await options.port.library().catch(() => null);
    if (!library?.enabled) throw new GameCenterError('game-speech-unavailable');
    const profileId =
      'characterId' in input ? library.characterBindings[input.characterId] : input.profileId;
    if (!profileId || !library.profiles.some((profile) => profile.profileId === profileId))
      throw new GameCenterError('game-speech-no-voice');
    if (requests.size >= MAX_TRACKED) {
      const oldest = requests.keys().next().value;
      if (oldest !== undefined) forget(oldest);
    }
    const requestId = id();
    // 先登记再发起：语音服务的事件可能早于 start 返回。
    own(requestId);
    requests.set(requestId, undefined);
    try {
      await options.port.start({ requestId, text: input.text, profileId });
    } catch (error) {
      forget(requestId);
      const code = (error as { code?: unknown } | null)?.code;
      // 主窗口正在用合成槽时这句不读，不抢占主窗口。
      throw new GameCenterError(code === 'speech-busy' ? 'game-speech-busy' : 'game-speech-failed');
    }
    return requestId;
  }

  async function stop(requestId: string): Promise<void> {
    if (!requests.has(requestId)) return;
    forget(requestId);
    await options.port.cancel(requestId).catch(() => undefined);
  }

  /** 取回本通道某次请求的完整音频，取回后删掉记录。 */
  async function audio(requestId: string) {
    const cacheKey = requests.get(requestId);
    if (!cacheKey) throw new GameCenterError('game-speech-failed');
    forget(requestId);
    return options.port.audio(cacheKey).catch(() => {
      throw new GameCenterError('game-speech-failed');
    });
  }

  async function stopAll(): Promise<void> {
    const pending = [...requests.keys()];
    requests.clear();
    await Promise.all(pending.map((requestId) => options.port.cancel(requestId).catch(() => {})));
  }

  async function profiles(): Promise<{
    enabled: boolean;
    profiles: { profileId: string; name: string }[];
  }> {
    const library = await options.port.library().catch(() => null);
    return library
      ? {
          enabled: library.enabled,
          profiles: library.profiles.map(({ profileId, name }) => ({ profileId, name })),
        }
      : { enabled: false, profiles: [] };
  }

  return { route, voices, profiles, speak, stop, audio, stopAll };
}

export type GameSpeech = ReturnType<typeof createGameSpeech>;
