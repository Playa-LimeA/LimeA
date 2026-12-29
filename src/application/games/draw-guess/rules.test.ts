import assert from 'node:assert/strict';
import test from 'node:test';
import { aiStrokesSchema, MAX_FIRST_STROKES, toCanvasShapes } from './ai-strokes.ts';
import { checkCharacterLine, emptyPacing, recordLine } from './chat.ts';
import {
  applyAiDrawing,
  applyExtra,
  chooseWord,
  createMatch,
  dueTasks,
  guess,
  limitOf,
  pause,
  resume,
  revealedHint,
  skipRound,
  tick,
  userChat,
  characterLine,
  markDrawRequested,
  setExtraStatus,
  type MatchState,
  type SeatState,
} from './rules.ts';
import { buildTimeline, FIRST_DURATION } from './timeline.ts';
import { createRng } from '../kernel/rng.ts';
import { WORDS } from './words.ts';

const SEATS: SeatState[] = [
  { id: 'u', kind: 'user', name: '你', color: '#ff5d8f' },
  { id: 'a', kind: 'character', characterId: 'c-a', name: '小葵', color: '#ffb547' },
  { id: 'b', kind: 'character', characterId: 'c-b', name: '阿杰', color: '#4fd1c5' },
];
const T0 = 1_000_000;
const at = (seconds: number) => T0 + seconds * 1000;

/** 找一个让用户先画的种子，便于测试。 */
function userFirst(seats = SEATS, drawsEach: 1 | 2 = 1): MatchState {
  for (let seed = 1; seed < 500; seed += 1) {
    const state = createMatch({ seed, banter: 2, drawsEach, seats, now: T0 });
    if (state.round.painter === 'u') return state;
  }
  throw new Error('no seed');
}

function characterFirst(): MatchState {
  for (let seed = 1; seed < 500; seed += 1) {
    const state = createMatch({ seed, banter: 2, drawsEach: 1, seats: SEATS, now: T0 });
    if (state.round.painter === 'a') return state;
  }
  throw new Error('no seed');
}

function ok<T>(result: { ok: true; state: MatchState; value: T } | { ok: false; error: string }) {
  assert.ok(result.ok, 'error' in result ? result.error : '');
  return result;
}

test('词库：答案和别名都不少于两个字，彼此不重复', () => {
  const seen = new Set<string>();
  for (const word of WORDS) {
    for (const item of [word.answer, ...word.aliases]) {
      assert.ok([...item].length >= 2, item);
      assert.ok(!seen.has(item), item);
      seen.add(item);
    }
  }
  assert.ok(WORDS.length >= 150);
});

test('每人当画家的次数相等，候选词一易一中一难', () => {
  const state = createMatch({ seed: 7, banter: 2, drawsEach: 2, seats: SEATS, now: T0 });
  assert.equal(state.painters.length, 6);
  for (const seat of SEATS) assert.equal(state.painters.filter((id) => id === seat.id).length, 2);
  assert.deepEqual(
    state.round.choices.map((word) => word.difficulty),
    [1, 2, 3],
  );
});

test('十人经典局：轮流画两次，九位猜题人同时看图并计分', () => {
  const players = Array.from({ length: 9 }, (_, i) => ({
    ...SEATS[1]!,
    id: `c${i + 1}`,
    characterId: `character-${i + 1}`,
  }));
  const seats = [SEATS[0]!, ...players];
  let state = ok(chooseWord(userFirst(seats, 2), 'u', 0, T0)).state;
  assert.equal(state.painters.length, 20);
  for (const seat of seats) assert.equal(state.painters.filter((id) => id === seat.id).length, 2);
  const looks = dueTasks(state, at(20)).filter((task) => task.kind === 'look');
  assert.deepEqual(
    looks.map((task) => task.seat),
    players.map((player) => player.id),
  );
  const answer = state.round.word!.answer;
  for (const player of players) state = ok(guess(state, player.id, answer, at(21))).state;
  assert.equal(state.round.phase, 'reveal');
  assert.equal(state.round.guessers.c9?.rank, 9);
  assert.equal(state.round.scores?.c9?.rank, 6);
  assert.equal(state.round.scores?.u?.total, 80);
  assert.throws(() => userFirst([...seats, { ...players[0]!, id: 'c10' }]), /2 到 10/);
});

test('用户选词超时随机选易词并开始计时', () => {
  const state = userFirst();
  const easy = state.round.choices[0]!.answer;
  assert.equal(tick(state, at(14)).round.phase, 'choosing');
  const next = tick(state, at(15));
  assert.equal(next.round.phase, 'drawing');
  assert.equal(next.round.word?.answer, easy);
});

