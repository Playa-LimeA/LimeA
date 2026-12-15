import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FACE_COUNT,
  FACES,
  HAND_SIZE,
  MAX_LIMIT,
  MIN_LIMIT,
  REVEAL_FALLBACK_SECONDS,
  TURN_FALLBACK_SECONDS,
  TURN_SECONDS,
  WILD_COUNT,
  estimateCalls,
  rankSeats,
} from '../../../shared/games/bluff-tavern/scoring.ts';
import { reactionPrompt, turnPrompt } from './ai-prompts.ts';
import * as rules from './cards.ts';
import { knowledgeOf, userGameView } from './knowledge.ts';

const T0 = 1_000_000;

function seats(count: number): rules.SeatState[] {
  return [
    { id: 'user', kind: 'user', name: '阿测', color: '#000' },
    ...['小葵', '阿杰', '米拉'].slice(0, count - 1).map((name, index) => ({
      id: `c${index + 1}`,
      kind: 'character' as const,
      characterId: `id${index + 1}`,
      name,
      color: '#111',
    })),
  ];
}

function match(count = 4, seed = 7) {
  return rules.createMatch({ seed, seats: seats(count), gameCount: 1, now: T0 });
}

function meta(state: rules.MatchState) {
  return {
    seats: state.seats.map((seat) => ({ id: seat.id, name: seat.name })),
    gameIndex: state.game.index,
    gameCount: state.gameCount,
  };
}

/** 让当前轮到的人出牌：角色经由调用标记落地，用户直接提交。 */
function act(state: rules.MatchState, move: rules.Move, now = T0): rules.MatchState {
  const seat = state.game.turnSeat;
  if (seat === state.userSeat) {
    const result = rules.submitUserMove(state, move, now);
    assert.equal(result.ok, true, `用户行动应当成功：${JSON.stringify(move)}`);
    return (result as { state: rules.MatchState }).state;
  }
  const calling = rules.markTurnCalling(state, seat, state.game.turnId);
  const applied = rules.applyCharacterMove(calling, seat, state.game.turnId, move, '来吧', now);
  assert.ok(applied);
  assert.equal(applied.fallback, false, `角色行动应当合法：${JSON.stringify(move)}`);
  return applied.state;
}

function firstCard(state: rules.MatchState): string {
  return state.game.hands[state.game.turnSeat]![0]!.id;
}

test('牌组：万用牌 2 张、其余三位各 6 张，手牌互不相交，编号唯一', () => {
  for (let seed = 1; seed < 30; seed += 1) {
    const state = match(4, seed);
    const { game } = state;
    const all = Object.values(game.hands).flat();
    assert.equal(all.length, 4 * HAND_SIZE);
    assert.equal(new Set(all.map((card) => card.id)).size, all.length);
    for (const face of all.map((card) => card.face)) assert.ok(FACES.includes(face));
    assert.notEqual(game.target, game.wild);
    for (const face of FACES) {
      const count = all.filter((card) => card.face === face).length;
      assert.ok(count <= (face === game.wild ? WILD_COUNT : FACE_COUNT));
    }
    for (const limit of Object.values(game.custody.limits)) {
      assert.ok(limit >= MIN_LIMIT && limit <= MAX_LIMIT);
    }
  }
  const twoPlayers = match(2, 3);
  assert.equal(Object.values(twoPlayers.game.hands).flat().length, 2 * HAND_SIZE);
});

test('编号与牌面、与上一轮无关', () => {
  const byFace = new Map<string, Set<string>>();
  const seen = new Set<string>();
  let repeats = 0;
  for (let seed = 1; seed < 40; seed += 1) {
    const state = match(4, seed);
    for (const card of Object.values(state.game.hands).flat()) {
      const set = byFace.get(card.face) ?? new Set();
      set.add(card.id[0]!);
      byFace.set(card.face, set);
      if (seen.has(card.id)) repeats += 1;
      seen.add(card.id);
    }
  }
  // 每种牌面的编号首字符都分散在很多种字符上，看不出规律。
  for (const set of byFace.values()) assert.ok(set.size >= 10);
  assert.ok(repeats < 10);
});

