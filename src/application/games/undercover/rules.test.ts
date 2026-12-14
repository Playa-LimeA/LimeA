import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeGuess } from '../../../shared/games/text-match.ts';
import { rankUndercover } from '../../../shared/games/undercover/scoring.ts';
import * as rules from './rules.ts';
import { WORD_PAIRS } from './words.ts';

function makeSeats(count: number): rules.SeatState[] {
  const names = ['你', '小葵', '阿杰', '米拉', '阿柠', '林风', '苏晴', '程远'];
  return Array.from({ length: count }, (_, index) =>
    index === 0
      ? { id: 'user', kind: 'user' as const, name: names[0]!, color: '#e2b04a' }
      : {
          id: `c${index}`,
          kind: 'character' as const,
          characterId: `char-${index}`,
          name: names[index]!,
          color: '#6cc3a0',
        },
  );
}

/** 驱动当前阶段的所有人完成描述/发言/平票补充。 */
function completeSpeechStage(state: rules.MatchState, now: number): rules.MatchState {
  let current = state;
  const stage = current.game.stage;
  while (current.game.stage === stage && current.game.queue.length > 0) {
    const speaker = current.game.queue[0]!;
    if (speaker === current.userSeat) {
      const res = rules.submitUserText(current, `我的${stage}内容`, now);
      assert.equal(res.ok, true);
      if (res.ok === true) current = res.state;
    } else {
      const res = rules.applyCharacterSpeech(current, speaker, `${speaker}的${stage}`, now);
      assert.equal(res.ok, true);
      if (res.ok === true) current = res.state;
    }
  }
  return current;
}

/** 驱动所有投票者按指定映射投票。 */
function completeVoteStage(
  state: rules.MatchState,
  targets: Record<string, string | null>,
  now: number,
): rules.MatchState {
  let current = state;
  for (const voter of [...current.game.voters]) {
    const target = targets[voter] ?? null;
    if (voter === current.userSeat) {
      const res = rules.submitUserVote(current, target, now);
      assert.equal(res.ok, true);
      if (res.ok === true) current = res.state;
    } else {
      const res = rules.applyCharacterVote(
        current,
        voter,
        target,
        target ? `怀疑${target}` : null,
        now,
      );
      assert.equal(res.ok, true);
      if (res.ok === true) current = res.state;
    }
  }
  return current;
}

test('词库：至少 150 对，每个词不少于 2 字，词对内互不为子串，所有词全局不重复', () => {
  assert.ok(WORD_PAIRS.length >= 150, `词对数量应不少于 150，实际 ${WORD_PAIRS.length}`);
  const seenPairs = new Set<string>();
  const seenWords = new Set<string>();
  for (const pair of WORD_PAIRS) {
    assert.ok(!seenPairs.has(pair.id), `重复词对：${pair.id}`);
    seenPairs.add(pair.id);
    const [a, b] = pair.words;
    assert.ok([...a].length >= 2, `词过短：${a}`);
    assert.ok([...b].length >= 2, `词过短：${b}`);
    const na = normalizeGuess(a);
    const nb = normalizeGuess(b);
    assert.notEqual(na, nb, `词对内两词相同：${pair.id}`);
    assert.ok(!a.includes(b) && !b.includes(a), `词对内互为子串：${pair.id}`);
    assert.ok(!na.includes(nb) && !nb.includes(na), `规范化后互为子串：${pair.id}`);
    assert.ok(!seenWords.has(na), `词库存在重复词：${a}`);
    assert.ok(!seenWords.has(nb), `词库存在重复词：${b}`);
    seenWords.add(na);
    seenWords.add(nb);
  }
});

test('发词随机、各人数下卧底人数正确且用户也可能成为卧底', () => {
  for (const [count, expectedSpies] of [
    [4, 1],
    [5, 1],
    [6, 2],
    [7, 2],
    [8, 2],
  ] as const) {
    const state = rules.createMatch({
      seed: count * 97,
      gameCount: 1,
      seats: makeSeats(count),
      now: 1000,
    });
    assert.equal(state.game.undercover.length, expectedSpies);
    assert.notEqual(state.game.civilianWord, state.game.undercoverWord);
    for (const seat of state.seats) {
      const own = rules.wordOf(state.game, seat.id);
      const other = rules.otherWordOf(state.game, seat.id);
      assert.notEqual(own, other);
    }
  }
  let userWasSpy = false;
  let userWasCivilian = false;
  let swapped = false;
  let unswapped = false;
  for (let seed = 1; seed <= 60; seed += 1) {
    const state = rules.createMatch({ seed, gameCount: 1, seats: makeSeats(5), now: 1000 });
    if (rules.roleOf(state.game, 'user') === 'undercover') userWasSpy = true;
    else userWasCivilian = true;
    const pair = WORD_PAIRS.find((item) => item.id === state.game.pairId)!;
    if (state.game.civilianWord === pair.words[1]) swapped = true;
    else unswapped = true;
  }
  assert.ok(userWasSpy && userWasCivilian, '用户既可能是卧底也可能是平民');
  assert.ok(swapped && unswapped, '平民词与卧底词方向随机');
});

