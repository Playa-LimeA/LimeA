import { randomUUID } from 'node:crypto';
import type { CanvasDocument, CanvasVectorShape } from '@limea/plugin-api/canvas';
import type { GameMatchRecord, GameStore } from '../../ports/game-store.ts';
import {
  SNAPSHOT_HEIGHT,
  SNAPSHOT_WIDTH,
  type DrawGuessRequest,
} from '../../../shared/contracts/game-center.ts';
import type {
  ChainLineView,
  ChainRenderRequest,
  ChainStepView,
  ChainTaskView,
  ChainView,
} from '../../../shared/games/draw-guess/chain-view.ts';
import type {
  BanterLevel,
  DrawingSegment,
  MatchSummary,
  MatchView,
  StrokeTiming,
} from '../../../shared/games/draw-guess/view.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import {
  callCharacterModel,
  formatModelErrorCode,
  GameCenterError,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import { createRng } from '../kernel/rng.ts';
import { InvalidStrokesError, jsonSchemaOf, parseStrokes } from './ai-prompts.ts';
import { MAX_FIRST_STROKES, toCanvasShapes } from './ai-strokes.ts';
import { pickReplier, RECENT_CHAT_FOR_PROMPT, USER_REPLY_LIMIT } from './chat.ts';
import {
  chainChatOutputSchema,
  chainChatPrompt,
  chainDrawOutputSchema,
  chainDrawPrompt,
  chainGuessOutputSchema,
  chainGuessPrompt,
  chainVoteOutputSchema,
  chainVotePrompt,
  type ChainPromptContext,
} from './chain-prompts.ts';
import * as chain from './chain-rules.ts';
import type { SeatState, SegmentMeta } from './rules.ts';
import { buildTimeline, firstDurationFor } from './timeline.ts';
import type { Word } from './words.ts';

/**
 * 接龙模式的调度：一轮里所有链同时发起作画和猜词，走查时投票；结果落库。
 * 经典模式和接龙各自有一套运行时回调，互不干扰；match-service 按状态里的 mode 路由到这里。
 */

const GAME_ID = 'draw-guess' as const;
const RULE_VERSION = 1;
/** 角色最多 5 位；同一轮在途的调用不会超过角色数，所以固定 5 就等于“取角色数”。 */
const CALL_CONCURRENCY = 5;
const SNAPSHOT_WAIT_MS = 8_000;
const TIMEOUT = { draw: 120_000, guess: 40_000, vote: 20_000, chat: 20_000 } as const;
type ChainPurpose = keyof typeof TIMEOUT;
/** 投票排在最后，并且不设排队上限：不能因为排队久就被丢掉。 */
const PRIORITY = { draw: 0, guess: 1, chat: 4, vote: 5 } as const;

export interface ChainServiceOptions {
  store: GameStore;
  model: GameModelGateway;
  emit: (view: MatchView) => void;
  now: () => number;
  log: (message: string) => void;
}

interface StoredSegment {
  startAt: number;
  duration: number;
  shapes: CanvasVectorShape[];
  timings: StrokeTiming[];
}

interface ChainExtra {
  /** 一棒的编号 → 段号 → 角色画的时间线。 */
  segments: Map<number, Map<number, StoredSegment>>;
  /** 一棒的编号 → 用户画的画布文档。 */
  drawings: Map<number, CanvasDocument>;
  /** 一棒的编号 → 这一幅画的离屏截图（PNG data URL），只活在内存里。 */
  pictures: Map<number, string>;
  /** 截图请求编号 → 发出时间。编号里带尝试次数，界面按编号去重，重试必须换编号。 */
  renderAskedAt: Map<string, number>;
}

type Runtime = MatchRuntime<chain.ChainState, ChainExtra>;

export interface ChainMatchInput {
  seats: SeatState[];
  seatModels: Record<string, SeatModelAssignment>;
  modelLabel: string;
  banter: BanterLevel;
  roundSeconds?: number;
  wordBankId?: string;
  wordPool?: readonly Word[];
  characterRevisions: Record<string, { characterId: string; revision: number }>;
  seed: number;
}

const customErrorCode = (error: unknown): string | undefined =>
  error instanceof InvalidStrokesError ? 'invalid-strokes' : undefined;

/** 截图请求编号：`g:<编号>:<次数>` 是猜词用的，`v:<编号>:<次数>` 是投票用的。 */
function renderId(prefix: 'g' | 'v', key: number, attempt: number): string {
  return `${prefix}:${key}:${attempt}`;
}

