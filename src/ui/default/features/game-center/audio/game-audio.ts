import type { SfxCue } from './audio-cues';
import type { GameAudioSettings } from './audio-settings';

/** 压低背景音乐的原因：正在朗读、对局已暂停。只要还有一个原因在，音乐就保持压低。 */
export type DuckReason = 'speech' | 'paused';

export interface GameAudio<Cue extends string = SfxCue> {
  play(cue: Cue): void;
  music(track: string | null): void;
  duck(reason: DuckReason, on: boolean): void;
  apply(settings: GameAudioSettings): void;
  dispose(): void;
}

const DUCK_LEVEL = 0.25;
const FADE_SECONDS = 0.3;
const STEP_MS = 30;

interface MusicChannel {
  element: HTMLAudioElement;
  /** 淡入淡出系数，0–1。 */
  level: number;
  /** 想要的系数：在放为 1，淡出中为 0。 */
  want: number;
  failed: boolean;
  /** play() 已发出、还没开始播。 */
  starting: boolean;
}

function bytesOf(dataUrl: string): ArrayBuffer {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/**
 * 游戏中心的音频引擎，一个窗口一个。
 * 音效走 Web Audio（解码内嵌的数据，延迟低、能叠播）；背景音乐用一个音频元素边读边放，
 * 直接改元素音量做淡入淡出和压低，不接进 AudioContext。
 * 任何素材出错都只让那一个声音不响，不抛错、不重试。
 */
export function createGameAudio<Cue extends string = SfxCue>(options: {
  sfx: Record<Cue, string>;
  sfxGain?: Partial<Record<Cue, number>>;
  music: Record<string, string>;
  settings: GameAudioSettings;
}): GameAudio<Cue> {
  let settings = options.settings;
  let disposed = false;
  let context: AudioContext | null | undefined;
  let sfxOutput: GainNode | undefined;
  const buffers = new Map<Cue, Promise<AudioBuffer | null>>();

  const channels = new Map<string, MusicChannel>();
  let current: string | null = null;
  const ducking = new Set<DuckReason>();
  let duckLevel = 1;
  let hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  let timer: number | undefined;

  function audioContext(): AudioContext | null {
    if (context !== undefined) return context;
    try {
      context = typeof AudioContext === 'undefined' ? null : new AudioContext();
    } catch {
      context = null;
    }
    if (context) {
      sfxOutput = context.createGain();
      sfxOutput.gain.value = settings.sfxVolume;
      sfxOutput.connect(context.destination);
    }
    return context;
  }

  function buffer(cue: Cue, ctx: AudioContext): Promise<AudioBuffer | null> {
    let loaded = buffers.get(cue);
    if (!loaded) {
      loaded = ctx.decodeAudioData(bytesOf(options.sfx[cue])).catch(() => null);
      buffers.set(cue, loaded);
    }
    return loaded;
  }

  function play(cue: Cue): void {
    if (disposed || !settings.sfx || settings.sfxVolume <= 0 || hidden) return;
    const ctx = audioContext();
    if (!ctx || !sfxOutput) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    void buffer(cue, ctx).then((decoded) => {
      if (!decoded || disposed || !sfxOutput || !settings.sfx || !settings.sfxVolume || hidden)
        return;
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      const gain = ctx.createGain();
      gain.gain.value = options.sfxGain?.[cue] ?? 1;
      source.connect(gain).connect(sfxOutput);
      source.start();
    });
  }

  function channel(track: string): MusicChannel | undefined {
    const existing = channels.get(track);
    if (existing) return existing;
    const url = options.music[track];
    if (!url || typeof Audio === 'undefined') return undefined;
    const element = new Audio(url);
    element.loop = true;
    element.preload = 'auto';
    element.volume = 0;
    const created: MusicChannel = { element, level: 0, want: 0, failed: false, starting: false };
    element.addEventListener('error', () => {
      created.failed = true;
    });
    channels.set(track, created);
    return created;
  }

  /** 音乐该不该出声：开了音乐、音量大于 0、窗口可见。 */
  function audible(): boolean {
    return settings.music && settings.musicVolume > 0 && !hidden;
  }

  function step(): void {
    const fade = STEP_MS / 1000 / FADE_SECONDS;
    const duckTarget = ducking.size > 0 ? DUCK_LEVEL : 1;
    duckLevel =
      duckLevel < duckTarget
        ? Math.min(duckTarget, duckLevel + fade)
        : Math.max(duckTarget, duckLevel - fade);
    let moving = duckLevel !== duckTarget;
    for (const [track, item] of channels) {
      item.want = track === current && audible() && !item.failed ? 1 : 0;
      item.level =
        item.level < item.want
          ? Math.min(item.want, item.level + fade)
          : Math.max(item.want, item.level - fade);
      if (item.level !== item.want) moving = true;
      item.element.volume = Math.min(1, Math.max(0, settings.musicVolume * duckLevel * item.level));
      if (item.want === 1 && item.element.paused && !item.failed && !item.starting) {
        item.starting = true;
        item.element
          .play()
          .catch((error: unknown) => {
            // 还没开始放就被 pause() 打断（例如开发模式 StrictMode 的“挂载—卸载—再挂载”，
            // 或刚打开游戏就退回主屏）会得到 AbortError，这不是素材坏了，下次照常再放。
            // 只有素材读不出来、格式不支持这类错误才不再尝试。
            if ((error as { name?: unknown } | null)?.name !== 'AbortError') item.failed = true;
          })
          .finally(() => {
            item.starting = false;
            // play() 结束时想要的状态可能已经变了（比如又切回来了），再推进一次。
            kick();
          });
      }
      if (item.level === 0 && item.want === 0 && !item.element.paused) {
        item.element.pause();
        // 换掉的曲子下次从头放；只是暂时听不见（隐藏、关掉）的保留位置。
        if (track !== current) item.element.currentTime = 0;
      }
    }
    if (!moving && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  function kick(): void {
    if (disposed) return;
    step();
    if (timer === undefined) timer = window.setInterval(step, STEP_MS);
  }

  function onVisibility(): void {
    hidden = document.visibilityState === 'hidden';
    kick();
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

  return {
    play,
    music(track) {
      if (disposed) return;
      current = track;
      if (track) channel(track);
      kick();
    },
    duck(reason, on) {
      if (disposed) return;
      if (on) ducking.add(reason);
      else ducking.delete(reason);
      kick();
    },
    apply(next) {
      if (disposed) return;
      settings = next;
      if (sfxOutput && context)
        sfxOutput.gain.setTargetAtTime(next.sfx ? next.sfxVolume : 0, context.currentTime, 0.05);
      kick();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisibility);
      for (const item of channels.values()) {
        item.element.pause();
        item.element.removeAttribute('src');
        item.element.load();
      }
      channels.clear();
      buffers.clear();
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}
