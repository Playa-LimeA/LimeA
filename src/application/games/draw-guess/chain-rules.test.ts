import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAIN_BEST_POINTS,
  CHAIN_COMPLETE_POINTS,
  CHAIN_GUESS_SECONDS,
  CHAIN_RELAY_POINTS,
  CHAIN_VOTE_POINTS,
  ROUND_SECONDS,
} from '../../../shared/games/draw-guess/scoring.ts';
import { createRng } from '../kernel/rng.ts';
import {
  advanceReveal,
  applyVote,
  bestDrawing,
  breakStep,
  buildSteps,
  caughtAt,
  chooseOrigin,
  createChainMatch,
  drawingDue,
  drawingSteps,
  dueTasks,
  isComplete,
  limitOf,
  markRequested,
  markShown,
  MAX_RENDER_RETRIES,
  pause,
  resume,
  retryVoteRender,
  revealCount,
  setVoteStatus,
  skipReveal,
  submitDrawing,
  submitGuess,
  tick,
  userVote,
  voteStateOf,
  type ChainState,
} from './chain-rules.ts';
import type { SeatState } from './rules.ts';

const SEATS: SeatState[] = [
  { id: 'user', kind: 'user', name: '你', color: '#ff5d8f' },
  { id: 'c1', kind: 'character', characterId: 'a', name: '小葵', color: '#ffb547' },
  { id: 'c2', kind: 'character', characterId: 'b', name: '阿杰', color: '#4fd1c5' },
  { id: 'c3', kind: 'character', characterId: 'c', name: '米拉', color: '#9f7aea' },
];
const T0 = 2_000_000;
const at = (seconds: number) => T0 + seconds * 1000;

function start(options: { laps?: 1 | 2; seats?: SeatState[] } = {}): ChainState {
  return createChainMatch({
    seed: 7,
    banter: 2,
    laps: options.laps ?? 2,
    seats: options.seats ?? SEATS,
    now: T0,
  });
}

/** 走到第 step 棒，一路交画交词；返回状态。 */
function playTo(state: ChainState, step: number, now = T0): ChainState {
  let current = state;
  if (current.phase === 'choosing') {
    const chosen = chooseOrigin(current, 'user', 0, now);
    assert.ok(chosen.ok);
    current = chosen.state;
  }
  while (current.current < step && current.phase === 'chain') {
    const item = current.steps[current.current]!;
    const result =
      item.kind === 'draw'
        ? submitDrawing(current, {
            step: item.index,
            seat: item.seat,
            segments: [{ index: 0, startAt: 0, duration: 4 }],
            now,
          })
        : submitGuess(current, { step: item.index, seat: item.seat, text: `词${item.index}`, now });
    assert.ok(result.ok, `第 ${item.index} 棒应当能提交`);
    current = result.state;
  }
  return current;
}

test('棒次表：用户固定第 0 棒，偶数棒画奇数棒猜，最后一棒一定是猜', () => {
  for (const size of [2, 3, 4, 5, 6]) {
    const seats = SEATS.slice(0, 1).concat(
      Array.from({ length: size - 1 }, (_, i) => ({
        id: `c${i + 1}`,
        kind: 'character' as const,
        characterId: `a${i}`,
        name: `角色${i}`,
        color: '#000',
      })),
    );
    for (const laps of [1, 2] as const) {
      const steps = buildSteps(createRng(3), seats, 'user', laps);
      assert.equal(steps[0]!.seat, 'user', `${size} 座位 ${laps} 圈：用户在第 0 棒`);
      assert.equal(steps[0]!.kind, 'draw');
      assert.equal(steps.at(-1)!.kind, 'guess', `${size} 座位 ${laps} 圈：最后一棒是猜`);
      assert.equal(steps.length % 2, 0);
      steps.forEach((step, index) => {
        assert.equal(step.index, index);
        assert.equal(step.kind, index % 2 === 0 ? 'draw' : 'guess');
        assert.ok(
          seats.some((seat) => seat.id === step.seat),
          '每一棒都落在真实座位上',
        );
      });
    }
  }
});

