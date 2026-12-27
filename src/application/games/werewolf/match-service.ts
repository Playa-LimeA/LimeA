import { randomUUID } from 'node:crypto';
import type { GameMatchRecord, GameSeatRecord, GameStore } from '../../ports/game-store.ts';
import type {
  GameCenterResponse,
  WerewolfDecision,
  WerewolfRequest,
} from '../../../shared/contracts/game-center.ts';
import type { WerewolfSummary, WerewolfView } from '../../../shared/games/werewolf/view.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import {
  callCharacterModel,
  formatModelErrorCode,
  GameCenterError,
  type GameCharacterSource,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import { actors, deal, play, type State } from './rules.ts';
import { parseReply, perspective, plan } from './perspective.ts';
import { guestFor } from '../../../shared/games/werewolf/guests.ts';

const personalities = {
  book: '你是图书管理员薇拉，冷静缜密，说话简练，喜欢对照前后发言找矛盾。',
  feather: '你是小报记者芦苇，活泼好奇，擅长追问细节，敢于提出新猜想。',
  hammer: '你是铁匠弗林，说话直爽，先说结论再给理由，认错也痛快。',
  scope: '你是观星人星野，语气沉静，善于推演两种可能，留意谁在带节奏。',
  coffee: '你是咖啡店主摩卡，说话温和，先接住别人的话再指出疑点。',
  anchor: '你是渡船人阿渡，老练幽默，特别关注投票流向和谁在跟风。',
  music: '你是乐手里拉，话少敏锐，善于捕捉犹豫和用词变化，偶尔打趣。',
};

const game = 'werewolf';
const ruleVersion = 1;
type Runtime = MatchRuntime<State, Set<number>>;