test('第一手不能拍桌；出完的人被跳过；只剩一人有牌时只能拍桌', () => {
  let state = match(3, 11);
  assert.deepEqual(rules.turnOptions(state.game), { canPlay: true, canChallenge: false });
  const blocked =
    state.game.turnSeat === state.userSeat
      ? rules.submitUserMove(state, { action: 'challenge' }, T0)
      : { ok: false };
  assert.equal(blocked.ok, false);

  // 一直让每个人一次出 3 张、再出 2 张，直到只剩一个人有牌。
  for (let guard = 0; guard < 20 && rules.turnOptions(state.game).canPlay; guard += 1) {
    const hand = state.game.hands[state.game.turnSeat]!;
    const count = Math.min(3, hand.length);
    const before = state.game.turnSeat;
    state = act(state, { action: 'play', cards: hand.slice(0, count).map((card) => card.id) });
    if (state.game.hands[before]!.length === 0) {
      assert.notEqual(state.game.turnSeat, before, '出完的人不再轮到');
    }
  }
  const holders = Object.entries(state.game.hands).filter(([, hand]) => hand.length > 0);
  assert.equal(holders.length, 1);
  assert.equal(holders[0]![0], state.game.turnSeat);
  assert.deepEqual(rules.turnOptions(state.game), { canPlay: false, canChallenge: true });
  // 最近的一手来自别人（可能是已经出完的人）。
  assert.notEqual(state.game.pile.at(-1)!.seat, state.game.turnSeat);
});

test('翻牌判定：含万用牌算真；吹牛出牌人受罚，冤枉人拍桌的人受罚', () => {
  for (let seed = 1; seed < 60; seed += 1) {
    let state = match(4, seed);
    const leader = state.game.turnSeat;
    const hand = state.game.hands[leader]!;
    const card = hand[0]!;
    state = act(state, { action: 'play', cards: [card.id] });
    const challenger = state.game.turnSeat;
    state = act(state, { action: 'challenge' });
    const reveal = state.game.reveal!;
    const honest = card.face === state.game.target || card.face === state.game.wild;
    assert.equal(reveal.lie, !honest);
    assert.equal(reveal.loser, honest ? challenger : leader);
    assert.equal(reveal.stamps, 1);
    assert.equal(reveal.jailed, false, '第一个章一定放过');
    assert.equal(state.game.stage, 'reveal');
    assert.equal(state.game.custody.stamps[reveal.loser], 1);
    // 只有角色有反应调用。
    for (const seat of Object.keys(reveal.reactions)) assert.notEqual(seat, state.userSeat);
  }
});

test('攒到上限被收押；翻牌阶段不判定胜负，播完才进入结算', () => {
  let state = match(2, 5);
  state.game.custody.limits = { user: 2, c1: 2 };
  let rounds = 0;
  while (state.game.stage !== 'settled' && rounds < 10) {
    rounds += 1;
    // 每轮：先手扣一张，下一位拍桌。
    state = act(state, { action: 'play', cards: [firstCard(state)] });
    state = act(state, { action: 'challenge' });
    assert.equal(state.game.stage, 'reveal');
    assert.equal(state.finished, false, '翻牌阶段不结束');
    const reveal = state.game.reveal!;
    state = rules.markRevealShown(state, reveal.id, T0);
    if (reveal.jailed) break;
    // 下一轮的先手是受罚的人。
    assert.equal(state.game.turnSeat, reveal.loser);
  }
  assert.equal(state.game.stage, 'settled');
  assert.equal(state.finished, true);
  assert.equal(state.winners.length, 1);
  assert.equal(state.totals[state.winners[0]!]!.wins, 1);
  assert.equal(Object.keys(knowledgeOf(state, 'user').game.limits).length, 2, '结束后公开全部上限');
});

test('受罚的人被收押后，下一轮从他的下一位开始，且不再发牌给他', () => {
  let state = match(4, 9);
  const order = state.seats.map((seat) => seat.id);
  for (let guard = 0; guard < 30; guard += 1) {
    state = act(state, { action: 'play', cards: [firstCard(state)] });
    state = act(state, { action: 'challenge' });
    const reveal = state.game.reveal!;
    state.game.custody.limits[reveal.loser] = reveal.stamps;
    state.game.reveal!.jailed = true;
    state.game.custody.jailed.push(reveal.loser);
    state = rules.markRevealShown(state, reveal.id, T0);
    const expected = order[(order.indexOf(reveal.loser) + 1) % order.length]!;
    if (state.game.stage === 'turn') {
      assert.equal(state.game.hands[reveal.loser]!.length, 0, '收押的人不再发牌');
      const free = order.filter((id) => !state.game.custody.jailed.includes(id));
      let starter = expected;
      while (!free.includes(starter)) starter = order[(order.indexOf(starter) + 1) % order.length]!;
      assert.equal(state.game.turnSeat, starter);
    } else break;
  }
  assert.equal(state.game.stage, 'settled');
});