test('两圈时每个人既画过也猜过', () => {
  for (const size of [2, 3, 4, 5, 6]) {
    const seats = SEATS.slice(0, 1).concat(
      Array.from({ length: size - 1 }, (_, i) => ({
        id: `c${i + 1}`,
        kind: 'character' as const,
        characterId: `a${i}`,
        name: `角色${i}`,
        color: '#000',
      })),
    );
    const steps = buildSteps(createRng(11), seats, 'user', 2);
    for (const seat of seats) {
      const kinds = new Set(steps.filter((step) => step.seat === seat.id).map((step) => step.kind));
      assert.deepEqual([...kinds].sort(), ['draw', 'guess'], `${size} 座位：${seat.id} 既画又猜`);
    }
  }
});

test('选词超时按易词开局，画棒的词原样传给下一棒', () => {
  const state = start();
  assert.equal(state.phase, 'choosing');
  assert.equal(limitOf(state), 15);
  const ticked = tick(state, at(15));
  assert.equal(ticked.phase, 'chain');
  assert.equal(ticked.origin?.answer, ticked.choices[0]!.answer);
  assert.equal(ticked.steps[0]!.word, ticked.choices[0]!.answer);
  // 用户画完 → 第 1 棒是猜，看的是第 0 棒的画。
  const drawn = submitDrawing(ticked, {
    step: 0,
    seat: 'user',
    segments: [{ index: 0, startAt: 0, duration: 5 }],
    now: at(20),
  });
  assert.ok(drawn.ok);
  assert.equal(drawn.state.current, 1);
  assert.equal(drawn.state.steps[1]!.kind, 'guess');
  // 猜出来的词成为第 2 棒要画的词。
  const guessed = submitGuess(drawn.state, {
    step: 1,
    seat: drawn.state.steps[1]!.seat,
    text: '长颈鹿',
    now: at(25),
  });
  assert.ok(guessed.ok);
  assert.equal(guessed.state.steps[1]!.word, '长颈鹿');
  assert.equal(guessed.state.steps[2]!.word, '长颈鹿');
});

test('用户猜棒：回报已显示后才走 20 秒，超时按系统代答', () => {
  let state = playTo(start(), 1);
  // 第 1 棒不一定是用户，找到用户的猜棒。
  const userGuess = state.steps.find((step) => step.kind === 'guess' && step.seat === 'user')!;
  state = playTo(state, userGuess.index);
  assert.equal(state.current, userGuess.index);
  assert.equal(limitOf(state), 180, '界面还没回报已显示时按兜底时限');
  const shown = markShown(state, userGuess.index, at(100));
  assert.equal(limitOf(shown), CHAIN_GUESS_SECONDS);
  const timedOut = tick(shown, at(100 + CHAIN_GUESS_SECONDS));
  const done = timedOut.steps[userGuess.index]!;
  assert.equal(done.auto, true);
  assert.ok(done.word, '代答要填一个词');
  assert.equal(timedOut.current, userGuess.index + 1);
});

test('断棒：下一棒没有画可看，直接代答并继续', () => {
  let state = playTo(start(), 0);
  const second = state.steps[2]!;
  state = playTo(state, 2);
  assert.equal(state.current, 2);
  const broken = breakStep(state, 2, at(60));
  assert.ok(broken.ok);
  assert.equal(broken.state.steps[2]!.broken, true);
  assert.equal(broken.state.steps[2]!.segments, undefined);
  const after = broken.state.steps[3]!;
  assert.equal(after.auto, true, '断棒的下一棒由系统代答');
  assert.equal(after.done, true);
  assert.equal(broken.state.current, 4, '代答完直接进第 4 棒');
  assert.equal(second.kind, 'draw');
  // 断棒的那一幅不参与投票。
  const finished = playTo(broken.state, broken.state.steps.length);
  assert.ok(
    drawingSteps(finished).every((step) => step.index !== 2),
    '断棒的画不进投票名单',
  );
});

test('接住判定：只有第 1 棒认别名，代答和断棒都不算接住', () => {
  let state = start();
  const chosen = chooseOrigin(state, 'user', 0, T0);
  assert.ok(chosen.ok);
  state = chosen.state;
  const origin = state.origin!;
  const first = submitDrawing(state, {
    step: 0,
    seat: 'user',
    segments: [{ index: 0, startAt: 0, duration: 3 }],
    now: T0,
  });
  assert.ok(first.ok);
  state = first.state;
  // 用别名接住第 0 棒。
  const alias = origin.aliases[0] ?? origin.answer;
  const guessed = submitGuess(state, {
    step: 1,
    seat: state.steps[1]!.seat,
    text: alias,
    now: T0,
  });
  assert.ok(guessed.ok);
  assert.equal(caughtAt(guessed.state, 1), true);
  // 代答不算接住。
  const auto = submitGuess(state, {
    step: 1,
    seat: state.steps[1]!.seat,
    text: origin.answer,
    auto: true,
    now: T0,
  });
  assert.ok(auto.ok);
  assert.equal(caughtAt(auto.state, 1), false);
});