test('画家不能答题；截止后拒绝；三次答错出局后全员有结果立即揭晓', () => {
  let state = ok(chooseWord(userFirst(), 'u', 1, T0)).state;
  assert.deepEqual(guess(state, 'u', '猫', at(1)), { ok: false, error: 'not-your-turn' });
  assert.deepEqual(guess(state, 'a', 'x', at(90)), { ok: false, error: 'timeout' });
  const answer = state.round.word!.answer;
  state = ok(guess(state, 'a', answer, at(10))).state;
  assert.equal(state.round.guessers.a?.rank, 1);
  for (const wrong of ['甲乙', '丙丁', '戊己']) state = ok(guess(state, 'b', wrong, at(20))).state;
  assert.equal(state.round.phase, 'reveal');
  // 10 秒答对：时间 50 + 名次 30；画家 round(60 × 1/2) + 快速 20。
  assert.equal(state.round.scores?.a?.total, 80);
  assert.equal(state.round.scores?.b?.total, 0);
  assert.equal(state.round.scores?.u?.total, 50);
  assert.equal(state.totals.u?.bestPainter, 50);
});

test('聊天：还能答题的用户说出答案算答对；画家说出答案被隐藏；说错不消耗机会', () => {
  let state = characterFirst();
  state = ok(applyAiDrawing(state, { round: 0, choice: 0, duration: 30, now: T0 })).state;
  const answer = state.round.word!.answer;
  const chat1 = ok(userChat(state, '随便聊聊', at(3)));
  assert.equal(chat1.value.kind, 'shown');
  assert.equal(chat1.state.round.guessers.u?.chancesLeft, 3);
  const chat2 = ok(userChat(chat1.state, `这是${answer}吧哈哈`, at(5)));
  assert.equal(chat2.value.kind, 'correct');
  assert.equal(chat2.state.round.guessers.u?.rank, 1);

  let painterSide = ok(chooseWord(userFirst(), 'u', 0, T0)).state;
  const word = painterSide.round.word!.answer;
  painterSide = ok(userChat(painterSide, `答案是${word}`, at(2))).state;
  assert.equal(painterSide.round.feed.at(-1)?.kind, 'hidden');
});

test('角色台词：含答案、超长、间隔不足、档位上限都会被丢弃', () => {
  let state = characterFirst();
  state = ok(applyAiDrawing(state, { round: 0, choice: 0, duration: 30, now: T0 })).state;
  const answer = state.round.word!.answer;
  const leak = ok(characterLine(state, 'b', `肯定是${answer}`, at(1)));
  assert.deepEqual(leak.value, { kind: 'dropped', reason: 'answer' });
  const first = ok(characterLine(state, 'b', '这画的什么呀', at(2)));
  assert.equal(first.value.kind, 'shown');
  const tooSoon = ok(characterLine(first.state, 'b', '再看看', at(5)));
  assert.deepEqual(tooSoon.value, { kind: 'dropped', reason: 'pace' });
  const second = ok(characterLine(first.state, 'b', '有点意思', at(13)));
  const third = ok(characterLine(second.state, 'b', '我放弃了', at(30)));
  assert.deepEqual(third.value, { kind: 'dropped', reason: 'pace' });
  const long = checkCharacterLine({
    text: '哈'.repeat(60),
    seat: 'b',
    at: 0,
    banter: 3,
    pacing: emptyPacing(),
    answer: null,
    aliases: [],
    names: {},
  });
  assert.ok(long.ok && [...long.text].length === 40);
});

test('点名同一个人每轮最多 2 次', () => {
  let pacing = emptyPacing();
  pacing = recordLine(pacing, 'a', 0, ['u']);
  pacing = recordLine(pacing, 'b', 0, ['u']);
  const verdict = checkCharacterLine({
    text: '你又画歪了',
    seat: 'a',
    at: 100,
    banter: 3,
    pacing,
    answer: null,
    aliases: [],
    names: { u: '你', a: '小葵' },
  });
  assert.deepEqual(verdict, { ok: false, reason: 'pace' });
});

test('角色画家：等模型时不计时；作画失败跳过本轮无人得分', () => {
  const state = characterFirst();
  assert.deepEqual(dueTasks(state, at(0)), [{ kind: 'draw', round: 0 }]);
  const waiting = markDrawRequested(state);
  assert.deepEqual(dueTasks(waiting, at(100)), []);
  assert.equal(tick(waiting, at(100)).round.phase, 'choosing');
  const skipped = ok(skipRound(waiting, 0, at(50))).state;
  assert.equal(skipped.round.phase, 'reveal');
  assert.ok(Object.values(skipped.round.scores ?? {}).every((score) => score.total === 0));
});

