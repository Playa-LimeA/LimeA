import assert from 'node:assert/strict';
import test from 'node:test';
import {
  drawGuessCues,
  undercoverCues,
  type DrawGuessCueState,
  type UndercoverCueState,
} from './audio-cues.ts';
import { DEFAULT_AUDIO_SETTINGS, parseAudioSettings } from './audio-settings.ts';

const idle: UndercoverCueState = {
  beatKey: '0:0:thinking',
  beat: 'thinking',
  stage: 'describe',
  turnId: null,
  remaining: null,
};

test('谁是卧底：第一帧只记录不响，回到暂停的对局即使正轮到用户或已结算也不补响', () => {
  assert.deepEqual(undercoverCues(undefined, { ...idle, turnId: 3, remaining: 4 }), []);
  assert.deepEqual(
    undercoverCues(undefined, { ...idle, beatKey: '0:9:over', beat: 'over', userWon: true }),
    [],
  );
});

test('谁是卧底：每一拍只响一次，出局按身份、结束按胜负区分', () => {
  const deal = { ...idle, beatKey: '0:0:deal', beat: 'deal' };
  assert.deepEqual(undercoverCues(idle, deal), ['deal']);
  assert.deepEqual(undercoverCues(deal, deal), [], '同一拍重复渲染不再响');

  const tally = { ...idle, beatKey: '0:8:tally', beat: 'tally', stage: 'vote' };
  assert.deepEqual(undercoverCues({ ...idle, stage: 'vote' }, tally), ['tally']);
  assert.deepEqual(
    undercoverCues(tally, { ...tally, beatKey: '0:9:out', beat: 'out', outRole: 'undercover' }),
    ['out-undercover'],
  );
  assert.deepEqual(
    undercoverCues(tally, { ...tally, beatKey: '0:9:out', beat: 'out', outRole: 'civilian' }),
    ['out-civilian'],
  );
  assert.deepEqual(undercoverCues(tally, { ...tally, beatKey: '0:9:tied', beat: 'tied' }), ['tie']);
  assert.deepEqual(
    undercoverCues(tally, { ...tally, beatKey: '0:9:over', beat: 'over', userWon: false }),
    ['lose'],
  );
});

test('谁是卧底：阶段切换按展示状态 stage 判断，和更具体的音效不叠响', () => {
  assert.deepEqual(undercoverCues(idle, { ...idle, stage: 'statement' }), ['stage']);
  assert.deepEqual(
    undercoverCues(idle, { ...idle, stage: 'vote', beatKey: '0:5:tally', beat: 'tally' }),
    ['tally'],
  );
  assert.deepEqual(
    undercoverCues(idle, { ...idle, stage: 'statement', turnId: 4, remaining: 30 }),
    ['your-turn'],
  );
});

test('谁是卧底：轮到你响一次，剩 5 秒起每秒一声，最多 5 声', () => {
  const turn = { ...idle, turnId: 2, remaining: 30 };
  assert.deepEqual(undercoverCues(idle, turn), ['your-turn']);
  let prev = turn;
  let ticks = 0;
  for (let remaining = 29; remaining >= 0; remaining -= 1) {
    const next = { ...turn, remaining };
    ticks += undercoverCues(prev, next).filter((cue) => cue === 'tick').length;
    assert.deepEqual(undercoverCues(next, next), [], '同一秒重复渲染不再响');
    prev = next;
  }
  assert.equal(ticks, 5);
});

const drawing: DrawGuessCueState = {
  finished: false,
  round: 0,
  phase: 'drawing',
  remaining: 60,
  correct: [],
};

test('你画我猜：第一帧不响；开画、揭晓、结算各响一次', () => {
  assert.deepEqual(drawGuessCues(undefined, drawing), []);
  assert.deepEqual(drawGuessCues({ ...drawing, phase: 'choosing' }, drawing), ['round-start']);
  assert.deepEqual(drawGuessCues(drawing, { ...drawing, phase: 'reveal', remaining: null }), [
    'reveal',
  ]);
  assert.deepEqual(drawGuessCues(drawing, { ...drawing, finished: true }), ['fanfare']);
  assert.deepEqual(
    drawGuessCues({ ...drawing, finished: true }, { ...drawing, finished: true }),
    [],
  );
});

test('你画我猜：只对新出现的猜中条目响，用户猜中优先', () => {
  const one = { ...drawing, correct: [{ id: 'f1', self: false }] };
  assert.deepEqual(drawGuessCues(drawing, one), ['correct']);
  assert.deepEqual(drawGuessCues(one, one), [], '已经响过的条目不再响');
  assert.deepEqual(
    drawGuessCues(one, {
      ...one,
      correct: [...one.correct, { id: 'f2', self: true }, { id: 'f3', self: false }],
    }),
    ['correct-self'],
  );
});

test('你画我猜：作画剩 10 秒起每秒一声，最多 10 声', () => {
  let prev = { ...drawing, remaining: 20 };
  let ticks = 0;
  for (let remaining = 19; remaining >= 0; remaining -= 1) {
    const next = { ...drawing, remaining };
    ticks += drawGuessCues(prev, next).filter((cue) => cue === 'tick').length;
    prev = next;
  }
  assert.equal(ticks, 10);
});

test('声音设置：缺项、类型不对、超范围、坏 JSON 都回到默认值', () => {
  assert.deepEqual(parseAudioSettings(null), DEFAULT_AUDIO_SETTINGS);
  assert.deepEqual(parseAudioSettings('{坏的'), DEFAULT_AUDIO_SETTINGS);
  assert.deepEqual(
    parseAudioSettings(
      JSON.stringify({ sfx: false, sfxVolume: 2, music: 'yes', musicVolume: 0.5 }),
    ),
    { ...DEFAULT_AUDIO_SETTINGS, sfx: false, musicVolume: 0.5 },
  );
});
