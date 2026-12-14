import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { UndercoverMatchView } from '../../../shared/games/undercover/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';
import { createGameRouter } from '../kernel/game-router.ts';
import { createDrawGuessService } from '../draw-guess/match-service.ts';
import { describePromptParts, statementPromptParts, votePromptParts } from './ai-prompts.ts';
import { createUndercoverService, type UndercoverServiceOptions } from './match-service.ts';
import * as rules from './rules.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

interface RecordedCall {
  purpose: 'describe' | 'tie' | 'statement' | 'vote' | 'revote' | 'word-bank';
  character: string;
  offeringId?: string | undefined;
  prompt: string;
  ownWord: string;
  startedAt: number;
  finishedAt: number;
}

function detectPurpose(prompt: string): RecordedCall['purpose'] {
  if (prompt.includes('平票补充阶段')) return 'tie';
  if (prompt.includes('轮到你描述自己的词')) return 'describe';
  if (prompt.includes('轮到你在投票前发言')) return 'statement';
  if (prompt.includes('进入平票重投')) return 'revote';
  return 'vote';
}

function extractOwnWord(prompt: string): string {
  return /你的词是：“([^”]+)”/.exec(prompt)?.[1] ?? '';
}

function extractCandidates(prompt: string): string[] {
  const line = /本轮可投的人[^：]*：([^\n。]+)/.exec(prompt)?.[1] ?? '';
  return line
    .split('、')
    .map((item) => item.trim())
    .filter(Boolean);
}