test('看图与补笔的待办：首段播完、第 40 秒后才补笔，第 62 秒后不再发起', () => {
  let state = characterFirst();
  state = ok(applyAiDrawing(state, { round: 0, choice: 0, duration: 45, now: T0 })).state;
  const early = dueTasks(state, at(20));
  assert.ok(early.some((task) => task.kind === 'look' && task.seat === 'u') === false);
  assert.ok(early.some((task) => task.kind === 'look' && task.seat === 'b'));
  assert.ok(!dueTasks(state, at(41)).some((task) => task.kind === 'extra'));
  assert.ok(dueTasks(state, at(46)).some((task) => task.kind === 'extra'));
  state = setExtraStatus(state, 1, 'done');
  assert.ok(dueTasks(state, at(63)).every((task) => task.kind !== 'extra'));
  const late = ok(
    applyExtra(setExtraStatus(state, 2, 'calling'), {
      round: 0,
      attempt: 2,
      duration: 6,
      now: at(85),
    }),
  );
  assert.equal(late.value.dropped, true);
  const fine = ok(
    applyExtra(setExtraStatus(state, 2, 'calling'), {
      round: 0,
      attempt: 2,
      duration: 6,
      now: at(60),
    }),
  );
  assert.equal(fine.value.segment?.startAt, 60);
});

test('暂停保存剩余时间，恢复后接着走', () => {
  let state = ok(chooseWord(userFirst(), 'u', 0, T0)).state;
  state = pause(state, at(30));
  assert.equal(tick(state, at(500)).round.phase, 'drawing');
  state = resume(state, at(500));
  assert.equal(tick(state, at(559)).round.phase, 'drawing');
  assert.equal(tick(state, at(560)).round.phase, 'reveal');
});

test('提示第 45 秒揭一个字，第 70 秒再揭一个字（不少于 3 个字时）', () => {
  const round = {
    word: { answer: '长颈鹿', aliases: [], category: '动物', difficulty: 2 as const },
  };
  assert.deepEqual(revealedHint(round as never, 44), [null, null, null]);
  assert.deepEqual(revealedHint(round as never, 45), ['长', null, null]);
  assert.deepEqual(revealedHint(round as never, 70), ['长', '颈', null]);
  const two = { word: { answer: '雨伞', aliases: [], category: '', difficulty: 1 as const } };
  assert.deepEqual(revealedHint(two as never, 80), ['雨', null]);
});

test('揭晓 6 秒后进入下一轮，最后一轮后结束', () => {
  let state = ok(chooseWord(userFirst(), 'u', 0, T0)).state;
  state = tick(state, at(90));
  assert.equal(state.round.phase, 'reveal');
  state = tick(state, at(96));
  assert.equal(state.round.index, 1);
  assert.equal(state.history.length, 1);
});

test('作画结构：合法笔画转换后通过画布校验，非法输入被拒绝，多余字段丢弃', () => {
  const strokes = aiStrokesSchema(MAX_FIRST_STROKES).parse([
    { type: 'path', points: [10, 10, 100, 120], color: '#202020', size: 4, extra: 1 },
    { type: 'ellipse', x: 300, y: 200, w: 160, h: 120, color: '#D04030', size: 3, fill: '#f6d0c8' },
    { type: 'rect', x: 10, y: 400, w: 100, h: 50, color: '#202020', size: 2 },
  ]);
  const shapes = toCanvasShapes(strokes, 'r0s0');
  assert.equal(shapes[0]?.kind, 'line');
  assert.equal(shapes[1]?.color, '#d04030');
  assert.equal(shapes[2]?.kind, 'rectangle');
  assert.ok(!('extra' in (strokes[0] as object)));
  const bad = [
    [{ type: 'path', points: [10, 10], color: '#202020', size: 4 }],
    [{ type: 'path', points: [10, 10, 900, 10], color: '#202020', size: 4 }],
    [{ type: 'fill', color: '#202020' }],
    Array.from({ length: 61 }, () => ({
      type: 'path',
      points: [1, 1, 2, 2],
      color: '#202020',
      size: 1,
    })),
  ];
  for (const input of bad)
    assert.equal(aiStrokesSchema(MAX_FIRST_STROKES).safeParse(input).success, false);
});

test('时间线：同一笔画和种子结果相同，总时长落在 25 到 55 秒', () => {
  const shapes = toCanvasShapes(
    [
      { type: 'path', points: [0, 0, 10, 10], color: '#202020', size: 4 },
      { type: 'ellipse', x: 100, y: 100, w: 400, h: 300, color: '#202020', size: 4 },
    ],
    's',
  );
  const a = buildTimeline(shapes, FIRST_DURATION, createRng(3));
  const b = buildTimeline(shapes, FIRST_DURATION, createRng(3));
  assert.deepEqual(a, b);
  assert.ok(a.duration >= 25 && a.duration <= 55);
  assert.ok(a.timings.every((item, i) => i === 0 || item.start >= a.timings[i - 1]!.end));
});

