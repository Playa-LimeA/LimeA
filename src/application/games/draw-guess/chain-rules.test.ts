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
import {
  advanceReveal,
  applyVote,
  bestDrawing,
  breakStep,
  buildChains,
  caughtAt,
  characterLine,
  chooseOrigin,
  createChainMatch,
  drawingDue,
  drawingSteps,
  dueTasks,
  isComplete,
  isPending,
  keyOf,
  limitOf,
  markRequested,
  markShown,
  markVoteRender,
  MAX_RENDER_RETRIES,
  pause,
  resume,
  retryVoteRender,
  revealCount,
  revealPosition,
  roundSteps,
  roundsFor,
  secretsOf,
  setVoteStatus,
  skipReveal,
  stepKey,
  submitDrawing,
  submitGuess,
  tick,
  userStep,
  userVote,
  voteStateOf,
  type ChainState,
} from './chain-rules.ts';
import type { SeatState } from './rules.ts';

function seatsOf(size: number): SeatState[] {
  return [
    { id: 'user', kind: 'user', name: '你', color: '#ff5d8f' },
    ...Array.from({ length: size - 1 }, (_, i) => ({
      id: `c${i + 1}`,
      kind: 'character' as const,
      characterId: `a${i}`,
      name: `角色${i + 1}`,
      color: '#000000',
    })),
  ];
}

const T0 = 2_000_000;
const at = (seconds: number) => T0 + seconds * 1000;
const SEG = [{ index: 0, startAt: 0, duration: 4 }];

function start(size = 4): ChainState {
  return createChainMatch({ seed: 7, banter: 2, seats: seatsOf(size), now: T0 });
}

/** 把这一轮所有还没交的棒都交掉。guessText 决定猜出的词。 */
function finishRound(
  state: ChainState,
  guessText: (step: { chain: number; round: number }) => string,
) {
  let current = state;
  for (const step of roundSteps(current)) {
    if (step.done) continue;
    const key = keyOf(current, step);
    const result =
      step.kind === 'draw'
        ? submitDrawing(current, { key, seat: step.seat, segments: SEG, now: T0 })
        : submitGuess(current, { key, seat: step.seat, text: guessText(step), now: T0 });
    assert.ok(result.ok, `第 ${step.chain} 条链第 ${step.round} 轮应当能提交`);
    current = result.state;
  }
  return current;
}

/** 走完整局，进入走查。 */
function playAll(
  state: ChainState,
  guessText = (step: { chain: number; round: number }) => `词${step.chain}-${step.round}`,
) {
  let current = state;
  if (current.phase === 'choosing') {
    const chosen = chooseOrigin(current, 0, T0);
    assert.ok(chosen.ok);
    current = chosen.state;
  }
  for (let guard = 0; guard < 10 && current.phase === 'rounds'; guard += 1)
    current = finishRound(current, guessText);
  return current;
}

test('棒次表：每轮每人恰好一棒，每条链以猜结尾，轮数随人数奇偶', () => {
  for (let size = 2; size <= 10; size += 1) {
    const order = seatsOf(size).map((seat) => seat.id);
    const chains = buildChains(order);
    const rounds = roundsFor(size);
    assert.equal(rounds, size % 2 === 0 ? size : size - 1);
    assert.equal(chains.length, size, `${size} 人有 ${size} 条链`);
    for (let round = 0; round < rounds; round += 1) {
      const seats = chains.map((line) => line.steps[round]!.seat);
      assert.equal(new Set(seats).size, size, `${size} 人第 ${round} 轮每人恰好一棒`);
      for (const line of chains)
        assert.equal(line.steps[round]!.kind, round % 2 === 0 ? 'draw' : 'guess');
    }
    chains.forEach((line, k) => {
      assert.equal(line.steps[0]!.seat, order[k], '每条链由原词的主人起头画');
      assert.equal(line.steps.at(-1)!.kind, 'guess', '每条链以猜结尾');
      assert.equal(
        new Set(line.steps.map((step) => step.seat)).size,
        rounds,
        '同一条链不会碰到同一人两次',
      );
    });
  }
});

