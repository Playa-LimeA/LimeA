import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_AUDIO_SETTINGS } from './audio-settings.ts';
import { createGameAudio } from './game-audio.ts';

/** 只模拟音乐用到的那部分音频元素：play() 的结果由测试决定。 */
class FakeAudio {
  static created: FakeAudio[] = [];
  static outcomes: (string | null)[] = [];
  loop = false;
  preload = '';
  volume = 1;
  paused = true;
  currentTime = 0;
  plays = 0;
  readonly src: string;
  constructor(src: string) {
    this.src = src;
    FakeAudio.created.push(this);
  }
  addEventListener() {}
  removeAttribute() {}
  load() {}
  pause() {
    this.paused = true;
  }
  play(): Promise<void> {
    this.plays += 1;
    const outcome = FakeAudio.outcomes.shift() ?? null;
    if (outcome) return Promise.reject(Object.assign(new Error(outcome), { name: outcome }));
    this.paused = false;
    return Promise.resolve();
  }
}

function setup(outcomes: (string | null)[]) {
  FakeAudio.created = [];
  FakeAudio.outcomes = outcomes;
  Object.assign(globalThis, {
    window: globalThis,
    Audio: FakeAudio,
    document: {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
    },
  });
  return createGameAudio({
    sfx: {} as never,
    music: { 'draw-guess': 'draw-guess.ogg' },
    settings: DEFAULT_AUDIO_SETTINGS,
  });
}

const settle = () => new Promise((done) => setTimeout(done, 120));

test('背景音乐：play() 被 pause() 打断（AbortError）后会再放，不当成素材坏了', async () => {
  const audio = setup(['AbortError']);
  audio.music('draw-guess');
  await settle();
  const element = FakeAudio.created[0]!;
  assert.equal(element.plays, 2, '被打断后又发起了一次播放');
  assert.equal(element.paused, false, '最终在播放');
  audio.dispose();
});

test('背景音乐：素材读不出来（NotSupportedError）时不再反复尝试', async () => {
  const audio = setup(['NotSupportedError']);
  audio.music('draw-guess');
  await settle();
  const element = FakeAudio.created[0]!;
  assert.equal(element.plays, 1);
  assert.equal(element.paused, true);
  audio.dispose();
});
