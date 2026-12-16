import { randomUUID } from 'node:crypto';
import type { GameMatchRecord, GameStore } from '../../ports/game-store.ts';
import type {
  BluffTavernRequest,
  GameCenterResponse,
} from '../../../shared/contracts/game-center.ts';
import { MAX_CHARACTERS, MIN_CHARACTERS } from '../../../shared/games/bluff-tavern/scoring.ts';
import type { BluffMatchSummary, BluffMatchView } from '../../../shared/games/bluff-tavern/view.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import {
  callCharacterModel,
  formatModelErrorCode,
  GameCenterError,
  type GameCharacterSource,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import {
  jsonSchemaOf,
  reactionOutputSchema,
  reactionPrompt,
  turnOutputSchema,
  turnPrompt,
  type PromptMeta,
} from './ai-prompts.ts';
import * as rules from './cards.ts';
import { knowledgeOf, userGameView } from './knowledge.ts';

/**
 * 谎言监狱对局服务：调度角色出牌与翻牌反应、等界面播完翻牌、朗读请求。
 * 游戏 ID 沿用立项名 bluff-tavern（吹牛酒馆），对外名称是谎言监狱。
 */

export const GAME_ID = 'bluff-tavern' as const;
const RULE_VERSION = 1;
/** 出牌调用每次只有 1 个，只有翻牌后的反应会并发 2 个。 */
const CALL_CONCURRENCY = 2;
const TIMEOUT = { turn: 25_000, react: 12_000 } as const;

const USER_COLOR = '#e2b04a';
const SEAT_COLORS = ['#f08a6c', '#6cc3a0', '#a98cf0'];

export interface BluffTavernServiceOptions {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  emit: (view: BluffMatchView) => void;
  now?: () => number;
  random?: () => number;
  /** 诊断日志；不含用户内容。 */
  log?: (message: string) => void;
  /** 只用角色绑定音色的朗读入口。 */
  speech?: { speak(input: { characterId: string; text: string }): Promise<string> };
}

type Runtime = MatchRuntime<rules.MatchState, undefined>;

function uniqueSeatNames(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return names.map((raw) => {
    const base = raw.slice(0, 36) || '玩家';
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return next === 1 ? base : `${base}${next}`;
  });
}

function metaOf(state: rules.MatchState): PromptMeta {
  return {
    seats: state.seats.map((seat) => ({ id: seat.id, name: seat.name })),
    gameIndex: state.game.index,
    gameCount: state.gameCount,
  };
}