test('5 人与设计里的表一致：C 的链是 C 画、D 猜、E 画、A 猜', () => {
  const order = ['A', 'B', 'C', 'D', 'E'];
  const chains = buildChains(order);
  assert.deepEqual(
    chains.map((line) => line.steps.map((step) => step.seat).join('')),
    ['ABCD', 'BCDE', 'CDEA', 'DEAB', 'EABC'],
  );
  const six = buildChains(['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(six[1]!.steps.map((step) => step.seat).join(''), 'BCDEFA');
});

test('开局：角色的原词已经分好且互不重复，用户的候选词避开它们', () => {
  assert.throws(() => start(11), /2 到 10/);
  const state = start(10);
  assert.equal(state.phase, 'choosing');
  assert.equal(state.order[0], 'user');
  assert.equal(state.chains[0]!.origin, undefined, '用户那条链等用户选');
  const origins = state.chains.slice(1).map((line) => line.origin?.answer);
  assert.ok(origins.every(Boolean));
  assert.equal(new Set(origins).size, origins.length);
  for (const choice of state.choices) assert.ok(!origins.includes(choice.answer));
  assert.equal(new Set(state.choices.map((word) => word.answer)).size, 3);
});

test('选词期间角色第 0 轮就能开画；用户选定后进入轮次', () => {
  const state = start(4);
  const tasks = dueTasks(state, T0);
  assert.equal(tasks.length, 3, '三位角色的第 0 轮作画都已经可以发起');
  assert.ok(tasks.every((task) => task.kind === 'draw'));
  // 角色在用户选词时就画完了。
  let current = state;
  for (const task of tasks) {
    const result = submitDrawing(current, {
      key: task.key,
      seat: task.seat,
      segments: SEG,
      now: T0,
    });
    assert.ok(result.ok);
    current = result.state;
  }
  assert.equal(current.phase, 'choosing', '没选词前不进轮次');
  const chosen = chooseOrigin(current, 1, at(5));
  assert.ok(chosen.ok);
  assert.equal(chosen.state.phase, 'rounds');
  assert.equal(chosen.state.round, 0, '用户自己还没画，仍是第 0 轮');
  assert.equal(chosen.state.chains[0]!.steps[0]!.word, chosen.state.choices[1]!.answer);
});

test('选词超时按易词', () => {
  const ticked = tick(start(3), at(15));
  assert.equal(ticked.phase, 'rounds');
  assert.equal(ticked.chains[0]!.origin?.answer, ticked.choices[0]!.answer);
});

test('同步推进：这一轮没交齐不进下一轮，交齐后猜出的词交给下一轮去画', () => {
  let state = chooseOrigin(start(4), 0, T0);
  assert.ok(state.ok);
  let current = state.state;
  const [first, ...rest] = roundSteps(current);
  for (const step of rest) {
    const result = submitDrawing(current, {
      key: keyOf(current, step),
      seat: step.seat,
      segments: SEG,
      now: T0,
    });
    assert.ok(result.ok);
    current = result.state;
  }
  assert.equal(current.round, 0, '还有一棒没交');
  const last = submitDrawing(current, {
    key: keyOf(current, first!),
    seat: first!.seat,
    segments: SEG,
    now: T0,
  });
  assert.ok(last.ok);
  current = last.state;
  assert.equal(current.round, 1, '交齐了才进下一轮');
  current = finishRound(current, (step) => `猜${step.chain}`);
  assert.equal(current.round, 2);
  for (const line of current.chains) {
    const chainIndex = line.steps[2]!.chain;
    assert.equal(line.steps[2]!.word, `猜${chainIndex}`, '上一轮猜出的词原样交给下一轮去画');
  }
  state = { ok: true, state: current, value: undefined };
  void state;
});

test('每一轮里用户都有一棒，没有人原地等', () => {
  let state = playAll(start(4));
  void state;
  const fresh = chooseOrigin(start(4), 0, T0);
  assert.ok(fresh.ok);
  state = fresh.state;
  for (let round = 0; round < state.rounds; round += 1) {
    const mine = userStep(state);
    assert.ok(mine, `第 ${round} 轮用户有一棒`);
    assert.equal(mine.round, round);
    state = finishRound(state, () => '词');
  }
});

test('用户猜棒：回报已显示后才走 20 秒，超时按系统代答', () => {
  let state = chooseOrigin(start(4), 0, T0);
  assert.ok(state.ok);
  let current = finishRound(state.state, () => '');
  // 第 1 轮用户猜。
  const mine = userStep(current)!;
  assert.equal(mine.kind, 'guess');
  assert.equal(limitOf(current), 180, '还没回报已显示时按兜底时限');
  current = markShown(current, at(100));
  assert.equal(limitOf(current), CHAIN_GUESS_SECONDS);
  const ticked = tick(current, at(100 + CHAIN_GUESS_SECONDS));
  const done = ticked.chains[mine.chain]!.steps[mine.round]!;
  assert.equal(done.auto, true);
  assert.ok(done.word);
  state = { ok: true, state: ticked, value: undefined };
  void state;
});

test('断棒：这条链下一轮的猜棒开轮时直接代答，其他链照常', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  let current = chosen.state;
  const victim = current.chains[2]!.steps[0]!;
  const broken = breakStep(current, keyOf(current, victim), T0);
  assert.ok(broken.ok);
  current = finishRound(broken.state, () => '');
  assert.equal(current.round, 1);
  const next = current.chains[2]!.steps[1]!;
  assert.equal(next.auto, true, '断棒的下一棒由系统代答');
  assert.equal(next.done, true);
  assert.equal(current.chains[1]!.steps[1]!.done, undefined, '其他链照常等人猜');
  assert.ok(
    dueTasks(current, T0).every((task) => task.key !== keyOf(current, next)),
    '已经代答的棒不会再发起猜词',
  );
});

test('空白画：下一轮的猜棒直接代答，空白画不参与投票', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  let current = chosen.state;
  const mine = userStep(current)!;
  const blank = submitDrawing(current, {
    key: keyOf(current, mine),
    seat: 'user',
    segments: [],
    now: T0,
  });
  assert.ok(blank.ok);
  assert.equal(blank.state.chains[0]!.steps[0]!.blank, true);
  current = finishRound(blank.state, () => '');
  assert.equal(current.chains[0]!.steps[1]!.auto, true);
  const done = playAll(current);
  assert.ok(drawingSteps(done).every((step) => !(step.chain === 0 && step.round === 0)));
});