test('宽松清洗：越界坐标裁进画布、点对数组和别名类型能用、超过上限截断、坏笔画丢弃', async () => {
  const { sanitizeStrokes } = await import('./ai-strokes.ts');
  const strokes = sanitizeStrokes(
    [
      {
        type: 'line',
        points: [
          [10, 10],
          [900, 700],
        ],
        color: '#f00',
      },
      { type: 'circle', x: 400, y: 300, r: 50, color: 'red' },
      { type: 'rect', x: 780, y: 10, w: 100, h: 50, color: '#202020', size: 99 },
      { type: 'fill', color: '#202020' },
      { type: 'path', points: [1, 1] },
      ...Array.from({ length: 70 }, () => ({ type: 'path', points: [1, 1, 2, 2] })),
    ],
    MAX_FIRST_STROKES,
  );
  assert.equal(strokes.length, MAX_FIRST_STROKES);
  assert.deepEqual(strokes[0], {
    type: 'path',
    points: [10, 10, 800, 600],
    color: '#ff0000',
    size: 4,
  });
  assert.deepEqual(strokes[1], {
    type: 'ellipse',
    x: 350,
    y: 250,
    w: 100,
    h: 100,
    color: '#2b2722',
    size: 4,
  });
  assert.ok(
    strokes[2]!.type === 'rect' && strokes[2]!.x + strokes[2]!.w <= 800 && strokes[2]!.size === 24,
  );
  assert.doesNotThrow(() => toCanvasShapes(strokes, 'x'));
  const many = sanitizeStrokes(
    [{ type: 'path', points: Array.from({ length: 1000 }, (_, i) => i % 600) }],
    1,
  );
  assert.equal(many[0]!.type === 'path' && many[0]!.points.length, 400);
});

test('主题题库清洗：过滤规范化后退化为单字或含标点词、防类别泄题、答案别名排重并补齐缺省字段', async () => {
  const { sanitizeGeneratedWordBank } = await import('./word-bank.ts');
  const result = sanitizeGeneratedWordBank(
    {
      name: '  城市夜生活  ',
      words: [
        { answer: '酒吧', category: '场所', difficulty: 1, aliases: ['小酒馆'] },
        { answer: '猫！', category: '动物', difficulty: 1, aliases: [] },
        { answer: '小酒馆', category: '场所', difficulty: 1, aliases: ['酒馆', '酒'] },
        { answer: '烤红薯', category: '香甜烤红薯', difficulty: 9, aliases: ['红薯'] },
        { answer: '这是一句超过八个字的词', category: '超长', difficulty: 3, aliases: [] },
        { answer: '酒馆', category: '重复别名', difficulty: 2, aliases: [] },
        { answer: '夜市', category: '', difficulty: 2, aliases: ['红薯', '大排档'] },
      ],
    },
    '夜生活主题',
  );
  assert.equal(result.name, '城市夜生活');
  assert.deepEqual(result.words, [
    { answer: '小酒馆', category: '场所', difficulty: 1, aliases: ['酒馆'] },
    { answer: '烤红薯', category: '主题', difficulty: 2, aliases: ['红薯'] },
    { answer: '夜市', category: '主题', difficulty: 2, aliases: ['大排档'] },
  ]);
});

test('自定义题库缺失部分难度时单轮候选词不重复；自定义时长等比缩放提示与截止', () => {
  const pool = Array.from({ length: 12 }, (_, i) => ({
    answer: `测试词${i + 1}`,
    category: '主题',
    difficulty: 2 as const,
    aliases: [],
  }));
  const state = createMatch({
    seed: 11,
    banter: 1,
    drawsEach: 1,
    roundSeconds: 60,
    wordPool: pool,
    seats: [
      { id: 'u', kind: 'user', name: '你', color: '#111' },
      { id: 'c1', kind: 'character', characterId: 'c1', name: '小葵', color: '#222' },
    ],
    now: 0,
  });
  const answers = state.round.choices.map((item) => item.answer);
  assert.equal(new Set(answers).size, 3, '单轮 3 个候选词不应重复');
  assert.ok(answers.every((answer) => pool.some((item) => item.answer === answer)));

  // 切换到 drawing 并校验 60 秒时长：limit=60、提示在 30s / 47s、60s 截止进入 reveal
  const painter = state.round.painter;
  const started =
    painter === 'u'
      ? chooseWord(state, 'u', 0, 1000)
      : applyAiDrawing(state, { round: 0, choice: 0, duration: 20, now: 1000 });
  assert.equal(started.ok, true);
  assert.equal(limitOf(started.state), 60);
  assert.deepEqual(revealedHint(started.state.round, 29, 60).filter(Boolean).length, 0);
  assert.deepEqual(revealedHint(started.state.round, 30, 60).filter(Boolean).length, 1);
  assert.deepEqual(revealedHint(started.state.round, 47, 60).filter(Boolean).length, 2);
  const expired = tick(started.state, 61_000);
  assert.equal(expired.round.phase, 'reveal');
});