test('投票：按座位建表、状态流转、重试到上限按弃票', () => {
  const state = playTo(start(), 12);
  assert.equal(state.phase, 'reveal');
  const drawings = drawingSteps(state);
  assert.ok(drawings.length >= 2);
  for (const seat of SEATS) {
    const own = state.votes[seat.id]!;
    for (const drawing of drawings)
      assert.equal(
        own[String(drawing.index)] !== undefined,
        drawing.seat !== seat.id,
        '只给不是自己画的画建投票记录',
      );
  }
  const target = drawings.find((item) => item.seat !== 'c1')!;
  const calling = setVoteStatus(state, 'c1', target.index, 'calling');
  assert.equal(voteStateOf(calling, 'c1', target.index)?.status, 'calling');
  let retried = calling;
  for (let i = 0; i < MAX_RENDER_RETRIES; i += 1) {
    retried = retryVoteRender(retried, 'c1', target.index);
    assert.equal(voteStateOf(retried, 'c1', target.index)?.status, 'waiting');
  }
  retried = retryVoteRender(retried, 'c1', target.index);
  assert.equal(voteStateOf(retried, 'c1', target.index)?.status, 'cancelled', '超过上限按弃票');
});

test('最佳画作：全员 0 票时没有最佳画作', () => {
  const state = playTo(start(), 12);
  assert.equal(bestDrawing(state), undefined);
  const drawings = drawingSteps(state);
  const target = drawings.find((item) => item.seat !== 'c1')!;
  const voted = applyVote(state, { voter: 'c1', step: target.index, like: true, say: '有灵魂' });
  assert.equal(bestDrawing(voted), target.index);
});

test('计分：接住分、票分、最佳画作、完整接龙', () => {
  let state = start();
  const chosen = chooseOrigin(state, 'user', 0, T0);
  assert.ok(chosen.ok);
  state = chosen.state;
  const origin = state.origin!.answer;
  // 整条链原样接住。
  while (state.phase === 'chain') {
    const step = state.steps[state.current]!;
    const result =
      step.kind === 'draw'
        ? submitDrawing(state, {
            step: step.index,
            seat: step.seat,
            segments: [{ index: 0, startAt: 0, duration: 3 }],
            now: T0,
          })
        : submitGuess(state, { step: step.index, seat: step.seat, text: origin, now: T0 });
    assert.ok(result.ok);
    state = result.state;
  }
  assert.equal(state.phase, 'reveal');
  assert.ok(isComplete(state));
  const base = state.baseScores!;
  const catches = state.steps.filter((step) => caughtAt(state, step.index)).length;
  assert.ok(catches > 0);
  assert.equal(base['user']!.complete, CHAIN_COMPLETE_POINTS);
  const drawings = drawingSteps(state);
  const target = drawings[0]!;
  const voter = SEATS.find((seat) => seat.id !== target.seat)!.id;
  state = applyVote(state, { voter, step: target.index, like: true });
  const skipped = skipReveal(state, T0);
  assert.ok(skipped.ok);
  const final = skipped.state.scores!;
  const owner = final[target.seat]!;
  assert.equal(owner.likes, 1);
  assert.equal(owner.votes, CHAIN_VOTE_POINTS);
  assert.equal(owner.best, CHAIN_BEST_POINTS);
  assert.equal(
    owner.total,
    owner.relay + owner.complete + owner.votes + owner.best,
    '总分是各项之和',
  );
  assert.ok(owner.relay >= CHAIN_RELAY_POINTS);
  assert.equal(skipped.state.finished, true);
  assert.equal(skipped.state.totals[target.seat]!.total, owner.total);
});

