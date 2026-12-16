import { randomUUID } from 'node:crypto';
import type {
  GameMatchRecord,
  GameStore,
  UndercoverWordBankRecord,
} from '../../ports/game-store.ts';
import type {
  GameCenterResponse,
  UndercoverRequest,
} from '../../../shared/contracts/game-center.ts';
import type {
  UndercoverGameView,
  UndercoverMatchSummary,
  UndercoverMatchView,
  UndercoverRevealView,
  UndercoverWordBankSummary,
} from '../../../shared/games/undercover/view.ts';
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
  assemblePrompt,
  describeOutputSchema,
  describePromptParts,
  jsonSchemaOf,
  statementOutputSchema,
  statementPromptParts,
  voteOutputSchema,
  votePromptParts,
} from './ai-prompts.ts';
import * as rules from './rules.ts';
import {
  MAX_SAVED_UNDERCOVER_WORD_BANKS,
  MIN_UNDERCOVER_PAIRS,
  sanitizeGeneratedUndercoverWordBank,
  UNDERCOVER_WORD_BANK_TIMEOUT_MS,
  undercoverWordBankOutputSchema,
  undercoverWordBankPrompt,
} from './word-bank.ts';

export const GAME_ID = 'undercover' as const;
const RULE_VERSION = 1;
/** 投票并发上限 3；描述与发言按座位顺序每次只调度 1 个。 */
const CALL_CONCURRENCY = 3;

const TIMEOUT = {
  describe: 25_000,
  tie: 25_000,
  statement: 20_000,
  vote: 20_000,
  revote: 20_000,
} as const;

const USER_COLOR = '#e2b04a';
const SEAT_COLORS = ['#f08a6c', '#6cc3a0', '#a98cf0', '#7fb4f0', '#e07a9a', '#8bbf5b', '#d99b52'];

export interface UndercoverServiceOptions {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  emit: (view: UndercoverMatchView) => void;
  now?: () => number;
  random?: () => number;
  /** 诊断日志；不含用户内容。 */
  log?: (message: string) => void;
  /** 朗读通道；不提供时朗读请求一律返回不可用。 */
  /** 只用角色绑定音色的朗读入口。 */
  speech?: { speak(input: { characterId: string; text: string }): Promise<string> };
}

type Runtime = MatchRuntime<rules.MatchState, undefined>;

/** 确保同桌座位名互不重复，避免角色按座位名投票时产生歧义。 */
function uniqueSeatNames(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return names.map((raw) => {
    const base = raw.slice(0, 36) || '玩家';
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return next === 1 ? base : `${base}${next}`;
  });
}

function resolveVoteTarget(
  rawVote: string | undefined,
  state: rules.MatchState,
  candidates: readonly string[],
): string | null {
  const trimmed = rawVote?.trim();
  if (!trimmed) return null;
  for (const id of candidates) {
    const seat = rules.seatOf(state, id);
    if (seat.name === trimmed || seat.id === trimmed) return id;
  }
  return null;
}

