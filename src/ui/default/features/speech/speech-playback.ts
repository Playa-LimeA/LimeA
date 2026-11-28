// 缓冲、MediaSource 分块播放与取消代次沿用 Cyrene-Agent 的 tts-playback 设计（MIT）。
import type {
  SpeechApi,
  SpeechEvent,
  StartSpeechInput,
} from '../../../../shared/contracts/speech.ts';
import { SPEECH_MAX_AUDIO_BYTES } from '../../../../shared/contracts/speech.ts';
import { speechErrorCode } from '../../../../shared/contracts/speech-error.ts';
export interface SpeechPlaybackState {
  target: string | null;
  status: 'idle' | 'synthesizing' | 'playing' | 'paused' | 'complete' | 'error';
  error?: string;
}
export type SpeechPlaybackInput = Omit<StartSpeechInput, 'requestId'>;
export interface SpeechPlaybackEnvironment {
  audio: (url: string) => HTMLAudioElement;
  source: () => MediaSource | null;
  url: (value: Blob | MediaSource) => string;
  revoke: (url: string) => void;
  id: () => string;
}
const environment: SpeechPlaybackEnvironment = {
  audio: (url) => new Audio(url),
  source: () =>
    typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg')
      ? new MediaSource()
      : null,
  url: (value) => URL.createObjectURL(value),
  revoke: (value) => URL.revokeObjectURL(value),
  id: () => crypto.randomUUID(),
};
export function createSpeechPlayback(api: SpeechApi, env: SpeechPlaybackEnvironment = environment) {
  let state: SpeechPlaybackState = { target: null, status: 'idle' };
  const listeners = new Set<() => void>();
  let generation = 0;
  let requestId: string | undefined;
  let off: (() => void) | undefined;
  let audio: HTMLAudioElement | undefined;
  let url: string | undefined;
  let source: MediaSource | null = null;
  let buffer: SourceBuffer | null = null;
  let queue: Uint8Array<ArrayBuffer>[] = [];
  let queueBytes = 0;
  let completeKey: string | undefined;
  let streaming = false;
  let started = false;
  let fullPlayback = false;
  let disposed = false;
  // 自动朗读的顺序队列：仅自动条目入队；任何手动操作、停止或销毁都会清空。
  let pending: SpeechPlaybackInput[] = [];
  let starting = false;
  let currentAutomatic = false;
  let cancelling: Promise<void> | undefined;
  const cancelActive = (id: string | undefined) => {
    if (!id) return cancelling;
    const task = (cancelling ?? Promise.resolve()).then(() => api.cancelSpeech(id).catch(() => {}));
    const tracked = task.finally(() => {
      if (cancelling === tracked) cancelling = undefined;
    });
    cancelling = tracked;
    return tracked;
  };
  const advance = () => {
    const next = pending.shift();
    if (next && !disposed) void begin(next);
  };
  const publish = (value: SpeechPlaybackState) => {
    state = value;
    for (const listener of listeners) listener();
  };
  const release = () => {
    if (buffer) buffer.onupdateend = null;
    if (audio) {
      audio.pause();
      audio.onended = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
    }
    if (url) env.revoke(url);
    audio = undefined;
    url = undefined;
    source = null;
    buffer = null;
    queue = [];
    queueBytes = 0;
  };
  const fail = (code: string) => {
    const id = requestId;
    requestId = undefined;
    generation++;
    release();
    void cancelActive(id);
    publish({ target: state.target, status: 'error', error: code });
    advance();
  };
  const playAudio = async (element: HTMLAudioElement, epoch: number) => {
    try {
      await element.play();
      if (epoch === generation && element === audio)
        publish({ target: state.target, status: 'playing' });
    } catch {
      if (epoch === generation) fail('speech-playback-failed');
    }
  };
  const setupAudio = (value: Blob | MediaSource, epoch: number) => {
    url = env.url(value);
    const element = env.audio(url);
    audio = element;
    element.preload = 'auto';
    element.onended = () => {
      if (epoch === generation && audio === element) {
        requestId = undefined;
        publish({ target: state.target, status: 'complete' });
        advance();
      }
    };
    element.onerror = () => {
      if (epoch !== generation || audio !== element) return;
      if (fullPlayback) fail('speech-playback-failed');
      else {
        streaming = false;
        release();
        if (completeKey) void playFull(completeKey, epoch);
      }
    };
    return element;
  };
  const playFull = async (key: string, epoch: number) => {
    if (fullPlayback || epoch !== generation) return;
    fullPlayback = true;
    streaming = false;
    release();
    try {
      const result = await api.getSpeechAudio(key);
      if (epoch !== generation) return;
      const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
      if (bytes.byteLength > SPEECH_MAX_AUDIO_BYTES) throw new Error('too-large');
      const element = setupAudio(
        new Blob([bytes], { type: result.format === 'wav' ? 'audio/wav' : 'audio/mpeg' }),
        epoch,
      );
      await playAudio(element, epoch);
    } catch (error) {
      if (epoch === generation) fail(speechErrorCode(error));
    }
  };
  const pump = (epoch: number) => {
    if (epoch !== generation || !buffer || buffer.updating || !streaming) return;
    const chunk = queue.shift();
    if (chunk) {
      queueBytes -= chunk.byteLength;
      try {
        buffer.appendBuffer(chunk);
      } catch {
        streaming = false;
        release();
        if (completeKey) void playFull(completeKey, epoch);
      }
    } else if (completeKey && source?.readyState === 'open') {
      try {
        source.endOfStream();
      } catch {
        streaming = false;
        void playFull(completeKey, epoch);
      }
    }
  };
  const receive = (event: SpeechEvent) => {
    if (event.requestId !== requestId) return;
    const epoch = generation;
    if (event.type === 'error') {
      fail(event.code);
      return;
    }
    if (event.type === 'cancelled') {
      generation++;
      requestId = undefined;
      release();
      publish({ target: null, status: 'idle' });
      advance();
      return;
    }
    if (event.type === 'complete') {
      completeKey = event.cacheKey;
      if (!streaming || !buffer || !started) void playFull(event.cacheKey, epoch);
      else pump(epoch);
      return;
    }
    if (event.type !== 'chunk' || !streaming) return;
    const chunk = Uint8Array.from(atob(event.base64), (c) => c.charCodeAt(0));
    queueBytes += chunk.byteLength;
    if (queueBytes > SPEECH_MAX_AUDIO_BYTES) {
      streaming = false;
      release();
      return;
    }
    queue.push(chunk);
    pump(epoch);
  };
  const begin = async (input: SpeechPlaybackInput) => {
    const epoch = ++generation;
    starting = true;
    currentAutomatic = Boolean(input.automatic);
    const previous = requestId;
    requestId = undefined;
    release();
    const pendingCancel = cancelActive(previous);
    if (pendingCancel) await pendingCancel;
    if (epoch !== generation || disposed) {
      if (epoch === generation) starting = false;
      return;
    }
    off ??= api.onSpeechEvent(receive);
    requestId = env.id();
    completeKey = undefined;
    started = false;
    fullPlayback = false;
    starting = false;
    publish({ target: input.messageId ?? 'preview', status: 'synthesizing' });
    source = env.source();
    streaming = Boolean(source);
    if (source) {
      const media = source;
      const element = setupAudio(media, epoch);
      media.addEventListener(
        'sourceopen',
        () => {
          if (epoch !== generation || source !== media) return;
          try {
            buffer = media.addSourceBuffer('audio/mpeg');
            buffer.onupdateend = () => {
              if (epoch !== generation) return;
              if (!started) {
                started = true;
                void playAudio(element, epoch);
              }
              pump(epoch);
            };
            pump(epoch);
          } catch {
            streaming = false;
            release();
            if (completeKey) void playFull(completeKey, epoch);
          }
        },
        { once: true },
      );
    }
    try {
      await api.startSpeech({ ...input, requestId });
    } catch (error) {
      if (epoch !== generation) return;
      const code = speechErrorCode(error);
      if (code === 'speech-cancelled') {
        generation++;
        requestId = undefined;
        release();
        publish({ target: null, status: 'idle' });
        advance();
      } else {
        fail(code);
      }
    }
  };
  /** 手动播放：取代自动队列。 */
  const play = (input: SpeechPlaybackInput) => {
    pending = [];
    return begin(input);
  };
  return {
    connect() {
      disposed = false;
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    play,
    /** 自动朗读入队：空闲时立即播放，否则排在当前自动朗读之后；用户手动播放时丢弃。 */
    async enqueue(input: SpeechPlaybackInput): Promise<boolean> {
      const idle = !starting && ['idle', 'complete', 'error'].includes(state.status);
      if (idle) {
        await begin({ ...input, automatic: true });
        return true;
      }
      if (!currentAutomatic) return false;
      pending.push({ ...input, automatic: true });
      return true;
    },
    async toggle(input: SpeechPlaybackInput) {
      if (state.target === (input.messageId ?? 'preview')) {
        if (state.status === 'synthesizing') {
          await this.stop();
          return;
        }
        if (state.status === 'playing' && audio) {
          audio.pause();
          publish({ target: state.target, status: 'paused' });
          return;
        }
        if (state.status === 'paused' && audio) {
          await playAudio(audio, generation);
          return;
        }
      }
      await play(input);
    },
    async stop() {
      pending = [];
      starting = false;
      const id = requestId;
      generation++;
      requestId = undefined;
      release();
      publish({ target: null, status: 'idle' });
      const pendingCancel = cancelActive(id);
      if (pendingCancel) await pendingCancel;
    },
    async dispose() {
      disposed = true;
      off?.();
      off = undefined;
      await this.stop();
    },
  };
}