test('结算把在途的票作废，按弃票算', () => {
  let state = playTo(start(), 12);
  const drawings = drawingSteps(state);
  const target = drawings[0]!;
  const voter = SEATS.find((seat) => seat.id !== target.seat)!.id;
  state = setVoteStatus(state, voter, target.index, 'calling');
  const skipped = skipReveal(state, T0);
  assert.ok(skipped.ok);
  assert.equal(voteStateOf(skipped.state, voter, target.index)?.status, 'cancelled');
  assert.equal(skipped.state.scores![target.seat]!.votes, 0);
});

test('走查推进到最后一步才结算', () => {
  const state = playTo(start(), 12);
  const total = revealCount(state);
  let current = state;
  for (let step = 1; step < total; step += 1) {
    const result = advanceReveal(current, step, T0);
    assert.ok(result.ok);
    current = result.state;
    assert.equal(current.finished, false, `第 ${step} 步还没结算`);
  }
  const last = advanceReveal(current, total, T0);
  assert.ok(last.ok);
  assert.equal(last.state.finished, true);
  assert.equal(last.state.phase, 'done');
  // 走查倒退不生效。
  const back = advanceReveal(state, 0, T0);
  assert.ok(back.ok);
  assert.equal(back.state.revealAt, 0);
});

test('用户只能在走查阶段给不是自己画的画点赞', () => {
  const chain = playTo(start(), 4);
  assert.equal(userVote(chain, 0).ok, false);
  const state = playTo(chain, 12);
  const mine = drawingSteps(state).find((item) => item.seat === 'user');
  if (mine) assert.equal(userVote(state, mine.index).ok, false, '不能给自己的画点赞');
  const other = drawingSteps(state).find((item) => item.seat !== 'user')!;
  const voted = userVote(state, other.index);
  assert.ok(voted.ok);
  assert.equal(voteStateOf(voted.state, 'user', other.index)?.status, 'like');
});

test('暂停：角色那一棒回到未发起，投票回到等待，用户猜棒要重新回报', () => {
  let state = playTo(start(), 1);
  const step = state.steps[state.current]!;
  if (step.seat !== 'user') {
    state = markRequested(state, step.index);
    assert.equal(state.steps[step.index]!.requested, true);
    const paused = pause(state, at(30));
    assert.equal(paused.steps[step.index]!.requested, false, '中止的调用不算已发起');
    assert.equal(paused.clock.since, null, '时钟冻结');
    const resumed = resume(paused, at(60));
    assert.equal(resumed.clock.since, null, '角色那一棒在等模型，不走时');
  }
  const userGuess = state.steps.find((item) => item.kind === 'guess' && item.seat === 'user')!;
  let atUser = playTo(state, userGuess.index);
  atUser = markShown(atUser, userGuess.index, at(90));
  const paused = pause(atUser, at(95));
  const resumed = resume(paused, at(200));
  assert.equal(resumed.steps[userGuess.index]!.shown, false, '重开后要重新回报已显示');
  assert.equal(limitOf(resumed), 180);
});

test('用户的画棒到点要由调用方收画，tick 不替它收', () => {
  const state = playTo(start(), 0);
  assert.equal(state.steps[0]!.seat, 'user');
  assert.equal(drawingDue(state, at(ROUND_SECONDS - 1)), false);
  assert.equal(drawingDue(state, at(ROUND_SECONDS)), true);
  const ticked = tick(state, at(ROUND_SECONDS + 10));
  assert.equal(ticked.steps[0]!.done, undefined, 'tick 不收画');
  const tasks = dueTasks(state, at(ROUND_SECONDS));
  assert.deepEqual(
    tasks.map((task) => task.kind),
    ['finish-draw'],
  );
});

test('待办：角色的画棒和猜棒各产出一条，猜棒带要看的画', () => {
  let state = playTo(start(), 1);
  const step = state.steps[1]!;
  if (step.seat !== 'user') {
    const tasks = dueTasks(state, at(30));
    assert.deepEqual(tasks, [{ kind: 'guess', step: 1, seat: step.seat, picture: 0 }]);
    state = markRequested(state, 1);
    assert.deepEqual(dueTasks(state, at(30)), [], '已发起就不再产出');
  }
  const reveal = playTo(state, 12);
  const voteTasks = dueTasks(reveal, T0);
  assert.ok(voteTasks.length > 0);
  assert.ok(
    voteTasks.every((task) => task.kind === 'vote' && task.voter !== 'user'),
    '用户的票不需要后台去投',
  );
});
