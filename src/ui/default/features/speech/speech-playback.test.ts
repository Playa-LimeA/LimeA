import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  SpeechApi,
  SpeechEvent,
  StartSpeechInput,
} from '../../../../shared/contracts/speech.ts';
import { createSpeechPlayback } from './speech-playback.ts';

function fixture(source: () => MediaSource | null = () => null) {
  let listener: ((event: SpeechEvent) => void) | undefined;
  const started: StartSpeechInput[] = [];
  const cancelled: string[] = [];
  const revoked: string[] = [];
  let reads = 0;
  let subscriptions = 0;
  const audios: {
    paused: boolean;
    onended: (() => void) | null;
    onerror: (() => void) | null;
    play: () => Promise<void>;
    pause: () => void;
    removeAttribute: () => void;
    load: () => void;
    preload: string;
  }[] = [];
  const api = {
    async startSpeech(input: StartSpeechInput) {
      started.push(input);
      return { requestId: input.requestId };
    },
    async cancelSpeech(id: string) {
      cancelled.push(id);
    },
    async getSpeechAudio() {
      reads++;
      return { base64: 'AQID' };
    },
    onSpeechEvent(fn: (event: SpeechEvent) => void) {
      subscriptions++;
      listener = fn;
      return () => {
        subscriptions--;
        listener = undefined;
      };
    },
  } as unknown as SpeechApi;
  const playback = createSpeechPlayback(api, {
    source,
    id: () => crypto.randomUUID(),
    url: () => 'blob:' + crypto.randomUUID(),
    revoke: (url) => revoked.push(url),
    audio: () => {
      const audio = {
        paused: true,
        onended: null,
        onerror: null,
        preload: '',
        async play() {
          this.paused = false;
        },
        pause() {
          this.paused = true;
        },
        removeAttribute() {},
        load() {},
      };
      audios.push(audio);
      return audio as unknown as HTMLAudioElement;
    },
  });
  return {
    playback,
    started,
    cancelled,
    revoked,
    audios,
    emit(event: SpeechEvent) {
      listener?.(event);
    },
    reads: () => reads,
    subscriptions: () => subscriptions,
  };
}
const settle = () => new Promise((r) => setImmediate(r));

test('不支持分块播放时使用同一请求的缓存音频，暂停和继续不重新合成', async () => {
  const f = fixture();
  const input = { text: '你好', sessionId: 'session', messageId: 'message' };
  await f.playback.play(input);
  assert.equal(f.playback.getSnapshot().status, 'synthesizing');
  f.emit({
    requestId: f.started[0].requestId,
    type: 'complete',
    cacheKey: 'a'.repeat(64),
    cached: false,
  });
  await settle();
  assert.equal(f.playback.getSnapshot().status, 'playing');
  await f.playback.toggle(input);
  assert.equal(f.playback.getSnapshot().status, 'paused');
  await f.playback.toggle(input);
  assert.equal(f.playback.getSnapshot().status, 'playing');
  assert.equal(f.started.length, 1);
  assert.equal(f.reads(), 1);
  f.audios[0].onended?.();
  assert.equal(f.playback.getSnapshot().status, 'complete');
  await f.playback.dispose();
  assert.equal(f.subscriptions(), 0);
  assert.equal(f.revoked.length, 1);
});

test('切换朗读目标会取消旧请求，晚到结果不会抢占新目标', async () => {
  const f = fixture();
  await f.playback.play({ text: '旧', messageId: 'one', sessionId: 's' });
  const old = f.started[0].requestId;
  await f.playback.play({ text: '新', messageId: 'two', sessionId: 's' });
  assert.deepEqual(f.cancelled, [old]);
  f.emit({ requestId: old, type: 'complete', cacheKey: 'a'.repeat(64), cached: false });
  await settle();
  assert.equal(f.reads(), 0);
  assert.equal(f.playback.getSnapshot().target, 'two');
  await f.playback.stop();
  assert.equal(f.playback.getSnapshot().status, 'idle');
  assert.equal(f.cancelled.length, 2);
});

test('卸载后重新接入能继续使用，避免开发模式的重复挂载使播放器永久关闭', async () => {
  const f = fixture();
  await f.playback.play({ text: '第一次' });
  await f.playback.dispose();
  f.playback.connect();
  await f.playback.play({ text: '第二次' });
  assert.equal(f.started.length, 2);
  assert.equal(f.subscriptions(), 1);
  await f.playback.dispose();
});

test('供应商失败后不自动重试付费请求', async () => {
  const f = fixture();
  await f.playback.play({ text: '你好' });
  f.emit({ requestId: f.started[0].requestId, type: 'error', code: 'minimax-1008' });
  await settle();
  assert.equal(f.playback.getSnapshot().status, 'error');
  assert.equal(f.started.length, 1);
  assert.equal(f.reads(), 0);
});