test('决策器输出必定合法', () => {
  for (let seed = 1; seed < 80; seed += 1) {
    let state = match(3, seed);
    for (let step = 0; step < 12 && state.game.stage === 'turn'; step += 1) {
      const seat = state.game.turnSeat;
      const { move } = rules.fallbackMove(structuredClone(state));
      if (seat === state.userSeat) {
        const result = rules.submitUserMove(state, move, T0);
        assert.equal(result.ok, true);
        state = (result as { state: rules.MatchState }).state;
      } else {
        const calling = rules.markTurnCalling(state, seat, state.game.turnId);
        const applied = rules.applyCharacterMove(calling, seat, state.game.turnId, null, null, T0)!;
        assert.equal(applied.fallback, true);
        // 代行也配一句中性台词。
        const last = applied.state.game.lines.at(-1)!;
        assert.equal(last.seat, seat);
        state = applied.state;
      }
    }
  }
});

test('角色给出不合法的牌编号时交给决策器；迟到的旧结果被丢弃', () => {
  let state = match(4, 2);
  while (state.game.turnSeat === state.userSeat)
    state = act(state, { action: 'play', cards: [firstCard(state)] });
  const seat = state.game.turnSeat;
  const turn = state.game.turnId;
  const calling = rules.markTurnCalling(state, seat, turn);
  const bad = rules.applyCharacterMove(
    calling,
    seat,
    turn,
    { action: 'play', cards: ['zzzz'] },
    null,
    T0,
  )!;
  assert.equal(bad.fallback, true);
  assert.equal(rules.applyCharacterMove(bad.state, seat, turn, null, null, T0), null);
  assert.equal(
    rules.applyCharacterMove(state, seat, turn, null, null, T0),
    null,
    '没有标记时不落地',
  );
});

test('用户计时从 turn-shown 开始，3 分钟兜底，暂停保留剩余时间', () => {
  let state = match(2, 1);
  while (state.game.turnSeat !== state.userSeat)
    state = act(state, { action: 'play', cards: [firstCard(state)] });
  const turn = state.game.userTurn!;
  assert.equal(turn.shown, false);
  // 没显示时 2 分钟不算超时。
  assert.equal(rules.tick(state, T0 + 120_000), state);
  const shown = rules.markTurnShown(state, turn.id, T0 + 10_000);
  assert.equal(rules.tick(shown, T0 + 10_000 + (TURN_SECONDS - 1) * 1000), shown);
  const paused = rules.pause(shown, T0 + 20_000);
  const resumed = rules.resume(paused, T0 + 500_000);
  assert.equal(rules.tick(resumed, T0 + 500_000 + 19_000), resumed);
  const expired = rules.tick(resumed, T0 + 500_000 + 21_000);
  assert.notEqual(expired.game.turnId, state.game.turnId, '超时后代为出手');
  assert.equal(
    rules.submitUserMove(resumed, { action: 'challenge' }, T0 + 500_000 + 21_000).ok,
    false,
  );
  // 兜底：一直没显示，3 分钟后开始计时。
  const fallback = rules.tick(state, T0 + (TURN_FALLBACK_SECONDS + TURN_SECONDS) * 1000 + 1);
  assert.notEqual(fallback.game.turnId, state.game.turnId);
});

test('翻牌阶段：60 秒兜底停表；暂停丢弃未完成的反应；提前上报时迟到的反应被丢弃', () => {
  let state = match(4, 4);
  state = act(state, { action: 'play', cards: [firstCard(state)] });
  state = act(state, { action: 'challenge' });
  const reveal = state.game.reveal!;
  const seats = Object.keys(reveal.reactions);
  assert.ok(seats.length >= 1);
  const calling = rules.markReactionsCalling(state, seats);
  assert.equal(rules.dueWork(calling), null);
  const paused = rules.pause(calling, T0 + 30_000);
  for (const seat of seats) assert.equal(paused.game.reveal!.reactions[seat]!.status, 'dropped');
  const resumed = rules.resume(paused, T0 + 900_000);
  assert.equal(rules.tick(resumed, T0 + 900_000 + 29_000), resumed);
  assert.equal(
    rules.tick(resumed, T0 + 900_000 + (REVEAL_FALLBACK_SECONDS - 30) * 1000 + 1).game.stage,
    'turn',
  );

  const early = rules.markRevealShown(calling, reveal.id, T0 + 1000);
  assert.equal(rules.applyReaction(early, reveal.id, seats[0]!, '迟到'), null);
  const landed = rules.applyReaction(calling, reveal.id, seats[0]!, '我就知道！')!;
  assert.equal(landed.game.reveal!.reactions[seats[0]!]!.status, 'done');
  assert.equal(rules.markRevealShown(calling, reveal.id + 99, T0), calling, '编号不对时不推进');
});