test('描述与发言顺序相同，下一轮从上一轮首位描述者的下一位存活者开始', () => {
  const start = rules.createMatch({ seed: 7, gameCount: 1, seats: makeSeats(5), now: 1000 });
  const round0Order = [...start.game.roundOrder];
  const firstSeat = round0Order[0]!;
  let state = completeSpeechStage(start, 1000);
  assert.equal(state.game.stage, 'statement');
  assert.deepEqual(state.game.queue, round0Order, '发言阶段沿用描述阶段顺序');

  state = completeSpeechStage(state, 1000);
  assert.equal(state.game.stage, 'vote');

  // 投出一位平民（如果首位恰好是平民就投出首位，检验首位出局后顺延到下一位）。
  const victim =
    rules.roleOf(state.game, firstSeat) === 'civilian'
      ? firstSeat
      : state.seats.find((s) => rules.roleOf(state.game, s.id) === 'civilian')!.id;
  const targets = Object.fromEntries(
    state.game.voters.map((voter) => [voter, voter === victim ? null : victim]),
  );
  state = completeVoteStage(state, targets, 2000);
  assert.equal(state.game.round, 1);
  assert.equal(state.game.stage, 'describe');
  assert.ok(!state.game.alive.includes(victim));
  assert.equal(state.game.out[victim]?.role, 'civilian');

  const expectedNextIndex = (start.game.firstSpeakerIndex + 1) % state.seats.length;
  let cursor = expectedNextIndex;
  while (!state.game.alive.includes(state.seats[cursor]!.id))
    cursor = (cursor + 1) % state.seats.length;
  assert.equal(state.game.roundOrder[0], state.seats[cursor]!.id);
});

test('全员弃权无人出局；平票补描述并排除并列者重投；重投平票与全员并列均无人出局', () => {
  // 1) 全员弃权
  let state = rules.createMatch({ seed: 11, gameCount: 1, seats: makeSeats(5), now: 1000 });
  state = completeSpeechStage(state, 1000);
  state = completeSpeechStage(state, 1000);
  state = completeVoteStage(state, {}, 2000);
  assert.equal(state.game.round, 1);
  assert.equal(state.game.alive.length, 5);
  assert.equal(state.game.log.at(-1)?.kind, 'none');

  // 2) 平票：c1 与 c2 各得 2 票，进入 tie 仅 c1、c2 补描述，随后 revote 仅 user、c3、c4 投票
  state = completeSpeechStage(state, 3000);
  state = completeSpeechStage(state, 3000);
  state = completeVoteStage(state, { user: 'c1', c3: 'c1', c4: 'c2', c1: 'c2', c2: null }, 4000);
  assert.equal(state.game.stage, 'tie');
  assert.deepEqual(state.game.tied, ['c1', 'c2']);
  assert.deepEqual(state.game.queue, ['c1', 'c2']);

  state = completeSpeechStage(state, 5000);
  assert.equal(state.game.stage, 'revote');
  assert.deepEqual(state.game.voters, ['user', 'c3', 'c4'], '并列者不参与重投');
  // 投非并列者被拒绝
  const invalid = rules.submitUserVote(state, 'c3', 5000);
  assert.equal(invalid.ok, false);
  if (invalid.ok === false) assert.equal(invalid.error, 'invalid');

  // 重投仍平票（user -> c1, c3 -> c2, c4 -> 弃权）→ 无人出局
  state = completeVoteStage(state, { user: 'c1', c3: 'c2', c4: null }, 6000);
  assert.equal(state.game.round, 2);
  assert.equal(state.game.alive.length, 5);
  assert.equal(state.game.log.at(-1)?.kind, 'none');

  // 3) 所有存活的人都在并列里（无人能参与重投）→ 直接无人出局
  state = completeSpeechStage(state, 7000);
  state = completeSpeechStage(state, 7000);
  state = completeVoteStage(state, { user: 'c1', c1: 'c2', c2: 'c3', c3: 'c4', c4: 'user' }, 8000);
  assert.equal(state.game.round, 3);
  assert.equal(state.game.alive.length, 5);
  assert.equal(state.game.log.at(-1)?.kind, 'none');
});