export function createBluffTavernService(options: BluffTavernServiceOptions) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const log = options.log ?? (() => undefined);

  // ---------- 视图 ----------

  function view(runtime: Runtime): BluffMatchView {
    const { state } = runtime;
    const { game } = state;
    const thinkingSeat =
      runtime.status === 'active' &&
      game.stage === 'turn' &&
      game.turnCalling &&
      game.turnCalling.seat === game.turnSeat
        ? game.turnSeat
        : undefined;
    return {
      id: runtime.id,
      sequence: runtime.record.sequence,
      status: runtime.status,
      gameCount: state.gameCount,
      modelLabel: runtime.modelLabel,
      seats: state.seats.map((seat) => ({
        id: seat.id,
        kind: seat.kind,
        ...(seat.characterId ? { characterId: seat.characterId } : {}),
        name: seat.name,
        color: seat.color,
        ...(runtime.seatModels[seat.id]
          ? { modelLabel: runtime.seatModels[seat.id]!.label }
          : seat.kind === 'character' && runtime.modelLabel
            ? { modelLabel: runtime.modelLabel }
            : {}),
      })),
      userSeat: state.userSeat,
      game: userGameView(state, now(), thinkingSeat),
      totals: state.totals,
      winners: state.winners,
      modelCalls: runtime.modelCalls,
    };
  }

  function summary(record: GameMatchRecord): BluffMatchSummary {
    const state = record.state as rules.MatchState;
    return {
      id: record.matchId,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seatNames: record.seats.map((seat) => seat.displayName),
      roundIndex: state.finished ? state.gameCount : state.game.index,
      roundCount: state.gameCount,
    };
  }

  // ---------- 调度 ----------

  async function schedule(runtime: Runtime): Promise<void> {
    if (runtime.status !== 'active' || runtime.state.finished) return;
    const work = rules.dueWork(runtime.state);
    if (!work) return;
    if (work.kind === 'turn') {
      const next = rules.markTurnCalling(runtime.state, work.seat, work.turn);
      await rt.commit(runtime, next, {
        seat: work.seat,
        actor: 'system',
        action: { op: 'schedule-turn', turn: work.turn },
      });
      enqueueTurn(runtime, work.seat, work.turn);
      return;
    }
    const next = rules.markReactionsCalling(runtime.state, work.seats);
    await rt.commit(runtime, next, {
      seat: null,
      actor: 'system',
      action: { op: 'schedule-react', reveal: work.reveal, seats: work.seats },
    });
    for (const seat of work.seats) enqueueReaction(runtime, seat, work.reveal);
  }

  const rt = createMatchRuntime<rules.MatchState, BluffMatchView, undefined>({
    game: GAME_ID,
    ruleVersion: RULE_VERSION,
    callConcurrency: CALL_CONCURRENCY,
    store: options.store,
    now,
    emit: options.emit,
    loadExtra: () => undefined,
    isFinished: (state) => state.finished,
    eventsOf: (state) => ({ stage: state.game.stage, round: state.game.round }),
    resultOf: (state) => ({ totals: state.totals, winners: state.winners }),
    view,
    schedule,
    onPause: (runtime, at) => rules.pause(runtime.state, at),
    onRecover: (runtime, record) => rules.recover(runtime.state, record.updatedAt),
  });

  /** 结果落地：在同局串行里执行，之后照常调度下一步并推送。 */
  function settle(runtime: Runtime, apply: () => Promise<void>): Promise<void> {
    return rt
      .serial(runtime, async () => {
        if (runtime.status !== 'active' || runtime.state.finished) return;
        await apply();
        await schedule(runtime);
        rt.publish(runtime);
      })
      .catch((error: unknown) =>
        log(`[game-center] 写入谎言监狱结果失败：${formatModelErrorCode(error)}`),
      );
  }

  function enqueueTurn(runtime: Runtime, seat: string, turn: number): void {
    runtime.queue.enqueue({
      priority: 0,
      run: async (signal) => {
        const snapshot = runtime.state;
        const known = knowledgeOf(snapshot, seat);
        const choices = rules.turnOptions(snapshot.game);
        const base = turnPrompt(known, metaOf(snapshot), choices);
        const handIds = new Set(known.game.hand.map((card) => card.id));
        let move: rules.Move | null = null;
        let line: string | null = null;
        let feedback = '';
        for (let attempt = 0; attempt < 2 && !move; attempt += 1) {
          try {
            const parsed = turnOutputSchema.parse(
              await callCharacterModel(
                { store: options.store, model: options.model, now },
                runtime,
                {
                  seat,
                  purpose: 'tavern-turn',
                  round: snapshot.totalRounds,
                  prompt: feedback ? `${base}\n\n${feedback}` : base,
                  schema: jsonSchemaOf(turnOutputSchema),
                  timeoutMs: TIMEOUT.turn,
                  signal,
                },
              ),
            );
            const cards = [...new Set(parsed.cards ?? [])];
            if (parsed.action === 'challenge' && choices.canChallenge) {
              move = { action: 'challenge' };
            } else if (
              parsed.action === 'play' &&
              choices.canPlay &&
              cards.length >= 1 &&
              cards.length <= 3 &&
              cards.every((id) => handIds.has(id))
            ) {
              move = { action: 'play', cards };
            } else {
              feedback = !choices.canPlay
                ? '这次只能拍桌，请把 action 设为 "challenge"。'
                : !choices.canChallenge
                  ? '本轮第一手不能拍桌，请把 action 设为 "play"，cards 只能填你手牌里的 1 到 3 个编号。'
                  : 'cards 只能填你手牌里的 1 到 3 个编号；或者把 action 设为 "challenge"。';
              continue;
            }
            line = parsed.say ?? null;
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof Error && error.name === 'TimeoutError') break;
            feedback = '上一次没有按要求填写字段，请按字段要求重新回答。';
          }
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const applied = rules.applyCharacterMove(runtime.state, seat, turn, move, line, now());
          if (!applied) return;
          await rt.commit(runtime, applied.state, {
            seat,
            actor: applied.fallback ? 'system' : 'character',
            action: { op: 'turn', turn, fallback: applied.fallback },
          });
        });
      },
    });
  }

  function enqueueReaction(runtime: Runtime, seat: string, reveal: number): void {
    runtime.queue.enqueue({
      priority: 1,
      run: async (signal) => {
        const snapshot = runtime.state;
        const prompt = reactionPrompt(knowledgeOf(snapshot, seat), metaOf(snapshot));
        let text: string | null = null;
        try {
          const parsed = reactionOutputSchema.parse(
            await callCharacterModel({ store: options.store, model: options.model, now }, runtime, {
              seat,
              purpose: 'tavern-react',
              round: snapshot.totalRounds,
              prompt,
              schema: jsonSchemaOf(reactionOutputSchema),
              timeoutMs: TIMEOUT.react,
              signal,
            }),
          );
          text = parsed.silent ? null : (parsed.say ?? null);
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(runtime, async () => {
          const next = rules.applyReaction(runtime.state, reveal, seat, text);
          if (!next) return;
          await rt.commit(runtime, next, {
            seat,
            actor: 'character',
            action: { op: 'react', reveal },
          });
        });
      },
    });
  }

  // ---------- 请求 ----------

  function requireActive(runtime: Runtime) {
    if (runtime.status !== 'active') throw new GameCenterError('game-not-active');
  }

  async function systemTick(runtime: Runtime) {
    const next = rules.tick(runtime.state, now());
    if (next !== runtime.state)
      await rt.commit(runtime, next, { seat: null, actor: 'system', action: { op: 'tick' } });
  }

  /** 用户提交时已经超时：先按超时落地并调度、推送，再返回错误。 */
  async function timedOut(runtime: Runtime) {
    await systemTick(runtime);
    await schedule(runtime);
    rt.publish(runtime);
  }

  /** 朗读本局台词：只接受进行中对局里角色座位的台词，文本和音色都不来自窗口。 */
  async function speak(input: Extract<BluffTavernRequest, { op: 'speak' }>) {
    if (!options.speech) throw new GameCenterError('game-speech-unavailable');
    const runtime = await rt.load(input.matchId);
    requireActive(runtime);
    const { state } = runtime;
    const line = state.game.lines.find((item) => item.id === input.entryId);
    if (!line) throw new GameCenterError('game-invalid-request');
    const seat = state.seats.find((item) => item.id === line.seat);
    if (seat?.kind !== 'character' || !seat.characterId)
      throw new GameCenterError('game-invalid-request');
    return options.speech.speak({ characterId: seat.characterId, text: line.text });
  }

  async function createMatch(
    input: Extract<BluffTavernRequest, { op: 'create-match' }>,
  ): Promise<BluffMatchView> {
    const model = await options.model.describe();
    const chosen = input.models ?? {};
    const seatModels = new Map<string, SeatModelAssignment>();
    for (const characterId of new Set(input.characterIds)) {
      const selection = chosen[characterId];
      const info = selection ? await options.model.describe(selection) : model;
      if (!info) throw new GameCenterError('game-model-unavailable');
      seatModels.set(characterId, { ...(selection ? { selection } : {}), label: info.label });
    }
    const library = await options.characters.list();
    const picked = [...new Set(input.characterIds)].map((characterId) => {
      const found = library.find((item) => item.characterId === characterId);
      if (!found) throw new GameCenterError('game-character-missing');
      return found;
    });
    if (picked.length < MIN_CHARACTERS || picked.length > MAX_CHARACTERS)
      throw new GameCenterError('game-invalid-request');

    const names = uniqueSeatNames([
      input.userName?.trim() || '你',
      ...picked.map((item) => item.name),
    ]);
    const seats: rules.SeatState[] = [
      { id: 'user', kind: 'user', name: names[0]!, color: USER_COLOR },
      ...picked.map((item, index) => ({
        id: `c${index + 1}`,
        kind: 'character' as const,
        characterId: item.characterId,
        name: names[index + 1]!,
        color: SEAT_COLORS[index % SEAT_COLORS.length]!,
      })),
    ];
    const id = randomUUID().replaceAll('-', '');
    const state = rules.createMatch({
      seed: Math.floor(random() * 2 ** 32),
      seats,
      gameCount: input.games,
      now: now(),
    });
    await options.store.createGameMatch({
      matchId: id,
      game: GAME_ID,
      ruleVersion: RULE_VERSION,
      options: {
        games: input.games,
        mode: input.mode,
        modelLabel: model?.label ?? '',
        seatModels: Object.fromEntries(
          seats.flatMap((seat) =>
            seat.characterId && seatModels.has(seat.characterId)
              ? [[seat.id, seatModels.get(seat.characterId)!]]
              : [],
          ),
        ),
      },
      state,
      seats: seats.map((seat, position) => {
        const character = picked.find((item) => item.characterId === seat.characterId);
        return {
          seatId: seat.id,
          position,
          kind: seat.kind,
          ...(character
            ? { characterId: character.characterId, characterRevision: character.revision }
            : {}),
          displayName: seat.name,
        };
      }),
      now: now(),
    });
    const runtime = await rt.load(id);
    await rt.serial(runtime, () => schedule(runtime));
    return view(runtime);
  }

  function userAct(
    input: { matchId: string; clientActionId: string },
    move: rules.Move,
  ): Promise<BluffMatchView> {
    return rt.act(
      input.matchId,
      async (runtime) => {
        requireActive(runtime);
        const result = rules.submitUserMove(runtime.state, move, now());
        if (result.ok === false) {
          if (result.error === 'timeout') await timedOut(runtime);
          throw new GameCenterError('game-rule');
        }
        await rt.commit(
          runtime,
          result.state,
          {
            seat: runtime.state.userSeat,
            actor: 'user',
            action:
              move.action === 'play'
                ? { op: 'play', count: move.cards.length }
                : { op: 'challenge' },
          },
          input.clientActionId,
        );
      },
      input.clientActionId,
    );
  }

  async function request(input: BluffTavernRequest): Promise<GameCenterResponse> {
    switch (input.op) {
      case 'list-matches': {
        const records = await options.store.listGameMatches({ game: GAME_ID, limit: 20 });
        return { op: 'list-matches', game: GAME_ID, matches: records.map(summary) };
      }
      case 'create-match':
        return { op: 'match', game: GAME_ID, view: await createMatch(input) };
      case 'get-match':
        return { op: 'match', game: GAME_ID, view: view(await rt.load(input.matchId)) };
      case 'pause':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status === 'active') await rt.pauseOne(runtime);
          }),
        };
      case 'resume':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'paused') return;
            await rt.commit(
              runtime,
              rules.resume(runtime.state, now()),
              { seat: null, actor: 'user', action: { op: 'resume' } },
              null,
              'active',
            );
          }),
        };
      case 'abandon':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active' && runtime.status !== 'paused') return;
            runtime.queue.abortAll();
            await rt.commit(
              runtime,
              rules.pause(runtime.state, now()),
              { seat: null, actor: 'user', action: { op: 'abandon' } },
              null,
              'abandoned',
            );
          }),
        };
      case 'delete-match':
        await rt.deleteMatch(input.matchId);
        return { op: 'deleted' };
      case 'tick':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status === 'active') await systemTick(runtime);
          }),
        };
      case 'turn-shown':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active') return;
            const next = rules.markTurnShown(runtime.state, input.turnId, now());
            if (next !== runtime.state)
              await rt.commit(runtime, next, {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'turn-shown', turnId: input.turnId },
              });
          }),
        };
      case 'reveal-shown':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active') return;
            const next = rules.markRevealShown(runtime.state, input.revealId, now());
            if (next !== runtime.state)
              await rt.commit(runtime, next, {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'reveal-shown', revealId: input.revealId },
              });
          }),
        };
      case 'play':
        return {
          op: 'match',
          game: GAME_ID,
          view: await userAct(input, { action: 'play', cards: input.cards }),
        };
      case 'challenge':
        return { op: 'match', game: GAME_ID, view: await userAct(input, { action: 'challenge' }) };
      case 'next-game':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(
            input.matchId,
            async (runtime) => {
              requireActive(runtime);
              const result = rules.nextGame(runtime.state, now());
              if (result.ok === false) throw new GameCenterError('game-rule');
              await rt.commit(
                runtime,
                result.state,
                { seat: runtime.state.userSeat, actor: 'user', action: { op: 'next-game' } },
                input.clientActionId,
              );
            },
            input.clientActionId,
          ),
        };
      case 'speak':
        return { op: 'speech-accepted', requestId: await speak(input) };
    }
  }

  return {
    request,
    summary,
    pauseAll: rt.pauseAll,
    recover: rt.recover,
    close: rt.close,
  };
}

export type BluffTavernService = ReturnType<typeof createBluffTavernService>;
