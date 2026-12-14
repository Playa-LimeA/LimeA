import assert from 'node:assert/strict';
import test from 'node:test';
import type { GameSpeechEvent } from '../../../shared/contracts/game-center.ts';
import { createGameSpeech, type GameSpeechPort } from './game-speech.ts';

const PROFILE = '11111111-1111-4111-8111-111111111111';

function fixture(overrides: Partial<GameSpeechPort> = {}) {
  const started: { requestId: string; text: string; profileId: string }[] = [];
  const cancelled: string[] = [];
  const emitted: GameSpeechEvent[] = [];
  let next = 0;
  const port: GameSpeechPort = {
    library: async () => ({
      enabled: true,
      profiles: [{ profileId: PROFILE, name: '温柔少女' }],
      characterBindings: { aoi: PROFILE },
    }),
    start: async (input) => {
      started.push(input);
    },
    cancel: async (requestId) => {
      cancelled.push(requestId);
    },
    audio: async (cacheKey) => ({
      base64: Buffer.from(cacheKey).toString('base64'),
      format: 'mp3',
    }),
    ...overrides,
  };
  const speech = createGameSpeech({
    port,
    emit: (event) => emitted.push(event),
    id: () => `00000000-0000-4000-8000-00000000000${next++}`,
  });
  return { speech, started, cancelled, emitted };
}

test('朗读：编号由后台生成，文本和音色按角色绑定取，主窗口的事件不被认领', async () => {
  const { speech, started, emitted } = fixture();
  const requestId = await speech.speak({ characterId: 'aoi', text: '过年一家人一起包' });
  assert.equal(requestId, '00000000-0000-4000-8000-000000000000');
  assert.deepEqual(started, [{ requestId, text: '过年一家人一起包', profileId: PROFILE }]);

  // 主窗口自己的请求编号不归游戏中心。
  assert.equal(speech.route({ requestId: 'main-window', type: 'cancelled' }), false);
  // 游戏中心的事件改推给游戏中心窗口，且不带缓存编号。
  assert.equal(
    speech.route({ requestId, type: 'complete', cacheKey: 'a'.repeat(64), cached: false }),
    true,
  );
  assert.deepEqual(emitted, [{ requestId, type: 'complete' }]);

  const audio = await speech.audio(requestId);
  assert.equal(Buffer.from(audio.base64, 'base64').toString(), 'a'.repeat(64));
  // 取回一次后就删掉，不能重复取。
  await assert.rejects(speech.audio(requestId), { code: 'game-speech-failed' });
});

test('朗读：只能停止和取回自己生成的编号；停止后迟到的事件仍被认领、不再转发', async () => {
  const { speech, cancelled, emitted } = fixture();
  await speech.stop('22222222-2222-4222-8222-222222222222');
  assert.deepEqual(cancelled, [], '不是游戏中心发起的编号不会被取消');
  await assert.rejects(speech.audio('22222222-2222-4222-8222-222222222222'), {
    code: 'game-speech-failed',
  });

  const requestId = await speech.speak({ characterId: 'aoi', text: '蘸醋最好吃' });
  await speech.stop(requestId);
  assert.deepEqual(cancelled, [requestId], '按编号取消，不发不带编号的取消');
  assert.equal(speech.route({ requestId, type: 'cancelled' }), true, '迟到事件不流到主窗口');
  assert.deepEqual(emitted, [], '已停止的请求不再推送');
});

test('朗读：未开启、未绑定音色、合成槽被占时各自返回明确错误', async () => {
  const off = fixture({
    library: async () => ({ enabled: false, profiles: [], characterBindings: {} }),
  });
  await assert.rejects(off.speech.speak({ characterId: 'aoi', text: '一句话' }), {
    code: 'game-speech-unavailable',
  });

  const { speech } = fixture();
  await assert.rejects(speech.speak({ characterId: 'jay', text: '一句话' }), {
    code: 'game-speech-no-voice',
  });

  const busy = fixture({
    start: async () => {
      throw Object.assign(new Error('speech-busy'), { code: 'speech-busy' });
    },
  });
  await assert.rejects(busy.speech.speak({ characterId: 'aoi', text: '一句话' }), {
    code: 'game-speech-busy',
  });
  // 被拒绝的请求不留下记录，之后的事件不会被认成游戏中心的。
  assert.equal(
    busy.speech.route({ requestId: '00000000-0000-4000-8000-000000000000', type: 'cancelled' }),
    true,
  );
  assert.deepEqual(busy.emitted, []);
});

test('朗读：音色列表只返回传入的角色，关窗时取消全部进行中的朗读', async () => {
  const { speech, cancelled } = fixture();
  assert.deepEqual(await speech.voices(['aoi', 'jay']), {
    enabled: true,
    voices: { aoi: '温柔少女', jay: null },
  });
  const first = await speech.speak({ characterId: 'aoi', text: '第一句' });
  const second = await speech.speak({ characterId: 'aoi', text: '第二句' });
  await speech.stopAll();
  assert.deepEqual(cancelled.sort(), [first, second].sort());
});
