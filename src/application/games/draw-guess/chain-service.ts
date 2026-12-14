import { randomUUID } from 'node:crypto';
import type { CanvasDocument, CanvasVectorShape } from '@limea/plugin-api/canvas';
import type { GameMatchRecord, GameStore } from '../../ports/game-store.ts';
import {
  SNAPSHOT_HEIGHT,
  SNAPSHOT_WIDTH,
  type DrawGuessRequest,
} from '../../../shared/contracts/game-center.ts';
import type {
  ChainRenderRequest,
  ChainStepView,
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
  chainChatPrompt,
  chainChatOutputSchema,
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
 * 接龙模式的调度：作画、看画猜词、投票的排队与落库。
 * 经典模式和接龙各自有一套运行时回调，互不干扰；对局按 options.mode 路由到这里。
 */

const GAME_ID = 'draw-guess' as const;
const RULE_VERSION = 1;
const CALL_CONCURRENCY = 2;
const SNAPSHOT_WAIT_MS = 8_000;
/** 离屏取图失败到这个次数后，猜的一棒直接按系统代答处理。 */
const MAX_PICTURE_RETRIES = 3;
const TIMEOUT = { draw: 120_000, guess: 40_000, vote: 20_000, chat: 20_000 } as const;
type ChainPurpose = keyof typeof TIMEOUT;
/** 投票排在最后，并且不设排队上限：一局最多二十多次，不能因为排队久就被丢掉。 */
const PRIORITY = { draw: 0, guess: 2, chat: 4, vote: 5 } as const;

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
  /** 棒次 → 段号 → 角色画的时间线。 */
  segments: Map<number, Map<number, StoredSegment>>;
  /** 棒次 → 用户画的画布文档。 */
  drawings: Map<number, CanvasDocument>;
  /** 棒次 → 这一幅画的离屏截图（PNG data URL），只活在内存里。 */
  pictures: Map<number, string>;
  /** 请求编号 → 发出时间。 */
  renderAskedAt: Map<string, number>;
  /** 棒次 → 离屏取图失败次数（猜棒用）。 */
  pictureRetries: Map<number, number>;
}

type Runtime = MatchRuntime<chain.ChainState, ChainExtra>;

export interface ChainMatchInput {
  seats: SeatState[];
  seatModels: Record<string, SeatModelAssignment>;
  modelLabel: string;
  banter: BanterLevel;
  laps: 1 | 2;
  roundSeconds?: number;
  wordBankId?: string;
  wordPool?: readonly Word[];
  characterRevisions: Record<string, { characterId: string; revision: number }>;
  seed: number;
}

const customErrorCode = (error: unknown): string | undefined =>
  error instanceof InvalidStrokesError ? 'invalid-strokes' : undefined;