async function createFixture(
  t: TestContext,
  handler: (
    call: {
      purpose: RecordedCall['purpose'];
      character: string;
      prompt: string;
      ownWord: string;
      candidates: string[];
      signal: AbortSignal;
      timeoutMs: number;
    },
    index: number,
  ) => Promise<unknown> | unknown,
  options?: {
    characterCount?: number;
    random?: () => number;
    speech?: UndercoverServiceOptions['speech'];
  },
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-undercover-'));
  const database = await openDatabase({
    databasePath: join(directory, 'data.sqlite'),
    migrationsDirectory,
  });
  const sync = database.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    (Object.keys(sync) as (keyof SyncGameStore)[])
      .filter((key) => key.includes('Game') || key.includes('UndercoverWordBank'))
      .map((key) => [
        key,
        async (...args: unknown[]) => (sync[key] as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as GameStore;

  let clock = 1_000_000;
  let seq = 0;
  const calls: RecordedCall[] = [];
  const views: UndercoverMatchView[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const model: GameModelGateway = {
    describe: async (selection) =>
      selection
        ? { label: `指定-${selection.offeringId}`, imageInput: selection.offeringId !== 'blind' }
        : { label: '纯文本测试模型', imageInput: false },
    async request(input) {
      const index = seq++;
      const purpose = !input.character ? 'word-bank' : detectPurpose(input.prompt);
      const ownWord = extractOwnWord(input.prompt);
      const candidates =
        purpose === 'vote' || purpose === 'revote' ? extractCandidates(input.prompt) : [];
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const startedAt = Date.now();
      try {
        const value = await handler(
          {
            purpose,
            character: input.character?.name ?? '',
            prompt: input.prompt,
            ownWord,
            candidates,
            signal: input.signal,
            timeoutMs: input.timeoutMs,
          },
          index,
        );
        const finishedAt = Date.now();
        calls.push({
          purpose,
          character: input.character?.name ?? '',
          offeringId: input.selection?.offeringId,
          prompt: input.prompt,
          ownWord,
          startedAt,
          finishedAt,
        });
        return { value, usage: { inputTokens: 10 } };
      } finally {
        inFlight -= 1;
      }
    },
  };

  const allChars = [
    { characterId: 'c1', revision: 2, name: '小葵', description: '', avatar: null, portrait: null },
    { characterId: 'c2', revision: 1, name: '阿杰', description: '', avatar: null, portrait: null },
    { characterId: 'c3', revision: 1, name: '米拉', description: '', avatar: null, portrait: null },
    { characterId: 'c4', revision: 3, name: '阿柠', description: '', avatar: null, portrait: null },
    { characterId: 'c5', revision: 1, name: '林风', description: '', avatar: null, portrait: null },
    { characterId: 'c6', revision: 1, name: '苏晴', description: '', avatar: null, portrait: null },
    { characterId: 'c7', revision: 1, name: '程远', description: '', avatar: null, portrait: null },
  ].slice(0, options?.characterCount ?? 4);

  const service = createUndercoverService({
    store,
    characters: { list: async () => allChars },
    model,
    emit: (view) => views.push(view),
    now: () => clock,
    random: options?.random ?? (() => 0.37),
    ...(options?.speech ? { speech: options.speech } : {}),
  });

  t.after(async () => {
    service.close();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });

  return {
    service,
    store,
    characters: { list: async () => allChars },
    model,
    sync,
    calls,
    views,
    get maxInFlight() {
      return maxInFlight;
    },
    advance(seconds: number) {
      clock += seconds * 1000;
    },
    now: () => clock,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((done) => setTimeout(done, 15));
  }
}

test('防泄题与视图裁剪：整局提示词不含另一个词，结束前用户视图不含另一个词和未公布身份', async (t) => {
  const env = await createFixture(t, (call) => {
    if (call.purpose === 'describe' || call.purpose === 'tie')
      return { text: `${call.character}觉得这东西很常见` };
    if (call.purpose === 'statement') return { say: `${call.character}正在仔细观察大家` };
    const pick = call.candidates.find((name) => name !== '阿测') ?? call.candidates[0];
    return pick ? { vote: pick, reason: '感觉他的说法最可疑' } : { abstain: true };
  });

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4'],
    games: 1,
    userName: '阿测',
  });
  assert.equal(created.op, 'match');
  if (created.op !== 'match' || created.game !== 'undercover') return;
  const matchId = created.view.id;

  // 检验后台拼装部分（systemContext + task）绝不含另一个词与未公布身份。
  const rawRecord = env.sync.getGameMatch(matchId)!;
  const rawState = rawRecord.state as rules.MatchState;
  const otherUserWord = rules.otherWordOf(rawState.game, 'user');
  for (const seat of rawState.seats.filter((item) => item.kind === 'character')) {
    const other = rules.otherWordOf(rawState.game, seat.id);
    const dParts = describePromptParts(rawState, seat.id, 'describe');
    const sParts = statementPromptParts(rawState, seat.id);
    const vParts = votePromptParts(rawState, seat.id, rules.candidatesFor(rawState.game, seat.id));
    for (const part of [dParts, sParts, vParts]) {
      assert.ok(!part.systemContext.includes(other), 'systemContext 不含另一个词');
      assert.ok(!part.task.includes(other), 'task 不含另一个词');
      assert.ok(!part.systemContext.includes('你是卧底'), 'systemContext 不含身份分配');
      assert.ok(!part.systemContext.includes('你是平民'), 'systemContext 不含身份分配');
    }
  }

  // 跑完一整局（最多 2 轮即可分出胜负）。
  let step = 0;
  for (let guard = 0; guard < 12; guard += 1) {
    await waitFor(() => {
      const state = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
      return state.finished || state.game.userTurn !== null;
    });
    const currentResp = await env.service.request({ op: 'get-match', matchId });
    assert.equal(currentResp.op, 'match');
    if (currentResp.op !== 'match' || currentResp.game !== 'undercover') break;
    const view = currentResp.view;

    if (view.status === 'finished') break;

    // 结束前视图裁剪断言：不能出现另一个词，不能有 reveal，不能暴露存活者身份。
    assert.equal(view.game.reveal, null, '未结束时 reveal 为 null');
    assert.ok(!JSON.stringify(view).includes(otherUserWord), '未结束时用户视图不含另一个词');
    for (const aliveId of view.game.alive)
      assert.equal(view.game.out[aliveId], undefined, '存活者不在 out 中');

    const turn = view.game.userTurn!;
    await env.service.request({ op: 'turn-shown', matchId, turnId: turn.id });
    if (turn.stage === 'vote' || turn.stage === 'revote') {
      const target = view.game.alive.find((id) => id !== view.userSeat) ?? null;
      await env.service.request({
        op: 'vote',
        matchId,
        target,
        clientActionId: `vote-step-${step++}-ok`,
      });
    } else {
      await env.service.request({
        op: 'submit-text',
        matchId,
        text: `第${step}句安全描述`,
        clientActionId: `text-step-${step++}-ok`,
      });
    }
  }

  // 验证终态公开双方的词和所有人的身份。
  const doneResp = await env.service.request({ op: 'get-match', matchId });
  assert.equal(doneResp.op, 'match');
  if (doneResp.op === 'match' && doneResp.game === 'undercover') {
    assert.equal(doneResp.view.status, 'finished');
    assert.ok(doneResp.view.game.reveal !== null);
    assert.ok(doneResp.view.game.reveal!.civilianWord.length >= 2);
    assert.ok(doneResp.view.game.reveal!.undercoverWord.length >= 2);
  }

  // 用不含另一个词的公开发言跑完一局，校验每一次角色调用的整份提示词都不含另一个词。
  const finalState = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
  assert.ok(env.calls.length >= 8);
  for (const call of env.calls) {
    const seat = finalState.seats.find((item) => item.name === call.character)!;
    const other = rules.otherWordOf(finalState.game, seat.id);
    assert.ok(
      !call.prompt.includes(other),
      `${call.character} 的 ${call.purpose} 提示词不含另一个词`,
    );
  }

  // 所有推给前端的未结束视图都不含另一个词。
  for (const emitted of env.views) {
    if (emitted.game.reveal === null) {
      assert.ok(!JSON.stringify(emitted).includes(otherUserWord), '推送中的未结束视图不含另一个词');
    }
  }
});

test('顺序发言后下一位看到上一位内容，轮到用户停止；投票在发言结束后并发上限 3', async (t) => {
  const voteGate: (() => void)[] = [];
  let speechOrder: string[] = [];
  let votingStarted = false;

  const env = await createFixture(
    t,
    async (call) => {
      if (call.purpose === 'describe') {
        // 确认前一位已经落库并出现在本次提示词中。
        for (const prev of speechOrder)
          assert.ok(call.prompt.includes(`${prev}的独家线索`), `应看到上一位 ${prev} 的描述`);
        speechOrder.push(call.character);
        return { text: `${call.character}的独家线索` };
      }
      if (call.purpose === 'statement') return { silent: true };
      votingStarted = true;
      await new Promise<void>((resolve) => {
        voteGate.push(resolve);
      });
      return { abstain: true };
    },
    { characterCount: 6, random: () => 0.1 },
  );

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
    games: 1,
    userName: '阿测',
  });
  assert.equal(created.op, 'match');
  if (created.op !== 'match' || created.game !== 'undercover') return;
  const matchId = created.view.id;

  // 等到描述阶段轮到用户，此时未进入投票。
  await waitFor(() => {
    const state = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return state.game.stage === 'describe' && state.game.userTurn !== null;
  });
  assert.equal(votingStarted, false, '描述阶段不会发起投票');
  speechOrder = [];

  await env.service.request({
    op: 'submit-text',
    matchId,
    text: '用户描述一下',
    clientActionId: 'user-desc-01',
  });

  // 等到发言阶段轮到用户，此时仍然未发起投票。
  await waitFor(() => {
    const state = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return state.game.stage === 'statement' && state.game.userTurn !== null;
  });
  assert.equal(votingStarted, false, '发言未结束前绝不发起投票');

  await env.service.request({
    op: 'submit-text',
    matchId,
    text: null,
    clientActionId: 'user-stmt-skip',
  });

  // 发言结束后 6 位角色并发投票，但同时在途最多 3 个。
  await waitFor(() => voteGate.length === 3);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(env.maxInFlight, 3, '投票并发上限为 3');
  assert.equal(voteGate.length, 3, '剩余 3 个在队列等待');

  // 放行全部投票
  while (voteGate.length > 0) voteGate.shift()!();
  await waitFor(() => voteGate.length === 3);
  while (voteGate.length > 0) voteGate.shift()!();

  await env.service.request({
    op: 'vote',
    matchId,
    target: null,
    clientActionId: 'user-vote-abstain',
  });
  await waitFor(() => {
    const state = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return state.game.round === 1;
  });
});