export function createUndercoverService(options: UndercoverServiceOptions) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const log = options.log ?? (() => undefined);
  let generationAbort: AbortController | null = null;

  function wordBankSummary(record: UndercoverWordBankRecord): UndercoverWordBankSummary {
    return {
      bankId: record.bankId,
      name: record.name,
      prompt: record.prompt,
      pairCount: record.pairCount,
      createdAt: record.createdAt,
    };
  }

  function abortGeneration() {
    generationAbort?.abort();
    generationAbort = null;
  }

  // ---------- 视图（严格裁剪：一局结束前不含另一个词和未公布身份） ----------

  function gameView(runtime: Runtime): UndercoverGameView {
    const { state } = runtime;
    const { game } = state;
    const revealed = game.stage === 'settled' || state.finished;
    let reveal: UndercoverRevealView | null = null;
    if (revealed && game.winner && game.scores) {
      reveal = {
        winner: game.winner,
        civilianWord: game.civilianWord,
        undercoverWord: game.undercoverWord,
        roles: Object.fromEntries(
          state.seats.map((seat) => [
            seat.id,
            { role: rules.roleOf(game, seat.id), word: rules.wordOf(game, seat.id) },
          ]),
        ),
        scores: game.scores,
      };
    }
    const thinkingSeat =
      runtime.status === 'active' &&
      !state.finished &&
      (game.stage === 'describe' || game.stage === 'statement' || game.stage === 'tie') &&
      game.speakerCalling &&
      game.queue[0] &&
      game.queue[0] !== state.userSeat
        ? game.queue[0]
        : undefined;

    return {
      index: game.index,
      round: game.round,
      stage: game.stage,
      userWord: rules.wordOf(game, state.userSeat),
      alive: game.alive,
      out: game.out,
      queue: game.queue,
      tied: game.tied,
      voters: game.voters,
      voted: Object.keys(game.pendingVotes),
      ...(thinkingSeat ? { thinkingSeat } : {}),
      userTurn: game.userTurn
        ? {
            id: game.userTurn.id,
            stage: game.userTurn.stage,
            shown: game.userTurn.shown,
            elapsed: Math.round(rules.elapsed(game.userTurn.clock, now()) * 1000) / 1000,
            limit: game.userTurn.limitSeconds,
          }
        : null,
      log: game.log,
      reveal,
    };
  }

  function view(runtime: Runtime): UndercoverMatchView {
    const { state } = runtime;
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
      game: gameView(runtime),
      totals: state.totals,
      modelCalls: runtime.modelCalls,
    };
  }

  function summary(record: GameMatchRecord): UndercoverMatchSummary {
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
    const work = rules.dueCharacterWork(runtime.state);
    if (!work) return;
    if (work.kind === 'speech') {
      const next = rules.markSpeakerCalling(runtime.state);
      await rt.commit(runtime, next, {
        seat: work.seat,
        actor: 'system',
        action: { op: 'schedule-speech', stage: work.stage },
      });
      enqueueSpeech(runtime, next.game.index, next.game.round, work.stage, work.seat);
      return;
    }
    const next = rules.markVotersCalling(runtime.state, work.seats);
    await rt.commit(runtime, next, {
      seat: null,
      actor: 'system',
      action: { op: 'schedule-vote', stage: work.stage, seats: work.seats },
    });
    for (const seat of work.seats)
      enqueueVote(runtime, next.game.index, next.game.round, work.stage, seat);
  }

  const rt = createMatchRuntime<rules.MatchState, UndercoverMatchView, undefined>({
    game: GAME_ID,
    ruleVersion: RULE_VERSION,
    callConcurrency: CALL_CONCURRENCY,
    store: options.store,
    now,
    emit: options.emit,
    loadExtra: () => undefined,
    isFinished: (state) => state.finished,
    eventsOf: (state) => ({ log: state.game.log.length, stage: state.game.stage }),
    resultOf: (state) => ({ totals: state.totals }),
    view,
    schedule,
    onPause: (runtime, at) => rules.pause(runtime.state, at),
    onRecover: (runtime, record) => rules.recover(runtime.state, record.updatedAt),
  });

  function settle(
    runtime: Runtime,
    expected: { gameIndex: number; round: number; stage: rules.ActiveStage },
    apply: () => Promise<void>,
  ): Promise<void> {
    return rt
      .serial(runtime, async () => {
        if (
          runtime.status !== 'active' ||
          runtime.state.finished ||
          runtime.state.game.index !== expected.gameIndex ||
          runtime.state.game.round !== expected.round ||
          runtime.state.game.stage !== expected.stage
        )
          return;
        await apply();
        await schedule(runtime);
        rt.publish(runtime);
      })
      .catch((error: unknown) =>
        log(`[game-center] 写入谁是卧底结果失败：${formatModelErrorCode(error)}`),
      );
  }

  function enqueueSpeech(
    runtime: Runtime,
    gameIndex: number,
    round: number,
    stage: 'describe' | 'statement' | 'tie',
    seatId: string,
  ): void {
    runtime.queue.enqueue({
      priority: 0,
      run: async (signal) => {
        const snapshot = runtime.state;
        const ownWord = rules.wordOf(snapshot.game, seatId);
        const totalRound = snapshot.totalRounds;
        const basePrompt = assemblePrompt(
          stage === 'statement'
            ? statementPromptParts(snapshot, seatId)
            : describePromptParts(snapshot, seatId, stage),
        );
        const maxChars =
          stage === 'statement'
            ? rules.MAX_STATEMENT_CHARS
            : stage === 'tie'
              ? rules.MAX_TIE_CHARS
              : rules.MAX_DESCRIBE_CHARS;
        const schema =
          stage === 'statement'
            ? jsonSchemaOf(statementOutputSchema)
            : jsonSchemaOf(describeOutputSchema);

        let finalText: string | null = null;
        let feedback = '';
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const raw = await callCharacterModel(
              { store: options.store, model: options.model, now },
              runtime,
              {
                seat: seatId,
                purpose: stage,
                round: totalRound,
                prompt: feedback ? `${basePrompt}\n\n${feedback}` : basePrompt,
                schema,
                timeoutMs: TIMEOUT[stage],
                signal,
              },
            );
            if (stage === 'statement') {
              const parsed = statementOutputSchema.parse(raw);
              if (parsed.silent) {
                finalText = null;
                break;
              }
              const verdict = rules.checkCharacterSpeech(parsed.say ?? '', ownWord, maxChars);
              if (verdict.ok === true) {
                finalText = verdict.text;
                break;
              }
              if (verdict.reason === 'blocked') {
                finalText = null;
                break;
              }
              feedback =
                verdict.reason === 'own-word'
                  ? '上一次的发言包含了你自己的词，绝对不能说出自己的词。请重新发言，或者把 silent 设为 true。'
                  : '请在 say 字段里说一句简短的发言，或者把 silent 设为 true。';
            } else {
              const parsed = describeOutputSchema.parse(raw);
              const verdict = rules.checkCharacterSpeech(parsed.text, ownWord, maxChars);
              if (verdict.ok === true) {
                finalText = verdict.text;
                break;
              }
              if (verdict.reason === 'blocked') {
                finalText = null;
                break;
              }
              feedback =
                verdict.reason === 'own-word'
                  ? '上一次的描述包含了你自己的词，绝对不能说出自己的词，请换一种说法重新描述。'
                  : '上一次的描述为空，请给出简短的特征描述。';
            }
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof Error && error.name === 'TimeoutError') break;
            feedback = '上一次没有按要求填写字段，请按字段要求重新回答。';
          }
        }
        if (signal.aborted) return;
        await settle(runtime, { gameIndex, round, stage }, async () => {
          const applied = rules.applyCharacterSpeech(runtime.state, seatId, finalText, now());
          if (!applied.ok) return;
          await rt.commit(runtime, applied.state, {
            seat: seatId,
            actor: 'character',
            action: { op: stage },
          });
        });
      },
    });
  }

  function enqueueVote(
    runtime: Runtime,
    gameIndex: number,
    round: number,
    stage: 'vote' | 'revote',
    seatId: string,
  ): void {
    runtime.queue.enqueue({
      priority: 1,
      run: async (signal) => {
        const snapshot = runtime.state;
        const ownWord = rules.wordOf(snapshot.game, seatId);
        const totalRound = snapshot.totalRounds;
        const candidates = rules.candidatesFor(snapshot.game, seatId);
        const basePrompt = assemblePrompt(votePromptParts(snapshot, seatId, candidates));
        const candidateNames = candidates.map((id) => rules.seatOf(snapshot, id).name).join('、');

        let target: string | null = null;
        let reason: string | null = null;
        let feedback = '';
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const parsed = voteOutputSchema.parse(
              await callCharacterModel(
                { store: options.store, model: options.model, now },
                runtime,
                {
                  seat: seatId,
                  purpose: stage,
                  round: totalRound,
                  prompt: feedback ? `${basePrompt}\n\n${feedback}` : basePrompt,
                  schema: jsonSchemaOf(voteOutputSchema),
                  timeoutMs: TIMEOUT[stage],
                  signal,
                },
              ),
            );
            if (parsed.abstain) {
              target = null;
              reason = null;
              break;
            }
            const resolved = resolveVoteTarget(parsed.vote, snapshot, candidates);
            if (resolved) {
              target = resolved;
              reason = rules.sanitizeVoteReason(parsed.reason, ownWord);
              break;
            }
            feedback = `只能从可投名单（${candidateNames}）里选一个名字填进 vote 字段，不能投自己或不存在的人；也可以把 abstain 设为 true 弃权。`;
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof Error && error.name === 'TimeoutError') break;
            feedback = '上一次没有按要求填写字段，请按字段要求重新回答。';
          }
        }
        if (signal.aborted) return;
        await settle(runtime, { gameIndex, round, stage }, async () => {
          const applied = rules.applyCharacterVote(runtime.state, seatId, target, reason, now());
          if (!applied.ok) return;
          await rt.commit(runtime, applied.state, {
            seat: seatId,
            actor: 'character',
            action: { op: stage },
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

  /**
   * 用户提交时已经超时：先按超时落地并照常调度下一位、推送视图，再返回错误。
   * 不这样做的话，抛错会跳过 act 末尾的调度，要等下一次 tick 才继续。
   */
  async function timedOut(runtime: Runtime) {
    await systemTick(runtime);
    await schedule(runtime);
    rt.publish(runtime);
  }

  /**
   * 朗读当前这一局记录里的一条角色台词：只接受进行中的对局、角色座位、
   * 有文字的描述、发言、平票补充和投票理由。文本和音色都不来自窗口。
   */
  async function speak(input: Extract<UndercoverRequest, { op: 'speak' }>) {
    if (!options.speech) throw new GameCenterError('game-speech-unavailable');
    const runtime = await rt.load(input.matchId);
    requireActive(runtime);
    const { state } = runtime;
    const entry = state.game.log.find((item) => item.id === input.entryId);
    if (
      !entry ||
      (entry.kind !== 'describe' &&
        entry.kind !== 'statement' &&
        entry.kind !== 'tie' &&
        entry.kind !== 'vote') ||
      !entry.text
    )
      throw new GameCenterError('game-invalid-request');
    const seat = state.seats.find((item) => item.id === entry.seat);
    if (seat?.kind !== 'character' || !seat.characterId)
      throw new GameCenterError('game-invalid-request');
    return options.speech.speak({ characterId: seat.characterId, text: entry.text });
  }

  async function createMatch(
    input: Extract<UndercoverRequest, { op: 'create-match' }>,
  ): Promise<UndercoverMatchView> {
    const model = await options.model.describe();
    const chosen = input.models ?? {};
    // 谁是卧底是纯文本游戏，只要求模型可用，不要求支持看图。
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
    if (picked.length < 3 || picked.length > 7) throw new GameCenterError('game-invalid-request');

    const rawNames = [input.userName?.trim() || '你', ...picked.map((item) => item.name)];
    const names = uniqueSeatNames(rawNames);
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
    const wordBank = input.wordBankId
      ? await options.store.getUndercoverWordBank(input.wordBankId)
      : null;
    if (input.wordBankId && !wordBank) throw new GameCenterError('game-not-found');
    const id = randomUUID().replaceAll('-', '');
    const state = rules.createMatch({
      seed: Math.floor(random() * 2 ** 32),
      gameCount: input.games,
      ...(wordBank ? { wordPool: wordBank.pairs } : {}),
      seats,
      now: now(),
    });
    await options.store.createGameMatch({
      matchId: id,
      game: GAME_ID,
      ruleVersion: RULE_VERSION,
      options: {
        games: input.games,
        ...(wordBank ? { wordBankId: wordBank.bankId } : {}),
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

  async function generateWordBank(prompt: string): Promise<UndercoverWordBankSummary> {
    if (generationAbort) throw new GameCenterError('game-word-bank-busy');
    const controller = new AbortController();
    generationAbort = controller;
    try {
      const existing = await options.store.listUndercoverWordBanks();
      if (existing.length >= MAX_SAVED_UNDERCOVER_WORD_BANKS)
        throw new GameCenterError('game-word-bank-limit');
      const model = await options.model.describe();
      if (!model) throw new GameCenterError('game-model-unavailable');
      if (controller.signal.aborted) throw new GameCenterError('game-word-bank-failed');
      const response = await options.model.request({
        prompt: undercoverWordBankPrompt(prompt),
        outputSchema: jsonSchemaOf(undercoverWordBankOutputSchema),
        timeoutMs: UNDERCOVER_WORD_BANK_TIMEOUT_MS,
        signal: controller.signal,
      });
      const cleaned = sanitizeGeneratedUndercoverWordBank(response.value, prompt);
      if (cleaned.pairs.length < MIN_UNDERCOVER_PAIRS)
        throw new GameCenterError('game-word-bank-insufficient');
      const bankId = randomUUID().replaceAll('-', '');
      const createdAt = now();
      await options.store.createUndercoverWordBank({
        bankId,
        name: cleaned.name,
        prompt,
        pairs: cleaned.pairs,
        now: createdAt,
      });
      return {
        bankId,
        name: cleaned.name,
        prompt,
        pairCount: cleaned.pairs.length,
        createdAt,
      };
    } catch (error) {
      if (error instanceof GameCenterError) throw error;
      if (error instanceof Error && error.message === 'game-model-unavailable')
        throw new GameCenterError('game-model-unavailable');
      log(`[game-center] 生成谁是卧底主题词对库失败：${formatModelErrorCode(error)}`);
      throw new GameCenterError('game-word-bank-failed');
    } finally {
      if (generationAbort === controller) generationAbort = null;
    }
  }

  async function request(input: UndercoverRequest): Promise<GameCenterResponse> {
    switch (input.op) {
      case 'list-matches': {
        const records = await options.store.listGameMatches({ game: GAME_ID, limit: 20 });
        return { op: 'list-matches', game: GAME_ID, matches: records.map(summary) };
      }
      case 'list-word-banks': {
        const records = await options.store.listUndercoverWordBanks();
        return { op: 'word-banks', game: GAME_ID, banks: records.map(wordBankSummary) };
      }
      case 'generate-word-bank':
        return {
          op: 'word-bank',
          game: GAME_ID,
          bank: await generateWordBank(input.prompt),
        };
      case 'delete-word-bank':
        await options.store.deleteUndercoverWordBank(input.bankId);
        return { op: 'deleted' };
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
      case 'submit-text':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(
            input.matchId,
            async (runtime) => {
              requireActive(runtime);
              const result = rules.submitUserText(runtime.state, input.text, now());
              if (result.ok === false) {
                if (result.error === 'timeout') await timedOut(runtime);
                if (result.error === 'own-word') throw new GameCenterError('game-own-word');
                throw new GameCenterError('game-rule');
              }
              await rt.commit(
                runtime,
                result.state,
                {
                  seat: runtime.state.userSeat,
                  actor: 'user',
                  action: { op: 'submit-text', skipped: input.text === null },
                },
                input.clientActionId,
              );
            },
            input.clientActionId,
          ),
        };
      case 'vote':
        return {
          op: 'match',
          game: GAME_ID,
          view: await rt.act(
            input.matchId,
            async (runtime) => {
              requireActive(runtime);
              const result = rules.submitUserVote(runtime.state, input.target, now());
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
                  action: { op: 'vote', target: input.target },
                },
                input.clientActionId,
              );
            },
            input.clientActionId,
          ),
        };
      case 'speak':
        return { op: 'speech-accepted', requestId: await speak(input) };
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
    }
  }

  return {
    request,
    summary,
    async pauseAll() {
      abortGeneration();
      await rt.pauseAll();
    },
    recover: rt.recover,
    close() {
      abortGeneration();
      rt.close();
    },
  };
}

export type UndercoverService = ReturnType<typeof createUndercoverService>;
