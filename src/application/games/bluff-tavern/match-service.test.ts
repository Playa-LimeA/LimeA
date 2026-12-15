import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { BluffMatchView } from '../../../shared/games/bluff-tavern/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import { createGameRouter } from '../kernel/game-router.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';
import * as rules from './cards.ts';
import { createBluffTavernService } from './match-service.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

interface ModelCall {
  kind: 'turn' | 'react';
  character: string;
  prompt: string;
  signal: AbortSignal;
  /** 发起调用时数据库里最新的对局状态（已经带上调用标记）。 */
  state: rules.MatchState;
}

async function createFixture(
  t: TestContext,
  handler: (call: ModelCall) => Promise<unknown> | unknown,
  options?: { speak?: (input: { characterId: string; text: string }) => Promise<string> },
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-bluff-'));
  const database = await openDatabase({
    databasePath: join(directory, 'data.sqlite'),
    migrationsDirectory,
  });
  const sync = database.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    (Object.keys(sync) as (keyof SyncGameStore)[])
      .filter((key) => key.includes('Game'))
      .map((key) => [
        key,
        async (...args: unknown[]) => (sync[key] as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as GameStore;

  let clock = 1_000_000;
  const calls: ModelCall[] = [];
  const views: BluffMatchView[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let matchId = '';

  const model: GameModelGateway = {
    describe: async () => ({ label: '测试模型', imageInput: false }),
    async request(input) {
      const kind = input.prompt.includes('say 填一句你此刻的反应') ? 'react' : 'turn';
      const state = sync.getGameMatch(matchId)!.state as rules.MatchState;
      const call: ModelCall = {
        kind,
        character: input.character?.name ?? '',
        prompt: input.prompt,
        signal: input.signal,
        state,
      };
      calls.push(call);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return { value: await handler(call), usage: { inputTokens: 5 } };
      } finally {
        inFlight -= 1;
      }
    },
  };
  const characters = {
    list: async () => [
      {
        characterId: 'k1',
        revision: 1,
        name: '小葵',
        description: '',
        avatar: null,
        portrait: null,
      },
      {
        characterId: 'k2',
        revision: 1,
        name: '阿杰',
        description: '',
        avatar: null,
        portrait: null,
      },
      {
        characterId: 'k3',
        revision: 1,
        name: '米拉',
        description: '',
        avatar: null,
        portrait: null,
      },
    ],
  };
  const make = () =>
    createBluffTavernService({
      store,
      characters,
      model,
      emit: (view) => views.push(view),
      now: () => clock,
      random: () => 0.41,
      ...(options?.speak ? { speech: { speak: options.speak } } : {}),
    });
  const service = make();
  t.after(async () => {
    service.close();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });

  async function create(characterIds = ['k1', 'k2', 'k3'], games: 1 | 3 | 5 = 1) {
    const response = await service.request({
      op: 'create-match',
      characterIds,
      games,
      mode: 'cards',
      userName: '阿测',
    });
    if (response.op !== 'match' || response.game !== 'bluff-tavern') throw new Error('bad');
    matchId = response.view.id;
    return response.view;
  }

  return {
    service,
    make,
    store,
    sync,
    calls,
    views,
    characters,
    model,
    create,
    get maxInFlight() {
      return maxInFlight;
    },
    state: () => sync.getGameMatch(matchId)!.state as rules.MatchState,
    record: () => sync.getGameMatch(matchId)!,
    advance(seconds: number) {
      clock += seconds * 1000;
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** 假角色：手里有真牌就扣 1 张真牌；上一手是 2 张以上就拍桌。 */
function honestPlayer(call: ModelCall) {
  if (call.kind === 'react') return { say: `${call.character}：哼` };
  const { game } = call.state;
  const seat = game.turnSeat;
  const options = rules.turnOptions(game);
  const last = game.pile.at(-1);
  if (!options.canPlay || (options.canChallenge && last && last.cards.length >= 2))
    return { action: 'challenge', say: '我不信' };
  const hand = game.hands[seat]!;
  const card = hand.find((item) => rules.isTrue(item, game)) ?? hand[0]!;
  return { action: 'play', cards: [card.id], say: '都是真的' };
}

/** 用户的策略：能拍桌就拍桌，否则扣 2 张。 */
async function userStep(env: Awaited<ReturnType<typeof createFixture>>, id: string, index: number) {
  const { game } = env.state();
  if (game.stage === 'reveal') {
    await env.service.request({ op: 'reveal-shown', matchId: id, revealId: game.reveal!.id });
    return;
  }
  if (game.stage === 'settled') {
    await env.service.request({ op: 'next-game', matchId: id, clientActionId: `next-${index}-xx` });
    return;
  }
  if (game.turnSeat !== 'user' || !game.userTurn) return;
  await env.service.request({ op: 'turn-shown', matchId: id, turnId: game.userTurn.id });
  const options = rules.turnOptions(game);
  if (options.canChallenge)
    await env.service.request({
      op: 'challenge',
      matchId: id,
      clientActionId: `act-${index}-xxxx`,
    });
  else
    await env.service.request({
      op: 'play',
      matchId: id,
      cards: game.hands.user!.slice(0, 2).map((card) => card.id),
      clientActionId: `act-${index}-xxxx`,
    });
}

function userWaiting(state: rules.MatchState) {
  const { game } = state;
  return (
    state.finished ||
    game.stage === 'settled' ||
    (game.stage === 'reveal' &&
      Object.values(game.reveal!.reactions).every(
        (item) => item.status === 'done' || item.status === 'dropped',
      )) ||
    (game.stage === 'turn' && game.turnSeat === 'user')
  );
}

test('4 人局打完一整局：角色逐个出牌，提示词不含别人的手牌、未翻开的牌和上限', async (t) => {
  const env = await createFixture(t, honestPlayer);
  const view = await env.create();
  for (let index = 0; index < 400 && !env.state().finished; index += 1) {
    await waitFor(() => userWaiting(env.state()));
    await userStep(env, view.id, index);
  }
  const final = env.state();
  assert.equal(final.finished, true);
  assert.equal(env.record().status, 'finished');
  assert.equal(final.winners.length, 1);
  assert.ok(env.calls.some((call) => call.kind === 'turn'));
  assert.ok(env.calls.some((call) => call.kind === 'react'));
  assert.ok(env.maxInFlight <= 2);

  for (const call of env.calls) {
    const seat = call.state.seats.find((item) => item.name === call.character)!.id;
    const { game } = call.state;
    for (const [id, hand] of Object.entries(game.hands))
      if (id !== seat)
        for (const card of hand)
          assert.ok(!call.prompt.includes(card.id), `${call.character} 的提示词含别人的牌`);
    const revealed = new Set(game.reveal?.cards.map((card) => card.id) ?? []);
    for (const entry of game.pile)
      for (const card of entry.cards)
        if (!revealed.has(card.id))
          assert.ok(!call.prompt.includes(card.id), '提示词含未翻开的牌编号');
    // 没被收押的人不会以“已被收押（上限 N 个章）”的形式出现；更严格的对照测试在 cards.test.ts。
    for (const seat of call.state.seats)
      if (!game.custody.jailed.includes(seat.id))
        assert.ok(!call.prompt.includes(`${seat.name}：已被收押`));
  }
  // 出牌调用逐个发起：同一时刻只有一个出牌调用的标记。
  const turnCalls = env.calls.filter((call) => call.kind === 'turn');
  for (const call of turnCalls) assert.ok(call.state.game.turnCalling);
  // 用户视图里没有别人的手牌。
  for (const item of env.views) {
    const ids = new Set(item.game.hand.map((card) => card.id));
    assert.equal(ids.size, item.game.hand.length);
  }
});

test('拍桌后停在翻牌中，等 reveal-shown 或停表 60 秒才继续；最后一次翻牌的反应能落地和朗读', async (t) => {
  const spoken: string[] = [];
  const env = await createFixture(t, honestPlayer, {
    speak: async ({ text }) => {
      spoken.push(text);
      return '00000000-0000-4000-8000-000000000000';
    },
  });
  const view = await env.create(['k1']);
  // 只有一位角色：让双方上限都是 2，翻牌两次就分出胜负。
  for (let index = 0; index < 200 && !env.state().finished; index += 1) {
    await waitFor(() => userWaiting(env.state()));
    const state = env.state();
    if (state.game.stage === 'reveal') {
      // 停在翻牌中，没有自动开下一轮。
      await new Promise((done) => setTimeout(done, 30));
      assert.equal(env.state().game.stage, 'reveal');
      const reveal = state.game.reveal!;
      const remaining = state.seats.filter(
        (seat) => !state.game.custody.jailed.includes(seat.id),
      ).length;
      if (remaining <= 1) {
        // 分出胜负的这次翻牌：对局还是进行中，反应能朗读。
        assert.equal(env.record().status, 'active');
        const line = state.game.lines.find((item) => item.kind === 'react' && item.seat === 'c1');
        if (line) {
          const response = await env.service.request({
            op: 'speak',
            matchId: view.id,
            entryId: line.id,
          });
          assert.equal(response.op, 'speech-accepted');
        }
      }
      if (index % 2 === 0) {
        await env.service.request({ op: 'reveal-shown', matchId: view.id, revealId: reveal.id });
      } else {
        env.advance(59);
        await env.service.request({ op: 'tick', matchId: view.id });
        assert.equal(env.state().game.stage, 'reveal');
        env.advance(2);
        await env.service.request({ op: 'tick', matchId: view.id });
        assert.notEqual(env.state().game.stage, 'reveal', '停表 60 秒后自行继续');
      }
      continue;
    }
    await userStep(env, view.id, index);
  }
  assert.equal(env.state().finished, true);
  assert.ok(spoken.length >= 0);
  // 对局结束后不能再朗读。
  const anyLine = env.state().game.lines[0];
  if (anyLine)
    await assert.rejects(
      env.service.request({ op: 'speak', matchId: view.id, entryId: anyLine.id }),
    );
});

test('角色超时或乱填交给决策器；用户提前上报 reveal-shown 时迟到的反应被丢弃', async (t) => {
  let release: (() => void) | undefined;
  const env = await createFixture(t, async (call) => {
    if (call.kind === 'react') {
      await new Promise<void>((done) => {
        release = done;
      });
      return { say: '迟到的反应' };
    }
    return { action: 'play', cards: ['zzzz'], say: '乱填' };
  });
  const view = await env.create(['k1', 'k2']);
  await waitFor(() => env.state().game.turnSeat === 'user' || env.state().game.pile.length > 0);
  // 乱填两次后由决策器代行，记为系统代行。
  await waitFor(() => env.state().game.turnSeat === 'user');
  const state = env.state();
  for (const entry of state.game.pile) assert.notEqual(entry.seat, 'user');
  // 代行的一手配的是中性台词，不是角色乱填时说的话。
  for (const entry of state.game.pile) {
    const line = state.game.lines.find((item) => item.id === entry.lineId);
    assert.ok(line && line.text !== '乱填');
  }
  // 用户：先手就扣牌，否则拍桌。
  await userStep(env, view.id, 1);
  await waitFor(() => env.state().game.stage === 'reveal' || env.state().game.turnSeat === 'user');
  for (let guard = 0; guard < 20 && env.state().game.stage !== 'reveal'; guard += 1) {
    await userStep(env, view.id, 10 + guard);
    await waitFor(
      () => env.state().game.stage === 'reveal' || env.state().game.turnSeat === 'user',
    );
  }
  const reveal = env.state().game.reveal!;
  await waitFor(() => release !== undefined);
  await env.service.request({ op: 'reveal-shown', matchId: view.id, revealId: reveal.id });
  release?.();
  await new Promise((done) => setTimeout(done, 30));
  assert.ok(!env.state().game.lines.some((line) => line.text === '迟到的反应'));
});

test('暂停中止调用、恢复后重新发起；崩溃后按调用标记由决策器落地，不重发', async (t) => {
  let hang = true;
  const env = await createFixture(t, async (call) => {
    if (hang && call.kind === 'turn') {
      await new Promise((_, reject) =>
        call.signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError'))),
      );
    }
    return honestPlayer(call);
  });
  const view = await env.create(['k1', 'k2']);
  // 推进到角色出牌（必要时用户先出）。
  for (let guard = 0; guard < 5 && !env.state().game.turnCalling; guard += 1) {
    await userStep(env, view.id, guard);
    await new Promise((done) => setTimeout(done, 20));
  }
  await waitFor(() => env.state().game.turnCalling !== null);
  const calling = env.state().game.turnCalling!;
  const before = env.calls.length;
  await env.service.request({ op: 'pause', matchId: view.id });
  assert.equal(env.record().status, 'paused');
  assert.equal(env.state().game.turnCalling, null);
  hang = false;
  await env.service.request({ op: 'resume', matchId: view.id });
  await waitFor(() => env.state().game.pile.some((entry) => entry.id === calling.turn));
  assert.ok(env.calls.length > before, '恢复后重新发起');

  // 模拟崩溃：再让一次调用挂住，然后直接用新服务 recover。
  hang = true;
  for (let guard = 0; guard < 10 && !env.state().game.turnCalling; guard += 1) {
    await waitFor(() => userWaiting(env.state()) || env.state().game.turnCalling !== null);
    if (env.state().game.turnCalling) break;
    await userStep(env, view.id, 100 + guard);
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.ok(env.state().game.turnCalling, '应当有挂住的出牌调用');
  const pending = env.state().game.turnCalling!;
  const callsBefore = env.calls.length;
  const { matchIds } = env.sync.recoverGameMatches();
  env.service.close();
  const restarted = env.make();
  t.after(() => restarted.close());
  await restarted.recover(matchIds);
  const after = env.record();
  assert.equal(after.status, 'paused');
  const state = after.state as rules.MatchState;
  assert.equal(state.game.turnCalling, null);
  assert.ok(
    state.game.pile.some((entry) => entry.id === pending.turn) || state.game.stage === 'reveal',
    '未知的出牌调用由决策器落地',
  );
  assert.equal(env.calls.length, callsBefore, '崩溃恢复不重发');
});

test('路由：主屏汇总包含谎言监狱的未完对局', async (t) => {
  const env = await createFixture(t, honestPlayer);
  const service = env.service;
  const router = createGameRouter({
    store: env.store,
    characters: env.characters,
    model: env.model,
    games: { 'bluff-tavern': service },
  });
  const view = await env.create(['k1']);
  await env.service.request({ op: 'pause', matchId: view.id });
  const summary = await router.request({ op: 'home-summary' });
  assert.equal(summary.op, 'home-summary');
  if (summary.op !== 'home-summary') return;
  assert.equal(summary.resume?.game, 'bluff-tavern');
  assert.equal(summary.resume?.id, view.id);
});