test('文字检查与重试：含自己词重试一次仍含记 null；投票理由含自己词/屏蔽词只丢理由保留票；无效目标重试后弃权', async (t) => {
  const attempts = new Map<string, number>();
  const env = await createFixture(t, (call) => {
    // 只统计第 1 轮的调用次数（第 2 轮开跑后的调用不混入第 1 轮统计）。
    const isRound1 = call.prompt.includes('第 1 轮。');
    if (isRound1) {
      const key = `${call.character}:${call.purpose}`;
      attempts.set(key, (attempts.get(key) ?? 0) + 1);
    }

    if (call.purpose === 'describe') {
      if (call.character === '小葵') return { text: `我的词就是${call.ownWord}` }; // 两次都含自己词 -> null
      if (call.character === '阿杰') return { text: '长'.repeat(45) }; // 超长截断不重试 -> 30 字
      if (call.character === '米拉') return { text: '你真是个傻逼' }; // 屏蔽词丢弃 -> null
      return { text: '普通描述' };
    }
    if (call.purpose === 'statement') {
      if (call.character === '小葵') {
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        throw err; // 超时直接回退 null 不重试
      }
      return { silent: true };
    }
    if (call.purpose === 'vote') {
      if (call.character === '小葵')
        return { vote: call.candidates[0], reason: `因为我的词是${call.ownWord}` }; // 丢理由保留票
      if (call.character === '阿杰') return { vote: call.candidates[0], reason: '他就是个智障' }; // 屏蔽词丢理由保留票
      if (call.character === '米拉') return { vote: '不存在的人', reason: '乱投' }; // 重试一次仍无效 -> 弃权
      return { abstain: true };
    }
    return { text: '补一句' };
  });

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4'],
    games: 1,
    userName: '阿测',
  });
  assert.equal(created.op, 'match');
  if (created.op !== 'match' || created.game !== 'undercover') return;
  const matchId = created.view.id;

  // 描述阶段用户提交
  await waitFor(
    () => (env.sync.getGameMatch(matchId)!.state as rules.MatchState).game.userTurn !== null,
  );
  await env.service.request({
    op: 'submit-text',
    matchId,
    text: '用户描述',
    clientActionId: 'u-d-1000',
  });

  // 发言阶段用户跳过
  await waitFor(() => {
    const s = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return s.game.stage === 'statement' && s.game.userTurn !== null;
  });
  await env.service.request({ op: 'submit-text', matchId, text: null, clientActionId: 'u-s-1000' });

  // 投票阶段用户弃权
  await waitFor(() => {
    const s = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return s.game.stage === 'vote' && s.game.userTurn !== null;
  });
  await env.service.request({ op: 'vote', matchId, target: null, clientActionId: 'u-v-1000' });

  // 等待开票落地
  await waitFor(() => {
    const s = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return s.finished || s.game.round === 1 || s.game.stage === 'tie';
  });

  const state = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
  const seatIdByName = (name: string) => state.seats.find((s) => s.name === name)!.id;

  assert.equal(attempts.get('小葵:describe'), 2, '含自己词重试一次');
  assert.equal(attempts.get('阿杰:describe'), 1, '超长截断不重试');
  assert.equal(attempts.get('米拉:describe'), 1, '屏蔽词直接丢弃不重试');
  assert.equal(attempts.get('小葵:statement'), 1, '超时不重试');
  assert.equal(attempts.get('米拉:vote'), 2, '无效投票目标重试一次');

  const descOf = (name: string) =>
    state.game.log.find(
      (e): e is Extract<rules.LogEntry, { kind: 'describe' | 'statement' | 'tie' }> =>
        e.kind === 'describe' && e.seat === seatIdByName(name),
    );
  assert.equal(descOf('小葵')?.text, null);
  assert.equal([...(descOf('阿杰')?.text ?? '')].length, 30);
  assert.equal(descOf('米拉')?.text, null);

  const voteOf = (name: string) =>
    state.game.log.find((e) => e.kind === 'vote' && e.seat === seatIdByName(name));
  const aoiVote = voteOf('小葵');
  assert.equal(aoiVote?.kind, 'vote');
  if (aoiVote?.kind === 'vote') {
    assert.ok(aoiVote.target !== null, '理由含自己词时票照常算');
    assert.equal(aoiVote.text, null, '含自己词的理由被丢掉');
  }
  const jayVote = voteOf('阿杰');
  if (jayVote?.kind === 'vote') {
    assert.ok(jayVote.target !== null, '理由含屏蔽词时票照常算');
    assert.equal(jayVote.text, null, '含屏蔽词的理由被丢掉');
  }
  const miraVote = voteOf('米拉');
  if (miraVote?.kind === 'vote') assert.equal(miraVote.target, null, '两次无效目标后记为弃权');
});

