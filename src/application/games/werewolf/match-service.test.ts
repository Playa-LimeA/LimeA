import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { WerewolfView } from '../../../shared/games/werewolf/view.ts';
import { guests } from '../../../shared/games/werewolf/guests.ts';
import {
  gameCenterRequestSchema,
  type WerewolfRequest,
} from '../../../shared/contracts/game-center.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';
import { createWerewolfService } from './match-service.ts';

const characterIds = ['a', 'b', 'c', 'd', 'e'];
const start = {
  op: 'create-match',
  characterIds,
  models: { e: { profileId: 'custom', offeringId: 'special' } },
} as const;
async function fixture(
  t: TestContext,
  request: GameModelGateway['request'],
  library = characterIds,
) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-wolf-'));
  const database = await openDatabase({
    databasePath: join(dir, 'game.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const sync = database.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    Object.entries(sync)
      .filter(([k]) => k.includes('Game'))
      .map(([k, f]) => [
        k,
        async (...args: unknown[]) => (f as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as GameStore;
  const events: WerewolfView[] = [];
  const create = () =>
    createWerewolfService({
      store,
      emit: (v) => events.push(v),
      random: () => 0,
      model: { describe: async () => ({ label: 'Test', imageInput: false }), request },
      characters: {
        list: async () =>
          library.map((characterId) => ({
            characterId,
            name: characterId,
            revision: 3,
            description: '',
            avatar: null,
            portrait: null,
          })),
      },
    });
  let service = create();
  t.after(async () => {
    service.close();
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  async function send(input: WerewolfRequest) {
    const response = await service.request(input);
    if (response.op !== 'match' || response.game !== 'werewolf') throw new Error('expected match');
    return response.view;
  }
  async function waitFor(test: (view: WerewolfView) => boolean) {
    for (let i = 0; i < 400; i++) {
      const v = events.at(-1);
      if (v && test(v)) return v;
      await delay(10);
    }
    throw new Error('未到预期回合 ' + JSON.stringify(events.at(-1)));
  }
  const initial = await send(
    library.length
      ? start
      : {
          ...start,
          characterIds: guests.slice(0, 5).map((g) => g.characterId),
          models: { [guests[4].characterId]: { profileId: 'spoof', offeringId: 'spoof' } },
        },
  );
  const matchId = initial.id;
  const begin = {
    op: 'act',
    matchId,
    turnId: 1,
    decision: { kind: 'next' },
    clientActionId: 'start-game',
  } as const;
  return {
    initial,
    events,
    send,
    waitFor,
    begin,
    matchId,
    store,
    pauseAll: () => service.pauseAll(),
    restart: async () => {
      service.close();
      service = create();
      await service.recover();
    },
  };
}

test('空角色库可邀请镇民，恢复后仍用各自人设和默认模型，不接受伪造镇民', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(
    t,
    async (input) => {
      requests.push(input);
      return {
        value: input.prompt.includes('在 text 填')
          ? { text: '我先听听大家的判断。' }
          : {
              choice:
                input.prompt.includes('skip 表示不用药') || input.prompt.includes('秘密投票')
                  ? 'skip'
                  : '1',
            },
      };
    },
    [],
  );
  await assert.rejects(
    f.send({
      ...start,
      characterIds: f.initial.seats
        .slice(1)
        .map((s, i) => (i === 4 ? 'werewolf:fake' : s.characterId!)),
    }),
    /game-character-missing/,
  );
  await f.restart();
  await f.send({ op: 'resume', matchId: f.matchId });
  await f.send(f.begin);
  const view = await f.waitFor((v) => v.phase === 'dusk');
  assert.equal(view.fallbacks, 0);
  assert.ok(requests.every((r) => !r.character && !r.selection));
  for (const g of guests.slice(0, 5))
    assert.ok(requests.some((r) => r.prompt.split('\n')[0]!.includes(g.name)));
});

test('窗口不能附带底牌或自定行动者，拒绝重复入座、无效角色和跨游戏存档', async (t) => {
  const f = await fixture(t, async () => ({ value: {} }));
  for (const input of [
    { ...start, roles: ['wolf'] },
    { ...f.begin, seat: 2 },
    { ...start, characterIds: ['a'] },
  ]) {
    assert.equal(
      gameCenterRequestSchema.safeParse({ game: 'werewolf', op: 'game', input }).success,
      false,
    );
  }
  await assert.rejects(
    f.send({ ...start, characterIds: ['a', 'b', 'c', 'd', 'd'] }),
    /game-invalid-request/,
  );
  await assert.rejects(
    f.send({ ...start, characterIds: ['a', 'b', 'c', 'd', 'unknown'] }),
    /game-character-missing/,
  );
  await f.store.createGameMatch({
    matchId: 'other',
    game: 'undercover',
    ruleVersion: 1,
    options: {},
    state: {},
    now: 1,
    seats: [{ position: 0, seatId: 'user', kind: 'user', displayName: 'A' }],
  });
  await assert.rejects(f.send({ op: 'abandon', matchId: 'other' }), /game-not-found/);
  assert.equal((await f.store.getGameMatch('other'))?.status, 'active');
});

test('持久化人设、指定模型和发言，重启后恢复，暗票收齐再公布，出局后观战至结算', async (t) => {
  const prompts: string[] = [];
  const f = await fixture(t, async (input) => {
    prompts.push(input.prompt);
    assert.equal(input.character?.revision, 3);
    if (input.character?.characterId === 'e') assert.equal(input.selection?.offeringId, 'special');
    const value = input.prompt.includes('在 text 填')
      ? { text: '我想听一号的判断。' }
      : input.prompt.includes('是否用药')
        ? { choice: 'skip' }
        : input.prompt.includes('秘密投票')
          ? { choice: input.character?.characterId === 'd' ? 'skip' : '5' }
          : { choice: '1' };
    return { value };
  });
  const { matchId } = f;
  assert.equal(f.initial.role, 'villager');
  assert.equal(f.initial.modelCalls, null);
  assert.equal(prompts.length, 0);
  await f.send(f.begin);
  const dusk = await f.waitFor((v) => v.phase === 'dusk');
  assert.equal(dusk.seats[0]!.alive, false);
  assert.equal(dusk.fallbacks, 0);
  assert.ok(f.events.every((v) => v.modelCalls === null));
  assert.equal(dusk.log.filter((e) => e.kind === 'speech').length, 5);
  assert.equal(dusk.log.filter((e) => e.kind === 'vote').length, 1);
  assert.ok(prompts.some((p) => p.includes('我想听一号的判断。')));
  assert.ok(
    f.events.filter((v) => v.phase === 'vote').every((v) => !v.log.some((e) => e.kind === 'vote')),
  );
  assert.ok(
    f.events
      .filter((v) => v.phase === 'night')
      .every((v) => !v.speaker && !v.turn && !v.clues.length),
  );
  assert.equal((await f.send(f.begin)).sequence, dusk.sequence);
  await assert.rejects(f.send({ ...f.begin, clientActionId: 'stale-turn' }), /game-rule/);
  await f.restart();
  const paused = await f.send({ op: 'get-match', matchId });
  assert.equal(paused.status, 'paused');
  assert.deepEqual(paused.log, dusk.log);
  await f.send({ op: 'resume', matchId });
  let v = dusk;
  while (v.phase === 'dusk') {
    const day = v.day;
    await f.send({ ...f.begin, turnId: v.turn!.id, clientActionId: 'next-day-' + day });
    v = await f.waitFor((e) => e.day > day && (e.phase === 'dusk' || e.phase === 'over'));
  }
  assert.equal(v.status, 'finished');
  assert.equal(v.modelCalls, prompts.length);
  assert.ok(v.seats.every((s) => s.role));
  assert.equal((await f.store.getGameMatch(matchId))?.status, 'finished');
});

test('冷读档期间关闭游戏中心，迟到的恢复请求不能重启角色调用', async (t) => {
  let calls = 0;
  const entered = Promise.withResolvers<void>();
  const f = await fixture(t, async ({ signal }) => {
    calls++;
    entered.resolve();
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    throw new Error('cancelled');
  });
  await f.send(f.begin);
  await entered.promise;
  await f.pauseAll();
  await f.restart();
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const load = f.store.getGameMatch;
  f.store.getGameMatch = async (id) => {
    reading.resolve();
    await release.promise;
    return load(id);
  };
  const resuming = f.send({ op: 'resume', matchId: f.matchId });
  await reading.promise;
  await f.pauseAll();
  release.resolve();
  await assert.rejects(resuming, /game-not-active/);
  assert.equal((await load(f.matchId))?.status, 'paused');
  assert.equal(calls, 1);
});

test('暂停再恢复时丢弃取消前的迟到结果，模型故障仍可推进', async (t) => {
  let calls = 0;
  const first = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const f = await fixture(t, async (input) => {
    calls++;
    if (calls === 1) {
      first.resolve();
      await pending.promise;
      assert.ok(input.signal.aborted);
      return { value: { choice: '3' } };
    }
    if (calls === 2) await resumed.promise;
    throw new Error('offline');
  });
  const { matchId } = f;
  await f.send(f.begin);
  await first.promise;
  await f.send({ op: 'pause', matchId });
  const active = await f.send({ op: 'resume', matchId });
  pending.resolve();
  await delay(30);
  assert.equal((await f.send({ op: 'get-match', matchId })).sequence, active.sequence);
  resumed.resolve();
  const v = await f.waitFor((e) => e.phase === 'dusk');
  assert.ok(v.fallbacks > 0);
  assert.equal(v.seats[0]!.alive, false);
  assert.equal((await f.send({ op: 'abandon', matchId })).status, 'abandoned');
});