test('轮数上限（开局人数 + 1 轮）触发卧底获胜', () => {
  let state = rules.createMatch({ seed: 23, gameCount: 1, seats: makeSeats(5), now: 1000 });
  // 5 人局最多 6 轮，每轮全员弃权
  for (let round = 0; round < 6; round += 1) {
    assert.equal(state.finished, false);
    state = completeSpeechStage(state, 1000 + round * 1000);
    state = completeSpeechStage(state, 1000 + round * 1000);
    state = completeVoteStage(state, {}, 1500 + round * 1000);
  }
  assert.equal(state.finished, true);
  assert.equal(state.game.winner, 'undercover');
  assert.equal(state.game.stage, 'settled');
});

test('多局对局不重复出词对，累计总分并按规则排名', () => {
  let state = rules.createMatch({ seed: 31, gameCount: 3, seats: makeSeats(5), now: 1000 });
  const pairs = new Set<string>([state.game.pairId]);
  for (let g = 0; g < 3; g += 1) {
    state = completeSpeechStage(state, 1000 + g * 10_000);
    state = completeSpeechStage(state, 1000 + g * 10_000);
    const spy = state.game.undercover[0]!;
    // 所有非卧底投中卧底，卧底弃权 -> 平民当轮获胜
    const targets = Object.fromEntries(
      state.game.voters.map((voter) => [voter, voter === spy ? null : spy]),
    );
    state = completeVoteStage(state, targets, 2000 + g * 10_000);
    assert.equal(state.game.winner, 'civilian');
    if (g < 2) {
      assert.equal(state.finished, false);
      assert.equal(state.game.stage, 'settled');
      const next = rules.nextGame(state, 3000 + g * 10_000);
      assert.equal(next.ok, true);
      if (next.ok === true) state = next.state;
      assert.ok(!pairs.has(state.game.pairId), '多局不重复词对');
      pairs.add(state.game.pairId);
    } else {
      assert.equal(state.finished, true);
    }
  }
  assert.equal(state.history.length, 3);
  const ranked = rankUndercover(
    state.seats.map((seat) => ({ id: seat.id, ...state.totals[seat.id]! })),
  );
  assert.equal(ranked[0]?.place, 1);
  assert.ok((ranked[0]?.total ?? 0) > 0);
});

test('用户计时：turn-shown 后开始计时、早到 tick 拒绝、3 分钟兜底、暂停保留剩余时间、超时提交无效', () => {
  let state = rules.createMatch({ seed: 5, gameCount: 1, seats: makeSeats(5), now: 10_000 });
  // 推进直到轮到用户描述
  while (state.game.queue[0] !== 'user') {
    const res = rules.applyCharacterSpeech(state, state.game.queue[0]!, '前置描述', 10_000);
    assert.equal(res.ok, true);
    if (res.ok === true) state = res.state;
  }
  assert.ok(state.game.userTurn);
  assert.equal(state.game.userTurn!.shown, false);
  const turnId = state.game.userTurn!.id;

  // 收到 turn-shown 前过了 100 秒，尚未触发 180 秒兜底，计时未走
  const beforeShown = rules.tick(state, 110_000);
  assert.equal(beforeShown, state);

  // 超过 180 秒（3 分钟兜底）自动启动计时，但未满 60 秒时限不超时
  const fallbackStarted = rules.tick(state, 200_000); // wait = 190s -> overflow 10s
  assert.equal(fallbackStarted.game.userTurn?.shown, true);
  assert.equal(fallbackStarted.game.queue[0], 'user');

  // 从 200_000 再过 50 秒（总计 60 秒）触发超时 -> 记为 null 并推进下一位
  const timedOut = rules.tick(fallbackStarted, 250_000);
  assert.notEqual(timedOut.game.queue[0], 'user');
  const userLog = timedOut.game.log.find((e) => e.kind === 'describe' && e.seat === 'user');
  assert.equal(userLog?.kind === 'describe' ? userLog.text : 'bad', null);

  // 正常 turn-shown + 暂停保存剩余时间 + 恢复继续 + 晚于截止提交被拒绝
  let shownState = rules.markTurnShown(state, turnId, 50_000);
  assert.equal(shownState.game.userTurn?.shown, true);
  // 早到的 tick 不变
  assert.equal(rules.tick(shownState, 70_000), shownState);
  // 过了 25 秒时暂停，再隔 500 秒恢复，此时应剩余 35 秒
  shownState = rules.pause(shownState, 75_000);
  shownState = rules.resume(shownState, 575_000);
  assert.equal(rules.tick(shownState, 609_000), shownState, '暂停期间不消耗剩余时间');
  // 晚于截止（+35s = 610_000）的提交无效
  const late = rules.submitUserText(shownState, '迟到的描述', 610_000);
  assert.equal(late.ok, false);
  if (late.ok === false) assert.equal(late.error, 'timeout');
});