export function createWerewolfService(options: {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  emit: (view: WerewolfView) => void;
  log?: (message: string) => void;
  random?: () => number;
}) {
  const { store, model } = options;
  const players: GameModelGateway = {
    describe: (...args) => model.describe(...args),
    request(input) {
      const guest = guestFor(input.character?.characterId);
      if (!guest) return model.request(input);
      const { character: _character, ...request } = input;
      return model.request({
        ...request,
        prompt: personalities[guest.icon] + '\n' + request.prompt,
      });
    },
  };
  const random = options.random ?? Math.random;
  const now = Date.now;
  // 关闭窗口时，尚未读完的存档还不在运行时列表中，必须让旧窗口的请求失效。
  let windowEpoch = 0;
  const supportsMatch = (record: GameMatchRecord) =>
    record.game === game && record.ruleVersion === ruleVersion;

  function summary(record: GameMatchRecord): WerewolfSummary {
    const state = record.state as State;
    return {
      id: record.matchId,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seatNames: record.seats.map((s) => s.displayName),
      roundIndex: state.day - 1,
      roundCount: state.roles.length,
    };
  }

  function view(runtime: Runtime): WerewolfView {
    return {
      id: runtime.id,
      sequence: runtime.record.sequence,
      status: runtime.status,
      // 逐次显示夜间用量，会让玩家从调用数推断存活的狼和神职。
      modelCalls: runtime.state.winner ? runtime.modelCalls : null,
      fallbacks: runtime.state.fallbacks,
      ...perspective(runtime.state, runtime.record.seats, 1),
    };
  }

  const rt = createMatchRuntime<State, WerewolfView, Set<number>>({
    game,
    ruleVersion,
    store,
    now,
    emit: options.emit,
    callConcurrency: 3,
    loadExtra: (record) => {
      if (!supportsMatch(record)) throw new GameCenterError('game-not-found');
      return new Set();
    },
    isFinished: (state) => Boolean(state.winner),
    resultOf: (state) => ({ winner: state.winner, day: state.day }),
    onPause: (runtime) => {
      runtime.extra.clear();
      return runtime.state;
    },
    view,
    schedule,
  });

  async function decide(runtime: Runtime, seat: number, signal: AbortSignal) {
    const self = perspective(runtime.state, runtime.record.seats, seat);
    const turn = self.turn!;
    const { prompt, schema } = plan(self, seat);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await callCharacterModel({ store, model: players, now }, runtime, {
          seat: String(seat),
          purpose: turn.kind,
          round: self.day,
          prompt: attempt ? prompt + '\n上次提交无效，请只按本轮允许的选项重新作答。' : prompt,
          schema,
          signal,
          timeoutMs: 25_000,
        });
        const choice = parseReply(turn, raw);
        if (choice) return { choice, fallback: false };
      } catch (error) {
        if (!signal.aborted) options.log?.('[werewolf] ' + formatModelErrorCode(error));
        break;
      }
    }
    // 进攻、查验不能空过。兜底只在本席的合法候选中抽取。
    const choice: WerewolfDecision = ['propose', 'hunt', 'inspect'].includes(turn.kind)
      ? { kind: 'select', target: turn.targets[Math.floor(random() * turn.targets.length)]! }
      : { kind: 'skip' };
    return { choice, fallback: true };
  }

  async function schedule(runtime: Runtime) {
    if (runtime.status !== 'active') return;
    const { turnId } = runtime.state;
    for (const seat of actors(runtime.state)) {
      if (seat === 1 || runtime.extra.has(seat)) continue;
      runtime.extra.add(seat);
      runtime.queue.enqueue({
        priority: 0,
        run: async (signal) => {
          const { choice, fallback } = await decide(runtime, seat, signal);
          await rt.serial(runtime, async () => {
            // 暂停后可能已经恢复到同一回合，必须同时检查旧请求的取消信号。
            if (signal.aborted || runtime.status !== 'active') return;
            runtime.extra.delete(seat);
            const next = play(runtime.state, seat, turnId, choice);
            if (!next) return;
            if (fallback) next.fallbacks++;
            try {
              await rt.commit(runtime, next, {
                seat: String(seat),
                actor: 'character',
                action: { turnId, choice, fallback },
              });
              await schedule(runtime);
            } catch (error) {
              options.log?.('[werewolf] commit ' + formatModelErrorCode(error));
              await rt.pauseOne(runtime);
            }
            rt.publish(runtime);
          });
        },
      });
    }
  }

  async function create(input: Extract<WerewolfRequest, { op: 'create-match' }>) {
    const epoch = windowEpoch;
    const ids = input.characterIds;
    if (new Set(ids).size !== ids.length || ids.length < 5 || ids.length > 7)
      throw new GameCenterError('game-invalid-request');
    const library = await options.characters.list();
    const fallback = await model.describe();
    const seatModels: Record<string, SeatModelAssignment> = {};
    const seats: GameSeatRecord[] = [
      { seatId: '1', position: 0, kind: 'user', displayName: input.userName?.trim() || '玩家' },
    ];
    for (const characterId of ids) {
      const guest = guestFor(characterId);
      const item = guest
        ? { ...guest, revision: 1 }
        : library.find((c) => c.characterId === characterId);
      if (!item) throw new GameCenterError('game-character-missing');
      const selection = guest ? undefined : input.models?.[characterId];
      const info = selection ? await model.describe(selection) : fallback;
      if (!info) throw new GameCenterError('game-model-unavailable');
      const seatId = String(seats.length + 1);
      seatModels[seatId] = { label: info.label, ...(selection ? { selection } : {}) };
      seats.push({
        seatId,
        position: seats.length,
        kind: 'character',
        characterId,
        characterRevision: item.revision,
        displayName: item.name.trim().slice(0, 64) || seatId,
      });
    }
    if (epoch !== windowEpoch) throw new GameCenterError('game-not-active');
    const matchId = randomUUID();
    await store.createGameMatch({
      game,
      matchId,
      ruleVersion,
      seats,
      options: { seatModels },
      state: deal(seats.length, Math.floor(random() * 2 ** 32)),
      now: now(),
    });
    const runtime = await rt.load(matchId);
    if (epoch !== windowEpoch) {
      await rt.serial(runtime, async () => {
        if (runtime.status === 'active') await rt.pauseOne(runtime);
      });
    }
    return view(runtime);
  }

  async function request(input: WerewolfRequest): Promise<GameCenterResponse> {
    if (input.op === 'list-matches') {
      const records = await store.listGameMatches({ game, limit: 100 });
      return { op: 'list-matches', game, matches: records.filter(supportsMatch).map(summary) };
    }
    if (input.op === 'create-match') return { op: 'match', game, view: await create(input) };
    if (input.op === 'get-match')
      return { op: 'match', game, view: view(await rt.load(input.matchId)) };
    const epoch = windowEpoch;
    const result = await rt.act(
      input.matchId,
      async (runtime) => {
        if (epoch !== windowEpoch) throw new GameCenterError('game-not-active');
        switch (input.op) {
          case 'pause':
            if (runtime.status === 'active') await rt.pauseOne(runtime);
            return;
          case 'resume':
          case 'abandon': {
            if (
              runtime.status !== 'paused' &&
              !(input.op === 'abandon' && runtime.status === 'active')
            )
              return;
            await rt.commit(
              runtime,
              runtime.state,
              { seat: '1', actor: 'user', action: { op: input.op } },
              null,
              input.op === 'resume' ? 'active' : 'abandoned',
            );
            return;
          }
          case 'act': {
            if (runtime.status !== 'active') throw new GameCenterError('game-not-active');
            const next = play(runtime.state, 1, input.turnId, input.decision);
            if (!next) throw new GameCenterError('game-rule');
            await rt.commit(
              runtime,
              next,
              {
                seat: '1',
                actor: 'user',
                action: { turnId: input.turnId, choice: input.decision },
              },
              input.clientActionId,
            );
          }
        }
      },
      input.op === 'act' ? input.clientActionId : undefined,
    );
    return { op: 'match', game, view: result };
  }

  return {
    request,
    summary,
    supportsMatch,
    pauseAll() {
      windowEpoch++;
      return rt.pauseAll();
    },
    recover: rt.recover,
    close() {
      windowEpoch++;
      rt.close();
    },
  };
}