test('暂停中止调用、恢复后继续；崩溃 recover 标未知并按步骤落地不重发', async (t) => {
  let blockFirst = true;
  const aborted = { count: 0 };
  let calls = 0;

  const env = await createFixture(t, async (call) => {
    calls += 1;
    if (blockFirst) {
      await new Promise<void>((_, reject) => {
        call.signal.addEventListener('abort', () => {
          aborted.count += 1;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return { text: '恢复后正常描述' };
  });

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4'],
    games: 1,
    userName: '阿测',
  });
  assert.equal(created.op, 'match');
  if (created.op !== 'match' || created.game !== 'undercover') return;
  const matchId = created.view.id;

  // 若首位是用户，先提交让轮到第一个角色进入阻塞调用。
  if (created.view.game.userTurn) {
    await env.service.request({
      op: 'submit-text',
      matchId,
      text: '先说一句',
      clientActionId: 'u-first-1000',
    });
  }

  await waitFor(() => calls === 1);
  const firstChar = (env.sync.getGameMatch(matchId)!.state as rules.MatchState).game.queue[0]!;

  // 1) 正常暂停中止在途调用；恢复后重新调用该角色并成功落地。
  await env.service.request({ op: 'pause', matchId });
  await waitFor(() => aborted.count === 1);
  assert.equal(env.sync.getGameMatch(matchId)?.status, 'paused');

  blockFirst = false;
  await env.service.request({ op: 'resume', matchId });
  await waitFor(() => {
    const s = env.sync.getGameMatch(matchId)!.state as rules.MatchState;
    return s.game.log.some(
      (e) => e.kind === 'describe' && e.seat === firstChar && e.text === '恢复后正常描述',
    );
  });

  // 2) 模拟崩溃：先暂停再强行构造一条进行中的 speakerCalling 状态 + sent 调用记录，交给 recover。
  await env.service.request({ op: 'pause', matchId });
  const beforeCrash = env.sync.getGameMatch(matchId)!;
  const crashState = beforeCrash.state as rules.MatchState;
  // 找到当前活跃或进入下一位角色
  if (crashState.game.queue[0] === 'user') {
    await env.service.request({ op: 'resume', matchId });
    await env.service.request({
      op: 'submit-text',
      matchId,
      text: '推进到角色',
      clientActionId: 'u-push-2000',
    });
    await env.service.request({ op: 'pause', matchId });
  }

  // 直接通过重新创建的 service 执行 recover() 模拟重启。
  const rec = env.sync.getGameMatch(matchId)!;
  const s = rec.state as rules.MatchState;
  const pendingChar = s.game.queue[0]!;
  assert.notEqual(pendingChar, 'user');
  const marked = rules.markSpeakerCalling(s);
  env.sync.commitGameAction({
    matchId,
    expectedSequence: rec.sequence,
    seatId: pendingChar,
    actor: 'system',
    action: { op: 'simulate-inflight' },
    events: {},
    clientActionId: null,
    state: marked,
    status: 'active',
    now: 2_000_000,
  });
  env.sync.beginGameModelCall({
    callId: 'inflight-crash-call',
    matchId,
    round: marked.totalRounds,
    seatId: pendingChar,
    purpose: marked.game.stage,
    now: 2_000_000,
  });

  const callsBeforeRecover = calls;
  const { matchIds, unknownCalls } = env.sync.recoverGameMatches();
  assert.equal(unknownCalls, 1, '未结束的调用标为 unknown');
  assert.ok(matchIds.includes(matchId));
  // 关闭旧内存缓存再 recover，模拟全新进程启动。
  env.service.close();
  await env.service.recover(matchIds);

  const afterRecover = env.sync.getGameMatch(matchId)!;
  assert.equal(afterRecover.status, 'paused');
  const afterState = afterRecover.state as rules.MatchState;
  assert.notEqual(
    afterState.game.queue[0],
    pendingChar,
    '未知调用按步骤落地并推进，不留在原位重发',
  );
  const landed = afterState.game.log.findLast(
    (e) => e.kind === marked.game.stage && e.seat === pendingChar,
  );
  assert.equal(
    landed && (landed.kind === 'describe' || landed.kind === 'statement' || landed.kind === 'tie')
      ? landed.text
      : 'bad',
    null,
  );
  assert.equal(calls, callsBeforeRecover, '崩溃恢复不会重发模型调用');
});

test('主屏小组件汇总谁是卧底与你画我猜；看图检查按游戏区分', async (t) => {
  const env = await createFixture(t, () => ({ text: '纯文本回答' }));
  const drawGuess = createDrawGuessService({
    store: env.store,
    characters: env.characters,
    model: env.model,
    emit: () => undefined,
    now: env.now,
    random: () => 0.1,
  });
  const router = createGameRouter({
    store: env.store,
    characters: env.characters,
    model: env.model,
    games: { 'draw-guess': drawGuess, undercover: env.service },
  });

  try {
    // 默认模型不支持看图：你画我猜拒绝开局，谁是卧底正常开局。
    await assert.rejects(
      () =>
        router.request({
          op: 'game',
          game: 'draw-guess',
          input: {
            op: 'create-match',
            characterIds: ['c1'],
            drawsEach: 1,
            banter: 0,
            userName: '阿测',
          },
        }),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code: string }).code === 'game-model-no-vision',
    );

    // 给 c1 指定支持看图的模型，你画我猜开局并暂停。
    const dg = await router.request({
      op: 'game',
      game: 'draw-guess',
      input: {
        op: 'create-match',
        characterIds: ['c1'],
        drawsEach: 1,
        banter: 0,
        userName: '阿测',
        models: { c1: { profileId: 'p1', offeringId: 'vision' } },
      },
    });
    assert.equal(dg.op, 'match');
    if (dg.op !== 'match' || dg.game !== 'draw-guess') return;
    await router.request({
      op: 'game',
      game: 'draw-guess',
      input: { op: 'pause', matchId: dg.view.id },
    });

    // 推进时钟后开一局谁是卧底（用不能看图的模型）并暂停。
    env.advance(60);
    const uc = await router.request({
      op: 'game',
      game: 'undercover',
      input: {
        op: 'create-match',
        characterIds: ['c1', 'c2', 'c3'],
        games: 2,
        userName: '阿测',
        models: { c1: { profileId: 'p1', offeringId: 'blind' } },
      },
    });
    assert.equal(uc.op, 'match');
    if (uc.op !== 'match' || uc.game !== 'undercover') return;
    await router.request({
      op: 'game',
      game: 'undercover',
      input: { op: 'pause', matchId: uc.view.id },
    });

    const summary = await router.request({ op: 'home-summary' });
    assert.equal(summary.op, 'home-summary');
    if (summary.op !== 'home-summary') return;
    assert.equal(summary.resume?.game, 'undercover', '主屏继续游戏选中最近更新的谁是卧底对局');
    assert.equal(summary.resume?.id, uc.view.id);
    assert.equal(summary.resume?.roundCount, 2);
    assert.equal(summary.companionCount, 3, '一起玩过的角色数合并两款游戏去重');
    const c1 = summary.companions.find((item) => item.characterId === 'c1');
    assert.equal(c1?.matches, 2, '同时参加过两款游戏的角色累计 2 局');
  } finally {
    drawGuess.close();
  }
});

test('用户超时后提交：返回错误，但超时照常落地并立即调度下一位，不用等下一次 tick', async (t) => {
  const env = await createFixture(t, (call) =>
    call.purpose === 'describe'
      ? { text: `${call.character}说的特征` }
      : call.purpose === 'statement'
        ? { silent: true }
        : { abstain: true },
  );
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4'],
    games: 1,
  });
  if (created.op !== 'match' || created.game !== 'undercover') throw new Error('开局失败');
  const matchId = created.view.id;
  const state = () => env.sync.getGameMatch(matchId)!.state as rules.MatchState;

  await waitFor(() => state().game.stage === 'describe' && state().game.userTurn !== null);
  const turn = state().game.userTurn!;
  // 用户还没说完的角色排在后面时，超时后应当马上轮到下一位角色。
  const rest = state().game.queue.slice(1);
  await env.service.request({ op: 'turn-shown', matchId, turnId: turn.id });
  env.advance(rules.USER_TURN_LIMIT_SECONDS.describe + 1);
  const callsBefore = env.calls.length;

  await assert.rejects(
    env.service.request({
      op: 'submit-text',
      matchId,
      text: '太晚了才说',
      clientActionId: 'late-describe',
    }),
    (error: unknown) => (error as { code?: string }).code === 'game-rule',
  );

  const after = state();
  const entry = after.game.log.find((item) => item.kind === 'describe' && item.seat === 'user');
  assert.ok(entry && entry.kind === 'describe' && entry.text === null, '超时记为“没想好”');
  if (rest.length > 0) {
    // 不发任何 tick，下一位角色的调用也会被发起。
    await waitFor(() => env.calls.length > callsBefore);
  } else {
    assert.notEqual(after.game.stage, 'describe', '最后一位超时后直接进入下一阶段');
  }
});