test('崩溃恢复：有出牌调用标记时由决策器落地，然后暂停', () => {
  let state = match(4, 6);
  while (state.game.turnSeat === state.userSeat)
    state = act(state, { action: 'play', cards: [firstCard(state)] });
  const seat = state.game.turnSeat;
  const calling = rules.markTurnCalling(state, seat, state.game.turnId);
  const recovered = rules.recover(calling, T0 + 5_000);
  assert.equal(recovered.game.turnCalling, null);
  assert.ok(
    recovered.game.pile.some((entry) => entry.seat === seat) || recovered.game.stage === 'reveal',
  );
});

test('多局：每局重抽上限、章数清零；排名按胜局再按总章数', () => {
  let state = rules.createMatch({ seed: 3, seats: seats(2), gameCount: 3, now: T0 });
  state.game.custody.limits = { user: 2, c1: 2 };
  for (let guard = 0; guard < 10 && state.game.stage !== 'settled'; guard += 1) {
    state = act(state, { action: 'play', cards: [firstCard(state)] });
    state = act(state, { action: 'challenge' });
    state = rules.markRevealShown(state, state.game.reveal!.id, T0);
  }
  assert.equal(state.game.stage, 'settled');
  assert.equal(state.finished, false);
  const next = rules.nextGame(state, T0);
  assert.equal(next.ok, true);
  const second = (next as { state: rules.MatchState }).state;
  assert.equal(second.game.index, 1);
  assert.deepEqual(second.game.custody.stamps, { user: 0, c1: 0 });
  assert.deepEqual(second.game.custody.jailed, []);
  assert.deepEqual(
    rankSeats({ a: { wins: 2, stamps: 5 }, b: { wins: 2, stamps: 3 }, c: { wins: 0, stamps: 0 } }),
    {
      a: 2,
      b: 1,
      c: 3,
    },
  );
  const estimate = estimateCalls(3, 1);
  assert.ok(estimate.min >= 30 && estimate.max <= 160 && estimate.min < estimate.max);
});

test('防泄露：别人手牌、未翻开的牌和上限不同，同一座位拼出的提示词逐字相同', () => {
  let state = match(4, 21);
  state = act(state, { action: 'play', cards: [firstCard(state)] });
  state = act(state, { action: 'play', cards: [firstCard(state)] });
  const seat = 'c2';
  const twin = structuredClone(state);
  // 改掉别人手里和桌上未翻开牌的牌面，以及所有人的上限，保持张数不变。
  for (const [id, hand] of Object.entries(twin.game.hands))
    if (id !== seat) for (const card of hand) card.face = card.face === 'gpt' ? 'gemini' : 'gpt';
  for (const entry of twin.game.pile) for (const card of entry.cards) card.face = 'deepseek';
  for (const id of Object.keys(twin.game.custody.limits)) twin.game.custody.limits[id] = 5;
  for (const id of Object.keys(state.game.custody.limits)) state.game.custody.limits[id] = 2;
  const options = rules.turnOptions(state.game);
  assert.equal(
    turnPrompt(knowledgeOf(state, seat), meta(state), options),
    turnPrompt(knowledgeOf(twin, seat), meta(twin), options),
  );
  assert.deepEqual(
    userGameView({ ...state, userSeat: seat }, T0, undefined),
    userGameView({ ...twin, userSeat: seat }, T0, undefined),
  );
  // 提示词里有自己的手牌编号，没有别人的。
  const prompt = turnPrompt(knowledgeOf(state, seat), meta(state), options);
  for (const card of state.game.hands[seat]!) assert.ok(prompt.includes(card.id));
  for (const [id, hand] of Object.entries(state.game.hands))
    if (id !== seat) for (const card of hand) assert.ok(!prompt.includes(card.id));
  for (const entry of state.game.pile)
    for (const card of entry.cards) assert.ok(!prompt.includes(card.id));
});

test('反应提示词只给翻牌结果，不说放过还是收押', () => {
  let state = match(4, 8);
  state = act(state, { action: 'play', cards: [firstCard(state)] });
  state = act(state, { action: 'challenge' });
  const reveal = state.game.reveal!;
  for (const seat of Object.keys(reveal.reactions)) {
    const prompt = reactionPrompt(knowledgeOf(state, seat), meta(state));
    assert.ok(!prompt.includes('放过') && !prompt.includes('被收押了'));
    assert.ok(
      prompt.includes(
        `你现在有 ${state.game.custody.stamps[seat] === reveal.stamps && seat === reveal.loser ? reveal.stampsBefore : state.game.custody.stamps[seat]} 个嫌疑章`,
      ),
    );
  }
});
