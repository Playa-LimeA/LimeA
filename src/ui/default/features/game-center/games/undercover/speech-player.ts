import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type { GameSpeechEvent } from '../../../../../../shared/contracts/game-center';
import { SPEECH_MAX_AUDIO_BYTES } from '../../../../../../shared/contracts/speech';

/** 等合成结果的上限；超过就当这句没读出来。 */
const SYNTHESIS_WAIT_MS = 12_000;
/** 事件可能早于 speak 的回执到达，先按编号暂存最近的几条。 */
const EARLY_EVENTS = 16;

export type SpeakResult = 'played' | 'failed' | 'stopped';

/**
 * 游戏中心的台词朗读：按台词编号请后台合成，等完整音频再播。
 * 台词很短，不走主窗口播放模块的分块流式播放；请求编号由后台生成，
 * 所以事件按编号先暂存，拿到回执后再对上。
 */
/**
 * onPlaying：一句台词真正开始出声时回调 true，播完、失败或被停止时回调 false。
 * 对局页用它在朗读时压低背景音乐；播放器本身不依赖音频引擎。
 */
export function createSpeechPlayer(
  services: DesktopApi,
  onPlaying?: (playing: boolean) => void,
  /** 台词属于哪款游戏；朗读请求按游戏交给对应的对局服务核对。 */
  game: 'undercover' | 'bluff-tavern' | 'mystery-script' = 'undercover',
) {
  let playing = false;
  const setPlaying = (next: boolean) => {
    if (playing === next) return;
    playing = next;
    onPlaying?.(next);
  };
  const early = new Map<string, GameSpeechEvent>();
  const waiting = new Map<string, (event: GameSpeechEvent) => void>();
  let generation = 0;
  let requestId: string | undefined;
  let audio: HTMLAudioElement | undefined;
  let url: string | undefined;
  let settle: ((result: SpeakResult) => void) | undefined;

  let off: (() => void) | undefined;
  /**
   * 按需订阅事件。开发模式的 StrictMode 会先卸载再挂载一次组件，
   * 卸载时 dispose 会退订；不按需重新订阅的话，之后每句都收不到合成结果，
   * 只能干等 30 秒超时。
   */
  const listen = () =>
    (off ??= services.onGameCenterEvent((event) => {
      if (event.type !== 'speech') return;
      const waiter = waiting.get(event.event.requestId);
      if (waiter) {
        waiting.delete(event.event.requestId);
        waiter(event.event);
        return;
      }
      early.set(event.event.requestId, event.event);
      if (early.size > EARLY_EVENTS) {
        const oldest = early.keys().next().value;
        if (oldest !== undefined) early.delete(oldest);
      }
    }));

  function release() {
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (url) URL.revokeObjectURL(url);
    audio = undefined;
    url = undefined;
  }

  function outcome(id: string, waitMs: number): Promise<GameSpeechEvent | undefined> {
    const known = early.get(id);
    if (known) {
      early.delete(id);
      return Promise.resolve(known);
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        waiting.delete(id);
        resolve(undefined);
      }, waitMs);
      waiting.set(id, (event) => {
        window.clearTimeout(timer);
        resolve(event);
      });
    });
  }

  /**
   * 读一条台词，读完、失败或被停止时返回。新的一句会先停掉上一句。
   * onStart 在真正出声时回调，调用方据此区分“合成还没回来”和“已经在读”；
   * synthesisWaitMs 是等合成的上限，超过就取消这句、当作没读出来。
   */
  async function speak(
    matchId: string,
    entryId: number,
    options: { onStart?: () => void; synthesisWaitMs?: number } = {},
  ): Promise<SpeakResult> {
    await stop();
    listen();
    const epoch = ++generation;
    const stopped = new Promise<SpeakResult>((resolve) => {
      settle = resolve;
    });
    const run = async (): Promise<SpeakResult> => {
      const accepted = await services
        .gameCenterRequest(
          game === 'mystery-script'
            ? { op: 'game', game, input: { op: 'speak', matchId, lineNo: entryId } }
            : { op: 'game', game, input: { op: 'speak', matchId, entryId } },
        )
        .catch(() => undefined);
      if (accepted?.op !== 'speech-accepted') return 'failed';
      if (epoch !== generation) {
        // 回执到达前这句已被停掉：stop() 当时还不知道编号，取消不了，这里补发取消，
        // 不然这次合成会一直占着语音服务唯一的合成槽，下一句会被拒绝。
        void services
          .gameCenterRequest({ op: 'stop-speech', requestId: accepted.requestId })
          .catch(() => {});
        return 'stopped';
      }
      requestId = accepted.requestId;
      const event = await outcome(accepted.requestId, options.synthesisWaitMs ?? SYNTHESIS_WAIT_MS);
      if (epoch !== generation) return 'stopped';
      if (event?.type !== 'complete') {
        if (!event)
          void services
            .gameCenterRequest({ op: 'stop-speech', requestId: accepted.requestId })
            .catch(() => {});
        requestId = undefined;
        return 'failed';
      }
      requestId = undefined;
      const result = await services
        .gameCenterRequest({ op: 'speech-audio', requestId: accepted.requestId })
        .catch(() => undefined);
      if (epoch !== generation) return 'stopped';
      if (result?.op !== 'speech-audio') return 'failed';
      const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
      if (bytes.byteLength > SPEECH_MAX_AUDIO_BYTES) return 'failed';
      url = URL.createObjectURL(
        new Blob([bytes], { type: result.format === 'wav' ? 'audio/wav' : 'audio/mpeg' }),
      );
      const element = new Audio(url);
      audio = element;
      return new Promise<SpeakResult>((resolve) => {
        element.onended = () => resolve('played');
        element.onerror = () => resolve('failed');
        element.onplaying = () => {
          setPlaying(true);
          options.onStart?.();
        };
        element.play().catch(() => resolve('failed'));
      });
    };
    const result = await Promise.race([run(), stopped]);
    if (epoch === generation) {
      settle = undefined;
      release();
      setPlaying(false);
    }
    return result;
  }

  /** 停止正在读的这句：取消后台合成并停止本窗口播放。 */
  async function stop(): Promise<void> {
    generation += 1;
    const id = requestId;
    requestId = undefined;
    release();
    setPlaying(false);
    settle?.('stopped');
    settle = undefined;
    if (id) await services.gameCenterRequest({ op: 'stop-speech', requestId: id }).catch(() => {});
  }

  return {
    speak,
    stop,
    async dispose() {
      off?.();
      off = undefined;
      await stop();
      early.clear();
      waiting.clear();
    },
  };
}

export type SpeechPlayer = ReturnType<typeof createSpeechPlayer>;