test('朗读请求：只读进行中对局里有文字的角色台词，文本和角色都由后台取', async (t) => {
  const spoken: { characterId: string; text: string }[] = [];
  const env = await createFixture(
    t,
    (call) =>
      call.purpose === 'describe'
        ? { text: `${call.character}说的特征` }
        : call.purpose === 'statement'
          ? { silent: true }
          : { abstain: true },
    {
      speech: {
        speak: async (input) => {
          spoken.push(input);
          return '33333333-3333-4333-8333-333333333333';
        },
      },
    },
  );
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3', 'c4'],
    games: 1,
  });
  if (created.op !== 'match' || created.game !== 'undercover') throw new Error('开局失败');
  const matchId = created.view.id;
  const state = () => env.sync.getGameMatch(matchId)!.state as rules.MatchState;
  await waitFor(() => state().game.userTurn !== null);
  await env.service.request({
    op: 'submit-text',
    matchId,
    text: '用户自己的描述',
    clientActionId: 'user-describe-1',
  });
  await waitFor(() =>
    state().game.log.some((item) => item.kind === 'describe' && item.seat !== 'user'),
  );

  const log = state().game.log;
  const characterLine = log.find((item) => item.kind === 'describe' && item.seat !== 'user')!;
  const userLine = log.find((item) => item.kind === 'describe' && item.seat === 'user')!;
  const accepted = await env.service.request({ op: 'speak', matchId, entryId: characterLine.id });
  assert.deepEqual(accepted, {
    op: 'speech-accepted',
    requestId: '33333333-3333-4333-8333-333333333333',
  });
  if (characterLine.kind !== 'describe') throw new Error('应为描述');
  const seat = state().seats.find((item) => item.id === characterLine.seat)!;
  assert.deepEqual(spoken, [
    {
      characterId: seat.characterId,
      text: characterLine.kind === 'describe' ? characterLine.text : '',
    },
  ]);

  await assert.rejects(env.service.request({ op: 'speak', matchId, entryId: userLine.id }), {
    code: 'game-invalid-request',
  });
  await assert.rejects(env.service.request({ op: 'speak', matchId, entryId: 9999 }), {
    code: 'game-invalid-request',
  });
  await env.service.request({ op: 'pause', matchId });
  await assert.rejects(env.service.request({ op: 'speak', matchId, entryId: characterLine.id }), {
    code: 'game-not-active',
  });
  assert.equal(spoken.length, 1, '被拒绝的请求不会触发合成');
});