function parseRenderId(requestId: string): { prefix: 'g' | 'v'; key: number } | undefined {
  const [prefix, keyText] = requestId.split(':');
  const key = Number(keyText);
  if ((prefix !== 'g' && prefix !== 'v') || !Number.isInteger(key) || key < 0) return undefined;
  return { prefix, key };
}

export function createDrawGuessChainService(options: ChainServiceOptions) {
  const { now, log } = options;
  const errorCode = (error: unknown) => formatModelErrorCode(error, customErrorCode);

  // ---------- 视图 ----------

  function segmentsOf(runtime: Runtime, key: number): DrawingSegment[] {
    const stored = runtime.extra.segments.get(key);
    if (stored)
      return [...stored.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, segment]) => ({ index, ...segment }));
    const drawing = runtime.extra.drawings.get(key);
    if (drawing && drawing.shapes.length > 0)
      return [
        {
          index: 0,
          startAt: 0,
          duration: 0,
          shapes: drawing.shapes,
          timings: drawing.shapes.map((shape) => ({ id: shape.id, start: 0, end: 0 })),
        },
      ];
    return [];
  }

  /** 后台正在等界面离屏渲染的画。 */
  function renderRequests(runtime: Runtime): ChainRenderRequest[] {
    if (runtime.status !== 'active') return [];
    return [...runtime.extra.renderAskedAt.keys()].flatMap((requestId) => {
      const parsed = parseRenderId(requestId);
      if (!parsed) return [];
      const segments = segmentsOf(runtime, parsed.key);
      return segments.length > 0 ? [{ requestId, key: parsed.key, segments }] : [];
    });
  }

  function stepView(runtime: Runtime, step: chain.ChainStepState): ChainStepView {
    const { state } = runtime;
    const key = chain.keyOf(state, step);
    const base: ChainStepView = {
      key,
      chain: step.chain,
      round: step.round,
      seat: step.seat,
      kind: step.kind,
      done: Boolean(step.done),
    };
    // 走查放到这一棒之后，才把词、画和票下发给界面。
    if (!chain.isRevealed(state, step)) return base;
    const drawn = step.kind === 'draw' && !step.broken && !step.blank;
    return {
      ...base,
      ...(step.auto ? { auto: true } : {}),
      ...(step.broken ? { broken: true } : {}),
      ...(step.blank ? { blank: true } : {}),
      ...(step.word ? { word: step.word } : {}),
      ...(drawn ? { segments: segmentsOf(runtime, key), likes: chain.likesOf(state, key) } : {}),
      ...(step.kind === 'guess' ? { caught: chain.caughtAt(state, step.chain, step.round) } : {}),
    };
  }

  function lineView(runtime: Runtime, line: chain.ChainLine, index: number): ChainLineView {
    const { state } = runtime;
    const revealing = state.phase === 'reveal' || state.phase === 'done';
    const start = index * (state.rounds + 2);
    const shownOrigin = state.phase === 'done' || (revealing && state.revealAt >= start + 1);
    const ended =
      state.phase === 'done' || (revealing && state.revealAt >= start + state.rounds + 2);
    const last = line.steps.at(-1);
    return {
      owner: line.steps[0]!.seat,
      ...(shownOrigin && line.origin ? { origin: line.origin.answer } : {}),
      steps: line.steps.map((step) => stepView(runtime, step)),
      ...(ended
        ? {
            ...(last?.word ? { ending: last.word } : {}),
            complete: chain.isComplete(state, index),
          }
        : {}),
    };
  }

  function taskView(runtime: Runtime): ChainTaskView | undefined {
    const { state } = runtime;
    if (state.phase !== 'rounds') return undefined;
    const step = chain.userStep(state);
    if (!step) return undefined;
    const key = chain.keyOf(state, step);
    const previous = state.chains[step.chain]?.steps[step.round - 1];
    const base: ChainTaskView = {
      key,
      chain: step.chain,
      kind: step.kind,
      done: Boolean(step.done),
    };
    if (step.kind === 'draw') return { ...base, ...(step.word ? { word: step.word } : {}) };
    if (previous?.broken || previous?.blank) return { ...base, brokenBefore: true, auto: true };
    return {
      ...base,
      ...(previous ? { picture: segmentsOf(runtime, chain.keyOf(state, previous)) } : {}),
      ...(step.auto ? { auto: true } : {}),
    };
  }

  function chainView(runtime: Runtime): ChainView {
    const { state } = runtime;
    const best = state.phase === 'done' ? chain.bestDrawing(state) : undefined;
    const task = taskView(runtime);
    const round = state.phase === 'choosing' ? 0 : state.round;
    return {
      phase: state.phase,
      round: state.round,
      rounds: state.rounds,
      ...(task ? { task } : {}),
      progress:
        state.phase === 'rounds' || state.phase === 'choosing'
          ? chain
              .roundSteps(state, round)
              .map((step) => ({ seat: step.seat, done: Boolean(step.done) }))
          : [],
      ...(state.phase === 'choosing'
        ? {
            choices: state.choices.map((word) => ({
              answer: word.answer,
              category: word.category,
            })),
          }
        : {}),
      elapsed: Math.round(chain.stepElapsed(state, now()) * 1000) / 1000,
      limit: chain.limitOf(state),
      ...(task?.kind === 'guess' && !task.done && !state.shown ? { awaitingShown: true } : {}),
      revealAt: state.revealAt,
      revealCount: chain.revealCount(state),
      chains: state.chains.map((line, index) => lineView(runtime, line, index)),
      myVotes: Object.entries(state.votes[state.userSeat] ?? {}).flatMap(([key, item]) =>
        item.status === 'like' ? [Number(key)] : [],
      ),
      ...(best !== undefined ? { bestDrawing: best } : {}),
      ...(state.scores ? { scores: state.scores } : {}),
      feed: state.feed,
      renderRequests: renderRequests(runtime),
    };
  }

  function view(runtime: Runtime): MatchView {
    const { state } = runtime;
    return {
      id: runtime.id,
      sequence: runtime.record.sequence,
      status: runtime.status,
      mode: 'chain',
      banter: state.banter,
      roundSeconds: chain.roundSecondsOf(state),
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
      totals: state.totals,
      round: null,
      chain: chainView(runtime),
      modelCalls: runtime.modelCalls,
      snapshotRequests: [],
      thinking:
        runtime.status === 'active' &&
        (state.phase === 'rounds' || state.phase === 'choosing') &&
        chain
          .roundSteps(state, state.phase === 'choosing' ? 0 : state.round)
          .some((step) => step.requested && !step.done),
    };
  }

  function summary(record: GameMatchRecord): MatchSummary {
    const state = record.state as chain.ChainState;
    return {
      id: record.matchId,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seatNames: record.seats.map((seat) => seat.displayName),
      roundIndex: Math.min(state.round, state.rounds),
      roundCount: state.rounds,
    };
  }

  // ---------- 调度 ----------

  /** 用户那一棒的画：画布文档当作一段静态时间线；没有任何图形时是空白画。 */
  function userSegmentsOf(runtime: Runtime, key: number): SegmentMeta[] {
    return segmentsOf(runtime, key).map((segment) => ({
      index: segment.index,
      startAt: segment.startAt,
      duration: segment.duration,
    }));
  }

  function hasRenderPending(runtime: Runtime, prefix: 'g' | 'v', key: number): boolean {
    for (const requestId of runtime.extra.renderAskedAt.keys()) {
      const parsed = parseRenderId(requestId);
      if (parsed?.prefix === prefix && parsed.key === key) return true;
    }
    return false;
  }

  /** 状态变化后：过期的截图请求、发起作画和猜词、走查时发起投票。 */
  async function schedule(runtime: Runtime): Promise<void> {
    if (runtime.status !== 'active' || runtime.state.finished) return;
    let state = runtime.state;
    for (const [requestId, askedAt] of runtime.extra.renderAskedAt) {
      if (now() - askedAt < SNAPSHOT_WAIT_MS) continue;
      runtime.extra.renderAskedAt.delete(requestId);
      const parsed = parseRenderId(requestId);
      if (parsed?.prefix === 'v')
        for (const voter of Object.keys(state.votes))
          state = chain.retryVoteRender(state, voter, parsed.key);
    }
    for (const task of chain.dueTasks(state, now())) {
      if (task.kind === 'draw') {
        state = chain.markRequested(state, task.key);
        enqueueDraw(runtime, task.key);
      } else if (task.kind === 'guess') {
        const picture = runtime.extra.pictures.get(task.picture);
        const step = chain.stepByKey(state, task.key);
        if (picture) {
          state = chain.markRequested(state, task.key);
          enqueueGuess(runtime, task.key, task.picture, picture);
        } else if (hasRenderPending(runtime, 'g', task.picture)) {
          // 截图还在路上。
        } else if ((step?.renderTries ?? 0) >= chain.MAX_RENDER_RETRIES) {
          // 拿不到这幅画的截图，角色无从作答：按系统代答接上，这一轮不能卡住。
          const auto = chain.submitGuess(state, {
            key: task.key,
            seat: task.seat,
            text: chain.randomWord(state),
            auto: true,
            now: now(),
          });
          if (auto.ok) state = auto.state;
        } else {
          state = chain.markRenderTry(state, task.key);
          const attempt = chain.stepByKey(state, task.key)?.renderTries ?? 1;
          runtime.extra.renderAskedAt.set(renderId('g', task.picture, attempt), now());
        }
      } else if (task.kind === 'finish-draw') {
        // 用户那一棒到点：按画板上现有的内容交，空白也交。
        const result = chain.submitDrawing(state, {
          key: task.key,
          seat: task.seat,
          segments: userSegmentsOf(runtime, task.key),
          now: now(),
        });
        if (result.ok) state = result.state;
      } else {
        const picture = runtime.extra.pictures.get(task.key);
        if (picture) {
          state = chain.setVoteStatus(state, task.voter, task.key, 'calling');
          enqueueVote(runtime, task.key, task.voter, picture);
        } else {
          state = chain.markVoteRender(state, task.voter, task.key);
          if (!hasRenderPending(runtime, 'v', task.key)) {
            const tries = chain.voteStateOf(state, task.voter, task.key)?.tries ?? 1;
            runtime.extra.renderAskedAt.set(renderId('v', task.key, tries), now());
          }
        }
      }
    }
    if (state !== runtime.state)
      await rt.commit(runtime, state, { seat: null, actor: 'system', action: { op: 'schedule' } });
  }

  const rt = createMatchRuntime<chain.ChainState, MatchView, ChainExtra>({
    game: GAME_ID,
    ruleVersion: RULE_VERSION,
    callConcurrency: CALL_CONCURRENCY,
    store: options.store,
    now,
    emit: options.emit,
    async loadExtra(record) {
      const segments = new Map<number, Map<number, StoredSegment>>();
      const drawings = new Map<number, CanvasDocument>();
      for (const asset of await options.store.listGameAssets(record.matchId)) {
        if (asset.kind === 'segment') {
          const step = segments.get(asset.round) ?? new Map<number, StoredSegment>();
          step.set(asset.segment, asset.data as StoredSegment);
          segments.set(asset.round, step);
        } else if (asset.kind === 'drawing')
          drawings.set(asset.round, asset.data as CanvasDocument);
      }
      return { segments, drawings, pictures: new Map(), renderAskedAt: new Map() };
    },
    isFinished: (state) => state.finished,
    eventsOf: (state) => ({ feed: state.feed.length }),
    resultOf: (state) => ({ totals: state.totals, scores: state.scores ?? {} }),
    view,
    schedule,
    onPause(runtime, at) {
      runtime.extra.renderAskedAt.clear();
      return chain.pause(runtime.state, at);
    },
  });

  function callModel(
    runtime: Runtime,
    input: {
      seat: string;
      purpose: ChainPurpose;
      key: number;
      prompt: string;
      schema: Record<string, unknown>;
      image?: string;
      signal: AbortSignal;
    },
  ): Promise<unknown> {
    return callCharacterModel(
      { store: options.store, model: options.model, now, customErrorCode },
      runtime,
      {
        seat: input.seat,
        purpose: input.purpose,
        round: input.key,
        prompt: input.prompt,
        schema: input.schema,
        ...(input.image
          ? { image: { dataUrl: input.image, width: SNAPSHOT_WIDTH, height: SNAPSHOT_HEIGHT } }
          : {}),
        timeoutMs: TIMEOUT[input.purpose],
        signal: input.signal,
      },
    );
  }

  function promptContext(state: chain.ChainState, seatId: string): ChainPromptContext {
    const self = chain.seatOf(state, seatId);
    const names = Object.fromEntries(state.seats.map((seat) => [seat.id, seat.name]));
    return {
      self: self.name,
      others: state.seats.filter((seat) => seat.id !== seatId).map((seat) => seat.name),
      banter: state.banter,
      roundSeconds: chain.roundSecondsOf(state),
      round: Math.min(state.round, state.rounds - 1),
      rounds: state.rounds,
      recentChat: state.feed
        .flatMap((entry) =>
          entry.kind === 'chat' ? [`${names[entry.seat] ?? ''}：${entry.text}`] : [],
        )
        .slice(-RECENT_CHAT_FOR_PROMPT),
    };
  }

  /** 角色说的一句话；投票的点评不走这里，挂在票上等走查时显示。 */
  async function say(runtime: Runtime, seatId: string, text: unknown): Promise<void> {
    if (typeof text !== 'string' || !text.trim() || runtime.status !== 'active') return;
    const result = chain.characterLine(runtime.state, seatId, text, now());
    if (!result.ok) return;
    const value = result.value;
    await options.store
      .addGameChat({
        messageId: randomUUID(),
        matchId: runtime.id,
        round: runtime.state.round,
        seatId,
        content: text.slice(0, 400),
        status:
          value.kind === 'shown'
            ? 'shown'
            : value.reason === 'answer'
              ? 'hidden-answer'
              : value.reason === 'blocked'
                ? 'dropped-blocked'
                : 'dropped-pace',
        now: now(),
      })
      .catch(() => undefined);
    if (result.state !== runtime.state)
      await rt.commit(runtime, result.state, {
        seat: seatId,
        actor: 'character',
        action: { op: 'say' },
      });
  }

  /** 任务结束后回到串行队列写结果；局已暂停或这一棒已不在等结果时丢弃。 */
  function settle(runtime: Runtime, guard: () => boolean, apply: () => Promise<void>) {
    return rt
      .serial(runtime, async () => {
        if (runtime.status !== 'active' || !guard()) return;
        await apply();
        await schedule(runtime);
        rt.publish(runtime);
      })
      .catch((error: unknown) => log(`[game-center] 写入结果失败：${errorCode(error)}`));
  }

  const pending = (runtime: Runtime, key: number) => () => chain.isPending(runtime.state, key);

  function enqueueDraw(runtime: Runtime, key: number) {
    runtime.queue.enqueue({
      priority: PRIORITY.draw,
      run: async (signal) => {
        const state = runtime.state;
        const step = chain.stepByKey(state, key);
        if (!step?.word) return;
        const base = chainDrawPrompt(promptContext(state, step.seat), { word: step.word });
        let drawn: { shapes: CanvasVectorShape[]; say?: string } | undefined;
        let feedback = '';
        for (let attempt = 0; attempt < 2 && !drawn; attempt += 1) {
          try {
            const value = chainDrawOutputSchema.parse(
              await callModel(runtime, {
                seat: step.seat,
                purpose: 'draw',
                key,
                prompt: feedback
                  ? `${base}\n\n上一次的输出不合格：${feedback}\n请修正后重新给出。`
                  : base,
                schema: jsonSchemaOf(chainDrawOutputSchema),
                signal,
              }),
            );
            const strokes = parseStrokes(value.strokes, MAX_FIRST_STROKES);
            drawn = {
              shapes: toCanvasShapes(strokes, `s${key}`),
              ...(value.say ? { say: value.say } : {}),
            };
          } catch (error) {
            if (signal.aborted) return;
            feedback =
              error instanceof InvalidStrokesError ? error.detail : '输出不是要求的 JSON 结构';
            if (error instanceof Error && error.name === 'TimeoutError') break;
          }
        }
        if (signal.aborted) return;
        await settle(runtime, pending(runtime, key), async () => {
          if (!drawn) {
            // 两次都失败：这一棒断棒，这条链下一轮的猜棒由规则层代答接上。
            const broken = chain.breakStep(runtime.state, key, now());
            if (broken.ok)
              await rt.commit(runtime, broken.state, {
                seat: step.seat,
                actor: 'system',
                action: { op: 'break-step', key },
              });
            return;
          }
          const timeline = buildTimeline(
            drawn.shapes,
            firstDurationFor(chain.roundSecondsOf(runtime.state)),
            createRng(runtime.state.rng.seed ^ (key + 1)),
          );
          const segment: StoredSegment = {
            startAt: 0,
            duration: timeline.duration,
            shapes: drawn.shapes,
            timings: timeline.timings,
          };
          await options.store.putGameAsset({
            matchId: runtime.id,
            round: key,
            kind: 'segment',
            segment: 0,
            data: segment,
            now: now(),
          });
          runtime.extra.segments.set(key, new Map([[0, segment]]));
          const applied = chain.submitDrawing(runtime.state, {
            key,
            seat: step.seat,
            segments: [{ index: 0, startAt: 0, duration: timeline.duration }],
            now: now(),
          });
          if (!applied.ok) return;
          await rt.commit(runtime, applied.state, {
            seat: step.seat,
            actor: 'character',
            action: { op: 'draw', key },
          });
          await say(runtime, step.seat, drawn.say);
        });
      },
    });
  }

  function enqueueGuess(runtime: Runtime, key: number, picture: number, image: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.guess,
      run: async (signal) => {
        const state = runtime.state;
        const step = chain.stepByKey(state, key);
        const painter = chain.stepByKey(state, picture);
        if (!step || !painter) return;
        let guessed: { guess: string; say?: string | undefined } | undefined;
        try {
          guessed = chainGuessOutputSchema.parse(
            await callModel(runtime, {
              seat: step.seat,
              purpose: 'guess',
              key,
              prompt: chainGuessPrompt(promptContext(state, step.seat), {
                painter: chain.seatOf(state, painter.seat).name,
              }),
              schema: jsonSchemaOf(chainGuessOutputSchema),
              image,
              signal,
            }),
          );
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(runtime, pending(runtime, key), async () => {
          // 调用失败或返回不可用：按系统代答接上，不重试。
          const text = guessed?.guess?.trim();
          const result = chain.submitGuess(runtime.state, {
            key,
            seat: step.seat,
            text: text || chain.randomWord(runtime.state),
            ...(text ? {} : { auto: true }),
            now: now(),
          });
          if (!result.ok) return;
          await rt.commit(runtime, result.state, {
            seat: step.seat,
            actor: 'character',
            action: { op: 'guess', key },
          });
          await say(runtime, step.seat, guessed?.say);
        });
      },
    });
  }

  function enqueueVote(runtime: Runtime, key: number, voter: string, image: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.vote,
      run: async (signal) => {
        const state = runtime.state;
        const drawing = chain.stepByKey(state, key);
        if (!drawing) return;
        let voted: { like: boolean; say?: string | undefined } | undefined;
        try {
          voted = chainVoteOutputSchema.parse(
            await callModel(runtime, {
              seat: voter,
              purpose: 'vote',
              key,
              prompt: chainVotePrompt(promptContext(state, voter), {
                painter: chain.seatOf(state, drawing.seat).name,
              }),
              schema: jsonSchemaOf(chainVoteOutputSchema),
              image,
              signal,
            }),
          );
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await settle(
          runtime,
          () => chain.voteStateOf(runtime.state, voter, key)?.status === 'calling',
          async () => {
            const next = voted
              ? chain.applyVote(runtime.state, {
                  voter,
                  key,
                  like: voted.like,
                  ...(voted.say ? { say: voted.say.slice(0, 80) } : {}),
                })
              : chain.setVoteStatus(runtime.state, voter, key, 'cancelled');
            await rt.commit(runtime, next, {
              seat: voter,
              actor: 'character',
              action: { op: 'vote', key },
            });
          },
        );
      },
    });
  }

  function enqueueChatReply(runtime: Runtime, seatId: string, text: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.chat,
      run: async (signal) => {
        const state = runtime.state;
        const speaker = chain.seatOf(state, state.userSeat).name;
        let reply: { say?: string | undefined; silent?: boolean | undefined } | undefined;
        try {
          reply = chainChatOutputSchema.parse(
            await callModel(runtime, {
              seat: seatId,
              purpose: 'chat',
              key: Math.min(state.round, state.rounds - 1),
              prompt: chainChatPrompt(promptContext(state, seatId), { speaker, text }),
              schema: jsonSchemaOf(chainChatOutputSchema),
              signal,
            }),
          );
        } catch {
          return;
        }
        if (signal.aborted || !reply || reply.silent || !reply.say) return;
        const line = reply.say;
        await settle(
          runtime,
          () => true,
          async () => {
            await say(runtime, seatId, line);
          },
        );
      },
    });
  }

  // ---------- 动作 ----------

  function requireActive(runtime: Runtime) {
    if (runtime.status !== 'active') throw new GameCenterError('game-not-active');
  }

  async function systemTick(runtime: Runtime) {
    const next = chain.tick(runtime.state, now());
    if (next !== runtime.state)
      await rt.commit(runtime, next, { seat: null, actor: 'system', action: { op: 'tick' } });
  }

  async function handleSnapshot(runtime: Runtime, requestId: string, image: string) {
    requireActive(runtime);
    // 旧一次尝试晚到的截图不在等待表里，直接丢掉。
    if (!runtime.extra.renderAskedAt.has(requestId)) return;
    const parsed = parseRenderId(requestId);
    if (!parsed) return;
    runtime.extra.renderAskedAt.delete(requestId);
    runtime.extra.pictures.set(parsed.key, image);
    if (parsed.prefix === 'v') {
      // 拿到图了：等这幅画的票全部退回等待，由 schedule 发起调用。
      let state = runtime.state;
      for (const voter of Object.keys(state.votes))
        if (chain.voteStateOf(state, voter, parsed.key)?.status === 'snapshot')
          state = chain.setVoteStatus(state, voter, parsed.key, 'waiting');
      if (state !== runtime.state)
        await rt.commit(runtime, state, {
          seat: null,
          actor: 'system',
          action: { op: 'snapshot', requestId },
        });
    }
  }

  async function userChat(runtime: Runtime, text: string, clientActionId: string) {
    requireActive(runtime);
    const result = chain.userChat(runtime.state, text, now());
    if (!result.ok) throw new GameCenterError('game-rule');
    let next = result.state;
    const characters = next.seats
      .filter((seat) => seat.kind === 'character')
      .map((seat) => ({ seat: seat.id, name: seat.name }));
    const replier =
      next.banter > 0 && next.userReplies < USER_REPLY_LIMIT
        ? pickReplier({ text, characters, pacing: next.pacing })
        : undefined;
    if (replier) next = chain.countUserReply(next);
    const round = next.round;
    const outcome = await rt.commit(
      runtime,
      next,
      { seat: next.userSeat, actor: 'user', action: { op: 'chat' } },
      clientActionId,
    );
    if (outcome !== 'ok') return;
    await options.store
      .addGameChat({
        messageId: randomUUID(),
        matchId: runtime.id,
        round,
        seatId: next.userSeat,
        content: text,
        status: 'shown',
        now: now(),
      })
      .catch(() => undefined);
    if (replier) enqueueChatReply(runtime, replier, text);
  }

  async function createMatch(input: ChainMatchInput): Promise<MatchView> {
    const state = chain.createChainMatch({
      seed: input.seed,
      banter: input.banter,
      ...(input.roundSeconds ? { roundSeconds: input.roundSeconds } : {}),
      ...(input.wordPool ? { wordPool: input.wordPool } : {}),
      seats: input.seats,
      now: now(),
    });
    const id = randomUUID().replaceAll('-', '');
    await options.store.createGameMatch({
      matchId: id,
      game: GAME_ID,
      ruleVersion: RULE_VERSION,
      options: {
        mode: 'chain',
        banter: input.banter,
        roundSeconds: chain.roundSecondsOf(state),
        ...(input.wordBankId ? { wordBankId: input.wordBankId } : {}),
        modelLabel: input.modelLabel,
        seatModels: input.seatModels,
      },
      state,
      seats: input.seats.map((seat, position) => {
        const character = seat.characterId ? input.characterRevisions[seat.characterId] : undefined;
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

  /** 用户在这一轮要交的那一棒；不是这一棒时报规则错误。 */
  function userKey(runtime: Runtime, key: number): number {
    const step = chain.userStep(runtime.state);
    if (!step || chain.keyOf(runtime.state, step) !== key) throw new GameCenterError('game-rule');
    return key;
  }

  /** 接龙局的请求。match-service 按模式路由到这里。 */
  async function request(input: DrawGuessRequest & { matchId: string }): Promise<MatchView> {
    switch (input.op) {
      case 'get-match':
        return view(await rt.load(input.matchId));
      case 'pause':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status === 'active') await rt.pauseOne(runtime);
        });
      case 'resume':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status !== 'paused') return;
          await rt.commit(
            runtime,
            chain.resume(runtime.state, now()),
            { seat: null, actor: 'user', action: { op: 'resume' } },
            null,
            'active',
          );
        });
      case 'abandon':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status !== 'active' && runtime.status !== 'paused') return;
          runtime.queue.abortAll();
          // 走查途中放弃：先按当前已收到的票结算，别让打完的链一分没有。
          let next = chain.pause(runtime.state, now());
          if (next.phase === 'reveal') {
            const settled = chain.skipReveal(next, now());
            if (settled.ok) next = settled.state;
          }
          await rt.commit(
            runtime,
            next,
            { seat: null, actor: 'user', action: { op: 'abandon' } },
            null,
            'abandoned',
          );
        });
      case 'tick':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status === 'active') await systemTick(runtime);
        });
      case 'choose-word':
        return rt.act(
          input.matchId,
          async (runtime) => {
            requireActive(runtime);
            const result = chain.chooseOrigin(runtime.state, input.choice, now());
            if (!result.ok) throw new GameCenterError('game-rule');
            await rt.commit(
              runtime,
              result.state,
              {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'choose-word', choice: input.choice },
              },
              input.clientActionId,
            );
          },
          input.clientActionId,
        );
      case 'guess':
        return rt.act(
          input.matchId,
          async (runtime) => {
            requireActive(runtime);
            const step = chain.userStep(runtime.state);
            if (!step) throw new GameCenterError('game-rule');
            const key = chain.keyOf(runtime.state, step);
            const result = chain.submitGuess(runtime.state, {
              key,
              seat: runtime.state.userSeat,
              text: input.text,
              now: now(),
            });
            if (result.ok === false) throw new GameCenterError('game-rule');
            await rt.commit(
              runtime,
              result.state,
              { seat: runtime.state.userSeat, actor: 'user', action: { op: 'guess', key } },
              input.clientActionId,
            );
          },
          input.clientActionId,
        );
      case 'submit-drawing':
        return rt.act(
          input.matchId,
          async (runtime) => {
            requireActive(runtime);
            const key = userKey(runtime, input.step);
            const result = chain.submitDrawing(runtime.state, {
              key,
              seat: runtime.state.userSeat,
              segments: userSegmentsOf(runtime, key),
              now: now(),
            });
            if (!result.ok) throw new GameCenterError('game-rule');
            await rt.commit(
              runtime,
              result.state,
              {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'submit-drawing', key },
              },
              input.clientActionId,
            );
          },
          input.clientActionId,
        );
      case 'turn-shown':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status !== 'active') return;
          const step = chain.userStep(runtime.state);
          if (!step || chain.keyOf(runtime.state, step) !== input.step) return;
          const next = chain.markShown(runtime.state, now());
          if (next !== runtime.state)
            await rt.commit(runtime, next, {
              seat: runtime.state.userSeat,
              actor: 'user',
              action: { op: 'turn-shown', key: input.step },
            });
        });
      case 'vote':
        return rt.act(
          input.matchId,
          async (runtime) => {
            requireActive(runtime);
            const result = chain.userVote(runtime.state, input.step);
            if (!result.ok) throw new GameCenterError('game-rule');
            if (result.state === runtime.state) return;
            await rt.commit(
              runtime,
              result.state,
              {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'vote', key: input.step },
              },
              input.clientActionId,
            );
          },
          input.clientActionId,
        );
      case 'reveal-step':
        return rt.act(input.matchId, async (runtime) => {
          requireActive(runtime);
          const result = chain.advanceReveal(runtime.state, input.at, now());
          if (!result.ok || result.state === runtime.state) return;
          await rt.commit(runtime, result.state, {
            seat: runtime.state.userSeat,
            actor: 'user',
            action: { op: 'reveal-step', at: input.at },
          });
        });
      case 'chat':
        return rt.act(
          input.matchId,
          (runtime) => userChat(runtime, input.text, input.clientActionId),
          input.clientActionId,
        );
      case 'set-banter':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status !== 'active' && runtime.status !== 'paused') return;
          await rt.commit(runtime, chain.setBanter(runtime.state, input.banter as BanterLevel), {
            seat: runtime.state.userSeat,
            actor: 'user',
            action: { op: 'set-banter', banter: input.banter },
          });
        });
      case 'save-drawing': {
        const runtime = await rt.load(input.matchId);
        await rt.serial(runtime, async () => {
          const { state } = runtime;
          const step = chain.userStep(state);
          if (
            state.finished ||
            state.phase !== 'rounds' ||
            !step ||
            step.done ||
            step.kind !== 'draw' ||
            chain.keyOf(state, step) !== input.round
          )
            return;
          await options.store.putGameAsset({
            matchId: runtime.id,
            round: input.round,
            kind: 'drawing',
            segment: 0,
            data: input.document,
            now: now(),
          });
          runtime.extra.drawings.set(input.round, input.document);
        });
        return view(runtime);
      }
      case 'snapshot':
        return rt.act(input.matchId, (runtime) =>
          handleSnapshot(runtime, input.requestId, input.image),
        );
      default:
        throw new GameCenterError('game-invalid-request');
    }
  }

  return {
    request,
    createMatch,
    summary,
    load: rt.load,
    deleteMatch: rt.deleteMatch,
    recover: rt.recover,
    pauseAll: rt.pauseAll,
    close: rt.close,
  };
}

export type DrawGuessChainService = ReturnType<typeof createDrawGuessChainService>;