test('接住判定：第 1 棒认原词别名，代答和断棒都不算接住', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  const origin = chosen.state.chains[1]!.origin!;
  const alias = origin.aliases[0] ?? origin.answer;
  let current = finishRound(chosen.state, () => '');
  const guesser = current.chains[1]!.steps[1]!;
  const caught = submitGuess(current, {
    key: keyOf(current, guesser),
    seat: guesser.seat,
    text: alias,
    now: T0,
  });
  assert.ok(caught.ok);
  assert.equal(caughtAt(caught.state, 1, 1), true);
  const auto = submitGuess(current, {
    key: keyOf(current, guesser),
    seat: guesser.seat,
    text: origin.answer,
    auto: true,
    now: T0,
  });
  assert.ok(auto.ok);
  assert.equal(caughtAt(auto.state, 1, 1), false);
  current = caught.state;
  void current;
});

test('计分：接住分、完整接龙按链的参与者给，票分和最佳画作', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  // 每条链都原样接住。
  const originOf = (chain: number) =>
    chain === 0 ? chosen.state.choices[0]!.answer : chosen.state.chains[chain]!.origin!.answer;
  let state = playAll(chosen.state, (step) => originOf(step.chain));
  assert.equal(state.phase, 'reveal');
  for (let k = 0; k < state.chains.length; k += 1) assert.ok(isComplete(state, k));
  const base = state.baseScores!;
  // 4 人 4 轮，每条链 2 次接住；每人参与 4 条链各一次完整接龙。
  assert.equal(base['user']!.complete, CHAIN_COMPLETE_POINTS * 4);
  assert.ok(base['user']!.relay >= CHAIN_RELAY_POINTS);
  const target = drawingSteps(state).find((step) => step.seat !== 'c1')!;
  state = applyVote(state, { voter: 'c1', key: keyOf(state, target), like: true, say: '妙' });
  const settled = skipReveal(state, T0);
  assert.ok(settled.ok);
  const owner = settled.state.scores![target.seat]!;
  assert.equal(owner.likes, 1);
  assert.equal(owner.votes, CHAIN_VOTE_POINTS);
  assert.equal(owner.best, CHAIN_BEST_POINTS);
  assert.equal(owner.total, owner.relay + owner.complete + owner.votes + owner.best);
  assert.equal(settled.state.finished, true);
});

test('最佳画作：全员 0 票时没有', () => {
  const state = playAll(start(4));
  assert.equal(bestDrawing(state), undefined);
});

test('投票：按座位建表、按走查顺序产出、截图重试到上限按弃票', () => {
  let state = playAll(start(4));
  const drawings = drawingSteps(state);
  assert.equal(drawings.length, 8, '4 人 4 轮共 8 幅画');
  for (const seat of seatsOf(4))
    for (const drawing of drawings)
      assert.equal(
        voteStateOf(state, seat.id, keyOf(state, drawing)) !== undefined,
        drawing.seat !== seat.id,
      );
  const tasks = dueTasks(state, T0);
  const order = tasks.map((task) => task.key);
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    '先放的画先收票',
  );
  assert.ok(tasks.every((task) => task.kind === 'vote' && task.voter !== 'user'));
  const target = drawings.find((item) => item.seat !== 'c1')!;
  const key = keyOf(state, target);
  for (let i = 0; i < MAX_RENDER_RETRIES - 1; i += 1) {
    state = markVoteRender(state, 'c1', key);
    state = retryVoteRender(state, 'c1', key);
    assert.equal(voteStateOf(state, 'c1', key)?.status, 'waiting');
  }
  state = markVoteRender(state, 'c1', key);
  state = retryVoteRender(state, 'c1', key);
  assert.equal(voteStateOf(state, 'c1', key)?.status, 'cancelled');
});