test('文字检查：用户输入含自己词/屏蔽词拒绝、发言可跳过但描述不可跳过、角色理由去敏感词保留票', () => {
  let state = rules.createMatch({ seed: 9, gameCount: 1, seats: makeSeats(5), now: 1000 });
  while (state.game.queue[0] !== 'user') {
    const res = rules.applyCharacterSpeech(state, state.game.queue[0]!, '正常描述', 1000);
    assert.equal(res.ok, true);
    if (res.ok === true) state = res.state;
  }
  const ownWord = rules.wordOf(state.game, 'user');
  const withOwn = rules.submitUserText(state, `我觉得是${ownWord}吧`, 1000);
  assert.equal(withOwn.ok, false);
  if (withOwn.ok === false) assert.equal(withOwn.error, 'own-word');

  const withBlocked = rules.submitUserText(state, '你真是个傻逼', 1000);
  assert.equal(withBlocked.ok, false);
  if (withBlocked.ok === false) assert.equal(withBlocked.error, 'blocked');

  const skipDesc = rules.submitUserText(state, null, 1000);
  assert.equal(skipDesc.ok, false);
  if (skipDesc.ok === false) assert.equal(skipDesc.error, 'cannot-skip');

  // 超长自动截断到 30 字
  const longText = '一'.repeat(45);
  const okDesc = rules.submitUserText(state, longText, 1000);
  assert.equal(okDesc.ok, true);
  if (okDesc.ok === true) {
    state = okDesc.state;
    const entry = state.game.log.find((e) => e.kind === 'describe' && e.seat === 'user');
    assert.equal(entry?.kind === 'describe' ? [...(entry.text ?? '')].length : 0, 30);
  }

  // 投票理由清洗
  assert.equal(rules.sanitizeVoteReason(`因为我的词是${ownWord}`, ownWord), null);
  assert.equal(rules.sanitizeVoteReason('他像个智障', ownWord), null);
  assert.equal([...(rules.sanitizeVoteReason('很'.repeat(40), ownWord) ?? '')].length, 30);
  assert.equal(rules.sanitizeVoteReason('他刚才说得太含糊了', ownWord), '他刚才说得太含糊了');
});

test('正常暂停中止调用恢复后可继续；崩溃恢复将进行中调用直接按步骤落地不重发', () => {
  let state = rules.createMatch({ seed: 13, gameCount: 1, seats: makeSeats(5), now: 1000 });
  if (state.game.queue[0] === 'user') {
    const res = rules.submitUserText(state, '很常见', 1000);
    assert.equal(res.ok, true);
    if (res.ok === true) state = res.state;
  }
  const charSeat = state.game.queue[0]!;
  const calling = rules.markSpeakerCalling(state);
  assert.equal(rules.dueCharacterWork(calling), null);

  // 正常暂停：不落地，恢复后重新待调
  const paused = rules.pause(calling, 2000);
  assert.equal(paused.game.queue[0], charSeat);
  assert.deepEqual(rules.dueCharacterWork(paused), {
    kind: 'speech',
    stage: 'describe',
    seat: charSeat,
  });

  // 崩溃恢复：描述中的未知调用落地为 null 并推进队列
  const recovered = rules.recover(calling, 2000);
  assert.notEqual(recovered.game.queue[0], charSeat);
  const logged = recovered.game.log.find((e) => e.kind === 'describe' && e.seat === charSeat);
  assert.equal(logged?.kind === 'describe' ? logged.text : 'bad', null);

  // 投票阶段的崩溃恢复：已发出的投票落地为弃权
  let voting = completeSpeechStage(state, 3000);
  voting = completeSpeechStage(voting, 3000);
  assert.equal(voting.game.stage, 'vote');
  const charVoters = voting.game.voters.filter((id) => id !== 'user');
  const votingCalling = rules.markVotersCalling(voting, charVoters);
  const recoveredVote = rules.recover(votingCalling, 4000);
  for (const id of charVoters)
    assert.deepEqual(recoveredVote.game.pendingVotes[id], { target: null, reason: null });
  assert.equal(recoveredVote.game.votingCalling.length, 0);
});