test('分块播放按序追加，解码失败回退同一请求的完整缓存', async () => {
  const appended: number[][] = [];
  let ended = 0;
  const buffer = {
    updating: false,
    onupdateend: null as (() => void) | null,
    appendBuffer(value: Uint8Array) {
      this.updating = true;
      appended.push([...value]);
      queueMicrotask(() => {
        this.updating = false;
        this.onupdateend?.();
      });
    },
  };
  const source = Object.assign(new EventTarget(), {
    readyState: 'open',
    addSourceBuffer: () => buffer,
    endOfStream() {
      ended++;
      this.readyState = 'ended';
    },
  });
  const f = fixture(() => source as unknown as MediaSource);
  await f.playback.play({ text: '分块朗读' });
  source.dispatchEvent(new Event('sourceopen'));
  const requestId = f.started[0].requestId;
  f.emit({ requestId, type: 'chunk', base64: 'AQI=' });
  f.emit({ requestId, type: 'chunk', base64: 'AwQ=' });
  await settle();
  assert.deepEqual(appended, [
    [1, 2],
    [3, 4],
  ]);
  assert.equal(f.playback.getSnapshot().status, 'playing');
  f.emit({ requestId, type: 'complete', cacheKey: 'a'.repeat(64), cached: false });
  assert.equal(ended, 1);
  assert.equal(f.reads(), 0);
  f.audios[0].onerror?.();
  await settle();
  assert.equal(f.reads(), 1);
  assert.equal(f.started.length, 1);
  assert.equal(f.playback.getSnapshot().status, 'playing');
  await f.playback.dispose();
});

const done = (f: ReturnType<typeof fixture>, index: number) => {
  f.emit({
    requestId: f.started[index].requestId,
    type: 'complete',
    cacheKey: String(index).repeat(64),
    cached: false,
  });
};
const part = (partId: string) => ({
  text: partId,
  sessionId: 'session',
  messageId: 'message',
  partId,
  automatic: true,
});

test('自动朗读按入队顺序逐段播放，前一段播完才请求下一段', async () => {
  const f = fixture();
  await f.playback.enqueue(part('a'));
  await f.playback.enqueue(part('b'));
  await f.playback.enqueue(part('c'));
  assert.deepEqual(
    f.started.map((s) => s.partId),
    ['a'],
  );
  done(f, 0);
  await settle();
  f.audios[0].onended?.();
  await settle();
  assert.deepEqual(
    f.started.map((s) => s.partId),
    ['a', 'b'],
  );
  done(f, 1);
  await settle();
  f.audios[1].onended?.();
  await settle();
  assert.deepEqual(
    f.started.map((s) => s.partId),
    ['a', 'b', 'c'],
  );
  await f.playback.dispose();
});

test('自动朗读中某段失败时跳到下一段', async () => {
  const f = fixture();
  await f.playback.enqueue(part('a'));
  await f.playback.enqueue(part('b'));
  f.emit({ requestId: f.started[0].requestId, type: 'error', code: 'speech-timeout' });
  await settle();
  assert.deepEqual(
    f.started.map((s) => s.partId),
    ['a', 'b'],
  );
  assert.equal(f.playback.getSnapshot().status, 'synthesizing');
  await f.playback.dispose();
});

test('停止和手动播放清空自动队列，旧请求事件不影响新音频', async () => {
  const f = fixture();
  await f.playback.enqueue(part('a'));
  await f.playback.enqueue(part('b'));
  await f.playback.stop();
  await settle();
  assert.equal(f.started.length, 1);
  assert.equal(f.playback.getSnapshot().status, 'idle');

  await f.playback.enqueue(part('c'));
  await f.playback.enqueue(part('d'));
  const first = f.started[1].requestId;
  await f.playback.play({ text: '手动', sessionId: 'session', messageId: 'other' });
  assert.equal(f.started[2].messageId, 'other');
  f.emit({ requestId: first, type: 'error', code: 'speech-timeout' });
  done(f, 2);
  await settle();
  f.audios.at(-1)?.onended?.();
  await settle();
  assert.equal(f.started.length, 3, '被清空的自动队列不再请求');
  await f.playback.dispose();
});

test('用户手动播放时丢弃自动入队', async () => {
  const f = fixture();
  await f.playback.play({ text: '手动', sessionId: 'session', messageId: 'manual' });
  assert.equal(await f.playback.enqueue(part('a')), false);
  assert.equal(f.started.length, 1);
  await f.playback.dispose();
});

test('渲染端播放失败推进队列时先等待上一请求取消完成，避免并发撞上后台忙碌态', async () => {
  const events: string[] = [];
  let releaseCancel: (() => void) | undefined;
  let listener: ((event: SpeechEvent) => void) | undefined;
  let attempt = 0;
  const api = {
    async startSpeech(input: StartSpeechInput) {
      events.push(`start:${input.partId}`);
      return { requestId: input.requestId };
    },
    async cancelSpeech(id: string) {
      events.push(`cancel:start:${id}`);
      if (id === 'req-1')
        await new Promise<void>((resolve) => {
          releaseCancel = resolve;
        });
      events.push(`cancel:done:${id}`);
    },
    async getSpeechAudio() {
      return { base64: 'AQID' };
    },
    onSpeechEvent(fn: (event: SpeechEvent) => void) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
  } as unknown as SpeechApi;
  let seq = 0;
  const playback = createSpeechPlayback(api, {
    source: () => null,
    id: () => `req-${++seq}`,
    url: () => 'blob:test',
    revoke: () => {},
    audio: () =>
      ({
        paused: true,
        onended: null,
        onerror: null,
        preload: '',
        async play() {
          if (++attempt === 1) throw new Error('NotAllowedError');
        },
        pause() {},
        removeAttribute() {},
        load() {},
      }) as unknown as HTMLAudioElement,
  });
  await playback.enqueue(part('a'));
  await playback.enqueue(part('b'));
  listener?.({ requestId: 'req-1', type: 'complete', cacheKey: '0'.repeat(64), cached: false });
  await settle();
  assert.deepEqual(events, ['start:a', 'cancel:start:req-1']);
  releaseCancel?.();
  await settle();
  assert.deepEqual(events, ['start:a', 'cancel:start:req-1', 'cancel:done:req-1', 'start:b']);
  await playback.dispose();
});