export function createDrawGuessChainService(options: ChainServiceOptions) {
  const { now, log } = options;
  const errorCode = (error: unknown) => formatModelErrorCode(error, customErrorCode);

  // ---------- 视图 ----------

  function segmentsOf(runtime: Runtime, step: number): DrawingSegment[] {
    const stored = runtime.extra.segments.get(step);
    if (stored)
      return [...stored.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, segment]) => ({ index, ...segment }));
    const drawing = runtime.extra.drawings.get(step);
    if (drawing)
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
      const step = Number(requestId.split(':')[1]);
      if (!Number.isInteger(step)) return [];
      const segments = segmentsOf(runtime, step);
      return segments.length > 0 ? [{ requestId, step, segments }] : [];
    });
  }

  function chainView(runtime: Runtime): ChainView {
    const { state } = runtime;
    const revealing = state.phase === 'reveal' || state.phase === 'done';
    const step = chain.currentStep(state);
    const mine = step?.seat === state.userSeat && state.phase === 'chain';
    const previous = step ? state.steps[step.index - 1] : undefined;
    const steps: ChainStepView[] = state.steps.map((item) => {
      const base: ChainStepView = {
        index: item.index,
        seat: item.seat,
        kind: item.kind,
        done: Boolean(item.done),
      };
      // 走查放到这一棒之后，才把词、画和票下发给界面。
      if (!revealing || state.revealAt < item.index + 2) return base;
      return {
        ...base,
        ...(item.auto ? { auto: true } : {}),
        ...(item.broken ? { broken: true } : {}),
        ...(item.word ? { word: item.word } : {}),
        ...(item.kind === 'draw' && !item.broken
          ? { segments: segmentsOf(runtime, item.index) }
          : {}),
        ...(item.kind === 'draw' && !item.broken
          ? { likes: chain.likesOf(state, item.index) }
          : {}),
        ...(item.kind === 'guess' ? { caught: chain.caughtAt(state, item.index) } : {}),
      };
    });
    const finished = state.phase === 'done';
    const best = chain.bestDrawing(state);
    return {
      laps: state.laps,
      phase: state.phase,
      current: state.current,
      stepCount: state.steps.length,
      steps,
      mine: Boolean(mine),
      ...(mine && step?.kind === 'draw' && step.word ? { myWord: step.word } : {}),
      ...(mine && step?.kind === 'guess' && previous && !previous.broken
        ? { myPicture: segmentsOf(runtime, previous.index) }
        : {}),
      ...(mine && step?.kind === 'guess' && previous?.broken ? { brokenBefore: true } : {}),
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
      ...(mine && step?.kind === 'guess' && !step.shown ? { awaitingShown: true } : {}),
      revealAt: state.revealAt,
      revealCount: chain.revealCount(state),
      ...(revealing && state.revealAt >= 1 && state.origin ? { origin: state.origin.answer } : {}),
      ...(finished || state.revealAt >= chain.revealCount(state)
        ? {
            ...(state.steps.at(-1)?.word ? { ending: state.steps.at(-1)!.word } : {}),
            complete: chain.isComplete(state),
            ...(best !== undefined ? { bestDrawing: best } : {}),
          }
        : {}),
      myVotes: Object.entries(state.votes[state.userSeat] ?? {}).flatMap(([key, item]) =>
        item.status === 'like' ? [Number(key)] : [],
      ),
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
        state.phase === 'chain' &&
        Boolean(chain.currentStep(state)?.requested),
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
      roundIndex: Math.min(state.current, state.steps.length),
      roundCount: state.steps.length,
    };
  }

  // ---------- 调度 ----------

  function askRender(runtime: Runtime, step: number, prefix: 'g' | 'v'): void {
    const requestId = `${prefix}:${step}`;
    if (runtime.extra.renderAskedAt.has(requestId)) return;
    runtime.extra.renderAskedAt.set(requestId, now());
  }

  /** 状态变化后：过期的取图请求、发起作画、猜词和投票。 */
  async function schedule(runtime: Runtime): Promise<void> {
    if (runtime.status !== 'active' || runtime.state.finished) return;
    let state = runtime.state;
    for (const [requestId, askedAt] of runtime.extra.renderAskedAt) {
      if (now() - askedAt < SNAPSHOT_WAIT_MS) continue;
      runtime.extra.renderAskedAt.delete(requestId);
      const [prefix, stepText] = requestId.split(':');
      const step = Number(stepText);
      if (prefix === 'v')
        for (const [voter, entries] of Object.entries(state.votes))
          if (entries[String(step)]?.status === 'snapshot')
            state = chain.retryVoteRender(state, voter, step);
      if (prefix === 'g')
        runtime.extra.pictureRetries.set(step, (runtime.extra.pictureRetries.get(step) ?? 0) + 1);
    }
    for (const task of chain.dueTasks(state, now())) {
      if (task.kind === 'draw') {
        state = chain.markRequested(state, task.step);
        enqueueDraw(runtime, task.step);
      } else if (task.kind === 'guess') {
        const picture = runtime.extra.pictures.get(task.picture);
        if (picture) {
          state = chain.markRequested(state, task.step);
          enqueueGuess(runtime, task.step, task.picture, picture);
        } else if ((runtime.extra.pictureRetries.get(task.picture) ?? 0) >= MAX_PICTURE_RETRIES) {
          // 拿不到这幅画的截图，角色无从作答：按系统代答接上，链不能卡住。
          const auto = chain.submitGuess(state, {
            step: task.step,
            seat: task.seat,
            text: chain.randomWord(state),
            auto: true,
            now: now(),
          });
          if (auto.ok) state = auto.state;
        } else askRender(runtime, task.picture, 'g');
      } else if (task.kind === 'finish-draw') {
        // 用户那一棒到点：按画板上现有的内容交，空白也交。
        const result = chain.submitDrawing(state, {
          step: task.step,
          seat: task.seat,
          segments: storedSegmentsOf(runtime, task.step),
          now: now(),
        });
        if (result.ok) state = result.state;
      } else {
        const picture = runtime.extra.pictures.get(task.step);
        if (picture) {
          state = chain.setVoteStatus(state, task.voter, task.step, 'calling');
          enqueueVote(runtime, task.step, task.voter, picture);
        } else {
          state = chain.setVoteStatus(state, task.voter, task.step, 'snapshot');
          askRender(runtime, task.step, 'v');
        }
      }
    }
    if (state !== runtime.state)
      await rt.commit(runtime, state, { seat: null, actor: 'system', action: { op: 'schedule' } });
  }

  /** 用户那一棒的画：画布文档当作一段静态时间线。 */
  function storedSegmentsOf(runtime: Runtime, step: number): SegmentMeta[] {
    const segments = segmentsOf(runtime, step);
    return segments.map((segment) => ({
      index: segment.index,
      startAt: segment.startAt,
      duration: segment.duration,
    }));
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
      return {
        segments,
        drawings,
        pictures: new Map(),
        renderAskedAt: new Map(),
        pictureRetries: new Map(),
      };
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
      step: number;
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
        round: input.step,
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
      step: Math.min(state.current, state.steps.length - 1),
      stepCount: state.steps.length,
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
        round: runtime.state.current,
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

  /** 任务结束后回到串行队列写结果；局已暂停或局面已变时丢弃。 */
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

  const atStep = (runtime: Runtime, step: number) => () =>
    runtime.state.phase === 'chain' &&
    runtime.state.current === step &&
    !runtime.state.steps[step]?.done;

  function enqueueDraw(runtime: Runtime, step: number) {
    runtime.queue.enqueue({
      priority: PRIORITY.draw,
      run: async (signal) => {
        const state = runtime.state;
        const item = state.steps[step];
        if (!item?.word) return;
        const base = chainDrawPrompt(promptContext(state, item.seat), { word: item.word });
        let drawn: { shapes: CanvasVectorShape[]; say?: string } | undefined;
        let feedback = '';
        for (let attempt = 0; attempt < 2 && !drawn; attempt += 1) {
          try {
            const value = chainDrawOutputSchema.parse(
              await callModel(runtime, {
                seat: item.seat,
                purpose: 'draw',
                step,
                prompt: feedback
                  ? `${base}\n\n上一次的输出不合格：${feedback}\n请修正后重新给出。`
                  : base,
                schema: jsonSchemaOf(chainDrawOutputSchema),
                signal,
              }),
            );
            const strokes = parseStrokes(value.strokes, MAX_FIRST_STROKES);
            drawn = {
              shapes: toCanvasShapes(strokes, `s${step}`),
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
        await settle(runtime, atStep(runtime, step), async () => {
          if (!drawn) {
            // 两次都失败：这一棒断棒，下一棒由规则层代答接上。
            const broken = chain.breakStep(runtime.state, step, now());
            if (broken.ok)
              await rt.commit(runtime, broken.state, {
                seat: item.seat,
                actor: 'system',
                action: { op: 'break-step', step },
              });
            return;
          }
          const timeline = buildTimeline(
            drawn.shapes,
            firstDurationFor(chain.roundSecondsOf(runtime.state)),
            createRng(runtime.state.rng.seed ^ (step + 1)),
          );
          const segment: StoredSegment = {
            startAt: 0,
            duration: timeline.duration,
            shapes: drawn.shapes,
            timings: timeline.timings,
          };
          await options.store.putGameAsset({
            matchId: runtime.id,
            round: step,
            kind: 'segment',
            segment: 0,
            data: segment,
            now: now(),
          });
          runtime.extra.segments.set(step, new Map([[0, segment]]));
          const applied = chain.submitDrawing(runtime.state, {
            step,
            seat: item.seat,
            segments: [{ index: 0, startAt: 0, duration: timeline.duration }],
            now: now(),
          });
          if (!applied.ok) return;
          await rt.commit(runtime, applied.state, {
            seat: item.seat,
            actor: 'character',
            action: { op: 'draw', step },
          });
          await say(runtime, item.seat, drawn.say);
        });
      },
    });
  }

  function enqueueGuess(runtime: Runtime, step: number, picture: number, image: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.guess,
      run: async (signal) => {
        const state = runtime.state;
        const item = state.steps[step];
        const painter = state.steps[picture];
        if (!item || !painter) return;
        let guessed: { guess: string; say?: string | undefined } | undefined;
        try {
          guessed = chainGuessOutputSchema.parse(
            await callModel(runtime, {
              seat: item.seat,
              purpose: 'guess',
              step,
              prompt: chainGuessPrompt(promptContext(state, item.seat), {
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
        await settle(runtime, atStep(runtime, step), async () => {
          // 调用失败或返回不可用：按系统代答接上，不重试。
          const text = guessed?.guess?.trim();
          const auto = !text;
          const result = chain.submitGuess(runtime.state, {
            step,
            seat: item.seat,
            text: text || chain.randomWord(runtime.state),
            ...(auto ? { auto: true } : {}),
            now: now(),
          });
          if (!result.ok) return;
          await rt.commit(runtime, result.state, {
            seat: item.seat,
            actor: 'character',
            action: { op: 'guess', step },
          });
          await say(runtime, item.seat, guessed?.say);
        });
      },
    });
  }

  function enqueueVote(runtime: Runtime, step: number, voter: string, image: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.vote,
      run: async (signal) => {
        const state = runtime.state;
        const drawing = state.steps[step];
        if (!drawing) return;
        let voted: { like: boolean; say?: string | undefined } | undefined;
        try {
          voted = chainVoteOutputSchema.parse(
            await callModel(runtime, {
              seat: voter,
              purpose: 'vote',
              step,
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
          () => chain.voteStateOf(runtime.state, voter, step)?.status === 'calling',
          async () => {
            const next = voted
              ? chain.applyVote(runtime.state, {
                  voter,
                  step,
                  like: voted.like,
                  ...(voted.say ? { say: voted.say.slice(0, 80) } : {}),
                })
              : chain.setVoteStatus(runtime.state, voter, step, 'cancelled');
            await rt.commit(runtime, next, {
              seat: voter,
              actor: 'character',
              action: { op: 'vote', step },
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
        let reply: unknown;
        try {
          reply = chainChatOutputSchema.parse(
            await callModel(runtime, {
              seat: seatId,
              purpose: 'chat',
              step: state.current,
              prompt: chainChatPrompt(promptContext(state, seatId), { speaker, text }),
              schema: jsonSchemaOf(chainChatOutputSchema),
              signal,
            }),
          );
        } catch {
          return;
        }
        if (signal.aborted) return;
        const value = reply as { say?: string; silent?: boolean };
        if (value.silent || !value.say) return;
        await settle(
          runtime,
          () => true,
          async () => {
            await say(runtime, seatId, value.say);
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
    if (!runtime.extra.renderAskedAt.has(requestId)) return;
    const step = Number(requestId.split(':')[1]);
    if (!Number.isInteger(step)) return;
    runtime.extra.renderAskedAt.delete(requestId);
    runtime.extra.pictures.set(step, image);
    runtime.extra.pictureRetries.delete(step);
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
    const step = next.current;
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
        round: step,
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
      laps: input.laps,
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
        drawsEach: input.laps,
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
            const result = chain.chooseOrigin(
              runtime.state,
              runtime.state.userSeat,
              input.choice,
              now(),
            );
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
            const step = runtime.state.current;
            const result = chain.submitGuess(runtime.state, {
              step,
              seat: runtime.state.userSeat,
              text: input.text,
              now: now(),
            });
            if (result.ok === false) {
              if (result.error === 'timeout') await systemTick(runtime);
              throw new GameCenterError('game-rule');
            }
            await rt.commit(
              runtime,
              result.state,
              { seat: runtime.state.userSeat, actor: 'user', action: { op: 'guess', step } },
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
            const result = chain.submitDrawing(runtime.state, {
              step: input.step,
              seat: runtime.state.userSeat,
              segments: storedSegmentsOf(runtime, input.step),
              now: now(),
            });
            if (!result.ok) throw new GameCenterError('game-rule');
            await rt.commit(
              runtime,
              result.state,
              {
                seat: runtime.state.userSeat,
                actor: 'user',
                action: { op: 'submit-drawing', step: input.step },
              },
              input.clientActionId,
            );
          },
          input.clientActionId,
        );
      case 'turn-shown':
        return rt.act(input.matchId, async (runtime) => {
          if (runtime.status !== 'active') return;
          const next = chain.markShown(runtime.state, input.step, now());
          if (next !== runtime.state)
            await rt.commit(runtime, next, {
              seat: runtime.state.userSeat,
              actor: 'user',
              action: { op: 'turn-shown', step: input.step },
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
                action: { op: 'vote', step: input.step },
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
          const step = state.steps[input.round];
          if (state.finished || state.current !== input.round || step?.seat !== state.userSeat)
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