test('结算把在途的票作废', () => {
  let state = playAll(start(4));
  const target = drawingSteps(state).find((item) => item.seat !== 'c1')!;
  state = setVoteStatus(state, 'c1', keyOf(state, target), 'calling');
  const settled = skipReveal(state, T0);
  assert.ok(settled.ok);
  assert.equal(voteStateOf(settled.state, 'c1', keyOf(state, target))?.status, 'cancelled');
});

test('走查：每条链 R + 2 步，推到最后一步才结算，只能往前', () => {
  const state = playAll(start(4));
  const total = revealCount(state);
  assert.equal(total, 4 * (4 + 2));
  assert.equal(revealPosition(state, 1, 0), 6 + 2);
  let current = state;
  for (let step = 1; step < total; step += 1) {
    const result = advanceReveal(current, step, T0);
    assert.ok(result.ok);
    current = result.state;
    assert.equal(current.finished, false);
  }
  const last = advanceReveal(current, total, T0);
  assert.ok(last.ok);
  assert.equal(last.state.phase, 'done');
  const back = advanceReveal(state, 0, T0);
  assert.ok(back.ok);
  assert.equal(back.state.revealAt, 0);
});

test('用户只能在走查阶段给不是自己画的画点赞', () => {
  const state = playAll(start(4));
  const mine = drawingSteps(state).find((item) => item.seat === 'user')!;
  assert.equal(userVote(state, keyOf(state, mine)).ok, false);
  const other = drawingSteps(state).find((item) => item.seat !== 'user')!;
  const voted = userVote(state, keyOf(state, other));
  assert.ok(voted.ok);
  assert.equal(voteStateOf(voted.state, 'user', keyOf(state, other))?.status, 'like');
});

test('聊天防泄题：命中任何一条链未揭晓的词都隐藏，放过的棒不再过滤', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  const secret = chosen.state.chains[2]!.origin!.answer;
  const dropped = characterLine(chosen.state, 'c1', `我觉得是${secret}`, at(30));
  assert.ok(dropped.ok);
  assert.equal(dropped.value.kind, 'dropped', '别的链的原词也要隐藏');
  const reveal = playAll(chosen.state);
  assert.ok(secretsOf(reveal).some((item) => item.answer === secret));
  const moved = advanceReveal(reveal, revealPosition(reveal, 2, 0), T0);
  assert.ok(moved.ok);
  assert.ok(!secretsOf(moved.state).some((item) => item.answer === secret), '放过的棒不再过滤');
});

test('暂停：这一轮角色未交的棒回到未发起，投票回到等待，用户猜棒要重新回报', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  let current = chosen.state;
  const tasks = dueTasks(current, T0);
  for (const task of tasks) current = markRequested(current, task.key);
  const paused = pause(current, at(30));
  for (const task of tasks)
    assert.equal(
      roundSteps(paused).find((step) => keyOf(paused, step) === task.key)?.requested,
      false,
      '中止的调用不算已发起',
    );
  assert.equal(paused.clock.since, null);
  assert.equal(resume(paused, at(60)).clock.since, at(60));
  // 用户猜棒。
  let guessing = finishRound(current, () => '');
  guessing = markShown(guessing, at(90));
  const again = resume(pause(guessing, at(95)), at(200));
  assert.equal(again.shown, false, '重开后要重新回报已显示');
  assert.equal(limitOf(again), 180);
});

test('用户的画棒到点由调用方收画，tick 不替它收', () => {
  const chosen = chooseOrigin(start(3), 0, T0);
  assert.ok(chosen.ok);
  const state = chosen.state;
  assert.equal(drawingDue(state, at(ROUND_SECONDS - 1)), false);
  assert.equal(drawingDue(state, at(ROUND_SECONDS)), true);
  assert.equal(tick(state, at(ROUND_SECONDS + 5)).chains[0]!.steps[0]!.done, undefined);
  assert.ok(dueTasks(state, at(ROUND_SECONDS)).some((task) => task.kind === 'finish-draw'));
});

test('过期结果：不在当前轮的棒不再接受提交', () => {
  const chosen = chooseOrigin(start(4), 0, T0);
  assert.ok(chosen.ok);
  const current = finishRound(chosen.state, () => '');
  const old = current.chains[1]!.steps[0]!;
  assert.equal(isPending(current, keyOf(current, old)), false);
  assert.equal(
    submitDrawing(current, { key: keyOf(current, old), seat: old.seat, segments: SEG, now: T0 }).ok,
    false,
  );
  assert.equal(stepKey(current, 1, 0), keyOf(current, old));
});