test('角色台词清洗：剥掉塞进字段里的 JSON，超长时在标点处断开', () => {
  assert.equal(
    rules.unwrapNestedField('{"text": "白天泡在水里，夜里上岸啃草"}'),
    '白天泡在水里，夜里上岸啃草',
  );
  assert.equal(
    rules.unwrapNestedField('{"text":"灰扑扑一身，个头敦实'),
    '灰扑扑一身，个头敦实',
    '截断的 JSON 也能剥',
  );
  assert.equal(rules.unwrapNestedField('{"say": "{\\"say\\": \\"套了两层\\"}"}'), '套了两层');
  assert.equal(rules.unwrapNestedField('平常的一句话'), '平常的一句话');

  const clamped = rules.clampSpeech(
    '耳朵像蒲扇一样摊开，四条腿粗得像柱子，走起路来慢吞吞，还特别爱洗澡',
    30,
  );
  assert.equal(clamped, '耳朵像蒲扇一样摊开，四条腿粗得像柱子，走起路来慢吞吞。');
  assert.ok([...rules.clampSpeech('一'.repeat(40), 30)].length <= 30, '没有标点时硬截并加省略号');

  const verdict = rules.checkCharacterSpeech('{"text": "陆上体型最大的动物"}', '大象', 30);
  assert.deepEqual(verdict, { ok: true, text: '陆上体型最大的动物' });
  assert.equal(rules.sanitizeVoteReason('{"reason": "描述太含糊"}', '大象'), '描述太含糊');
});

test('谁是卧底主题词对清洗：过滤单字、标点、互为子串与重复词，并防止类别泄题', async () => {
  const { sanitizeGeneratedUndercoverWordBank } = await import('./word-bank.ts');
  const result = sanitizeGeneratedUndercoverWordBank(
    {
      name: '  饮品对决  ',
      pairs: [
        { first: '牛奶', second: '鲜牛奶', category: '饮品', difficulty: 1 },
        { first: '酒吧', second: '茶馆', category: '场所', difficulty: 1 },
        { first: '可乐！', second: '雪碧', category: '饮品', difficulty: 1 },
        { first: '拿铁', second: '美式', category: '拿铁咖啡', difficulty: 9 },
        { first: '拿铁', second: '摩卡', category: '咖啡', difficulty: 2 },
        { first: '乌龙茶', second: '普洱茶', category: '', difficulty: 3 },
      ],
    },
    '饮品主题',
  );
  assert.equal(result.name, '饮品对决');
  assert.deepEqual(result.pairs, [
    { id: 'cp1', words: ['拿铁', '美式'], category: '主题', difficulty: 2 },
    { id: 'cp2', words: ['乌龙茶', '普洱茶'], category: '主题', difficulty: 3 },
  ]);
});

test('自定义主题词对池开局：只从词对池抽词且多局不重复', () => {
  const pool = Array.from({ length: 8 }, (_, i) => ({
    id: `cp${i + 1}`,
    words: [`科幻甲${i + 1}`, `科幻乙${i + 1}`] as const,
    category: '科幻',
    difficulty: 2 as const,
  }));
  const seats = [
    { id: 'user', kind: 'user' as const, name: '你', color: '#111' },
    { id: 'c1', kind: 'character' as const, characterId: 'c1', name: '小葵', color: '#222' },
    { id: 'c2', kind: 'character' as const, characterId: 'c2', name: '阿杰', color: '#333' },
    { id: 'c3', kind: 'character' as const, characterId: 'c3', name: '林墨', color: '#444' },
  ];
  const state = rules.createMatch({ seed: 7, gameCount: 2, wordPool: pool, seats, now: 0 });
  assert.ok(pool.some((pair) => pair.id === state.game.pairId));
  assert.equal(state.wordPool?.length, 8);
  const firstPairId = state.game.pairId;
  const settled: rules.MatchState = {
    ...state,
    game: { ...state.game, stage: 'settled' },
  };
  const next = rules.nextGame(settled, 1000);
  assert.equal(next.ok, true);
  assert.ok(pool.some((pair) => pair.id === next.state.game.pairId));
  assert.notEqual(next.state.game.pairId, firstPairId, '下一局不重复上一局词对');
});