test('主题词对库生成、开局固化与删除后暂停恢复；有效词对不足拒绝落库', async (t) => {
  let insufficient = false;
  const generatedPairs = Array.from({ length: 10 }, (_, i) => ({
    first: `江湖甲${i + 1}`,
    second: `江湖乙${i + 1}`,
    category: '武侠',
    difficulty: ((i % 3) + 1) as 1 | 2 | 3,
  }));
  const env = await createFixture(t, (call) => {
    if (call.purpose === 'word-bank') {
      return {
        name: '武侠江湖',
        pairs: insufficient ? generatedPairs.slice(0, 3) : generatedPairs,
      };
    }
    return call.purpose === 'describe'
      ? { text: `${call.character}的描述` }
      : call.purpose === 'statement'
        ? { silent: true }
        : { abstain: true };
  });

  insufficient = true;
  await assert.rejects(
    env.service.request({ op: 'generate-word-bank', prompt: '武侠' }),
    /game-word-bank-insufficient/,
  );
  const emptyList = await env.service.request({ op: 'list-word-banks' });
  assert.equal(emptyList.op, 'word-banks');
  assert.equal(emptyList.banks.length, 0);

  insufficient = false;
  const createdBank = await env.service.request({ op: 'generate-word-bank', prompt: '武侠江湖' });
  assert.equal(createdBank.op, 'word-bank');
  assert.equal(createdBank.game, 'undercover');
  assert.equal(createdBank.bank.name, '武侠江湖');
  assert.equal(createdBank.bank.pairCount, 10);

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c1', 'c2', 'c3'],
    games: 2,
    wordBankId: createdBank.bank.bankId,
  });
  if (created.op !== 'match' || created.game !== 'undercover') throw new Error('开局失败');
  assert.ok(
    generatedPairs.some(
      (pair) =>
        pair.first === created.view.game.userWord || pair.second === created.view.game.userWord,
    ),
  );

  // 删除词对库后，进行中的对局暂停与恢复不受影响；新开局报 game-not-found。
  await env.service.request({ op: 'delete-word-bank', bankId: createdBank.bank.bankId });
  await env.service.request({ op: 'pause', matchId: created.view.id });
  const resumed = await env.service.request({ op: 'resume', matchId: created.view.id });
  assert.equal(resumed.op, 'match');

  await assert.rejects(
    env.service.request({
      op: 'create-match',
      characterIds: ['c1', 'c2', 'c3'],
      games: 1,
      wordBankId: createdBank.bank.bankId,
    }),
    /game-not-found/,
  );
});

test('关闭窗口（pauseAll）中止谁是卧底词对库生成，且并发生成返回忙错误', async (t) => {
  let aborted = false;
  const env = await createFixture(
    t,
    (call) =>
      new Promise((_, reject) => {
        call.signal.addEventListener('abort', () => {
          aborted = true;
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
  );
  const pending = env.service.request({ op: 'generate-word-bank', prompt: '魔法奇幻' });
  await assert.rejects(
    env.service.request({ op: 'generate-word-bank', prompt: '校园日常' }),
    /game-word-bank-busy/,
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  await env.service.pauseAll();
  await assert.rejects(pending, /game-word-bank-failed/);
  assert.equal(aborted, true);
});
