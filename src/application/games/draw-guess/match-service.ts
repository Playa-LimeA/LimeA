import { randomUUID } from 'node:crypto';
import type { CanvasDocument, CanvasVectorShape } from '@limea/plugin-api/canvas';
import type { GameStore, GameMatchRecord, GameModelPurpose } from '../../ports/game-store.ts';
import {
  SNAPSHOT_HEIGHT,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_WIDTH,
  type GameCenterErrorCode,
  type GameCenterRequest,
  type GameCenterResponse,
  type GameCharacterOption,
  type GameModelInfo,
  type GameModelSelection,
} from '../../../shared/contracts/game-center.ts';
import { ROUND_SECONDS } from '../../../shared/games/draw-guess/scoring.ts';
import type {
  BanterLevel,
  DrawingSegment,
  GalleryEntry,
  MatchSummary,
  MatchView,
  RoundView,
  StrokeTiming,
} from '../../../shared/games/draw-guess/view.ts';
import { CallQueue } from '../kernel/call-queue.ts';
import { createRng } from '../kernel/rng.ts';
import {
  chatOutputSchema,
  chatPrompt,
  drawOutputSchema,
  drawPrompt,
  extraOutputSchema,
  extraPrompt,
  guessOutputSchema,
  guessPrompt,
  InvalidStrokesError,
  jsonSchemaOf,
  parseStrokes,
  remarkOutputSchema,
  remarkPrompt,
  type PromptContext,
} from './ai-prompts.ts';
import { MAX_EXTRA_STROKES, MAX_FIRST_STROKES, toCanvasShapes } from './ai-strokes.ts';
import { pickReplier, RECENT_CHAT_FOR_PROMPT, USER_REPLY_LIMIT } from './chat.ts';
import * as rules from './rules.ts';
import { buildTimeline, EXTRA_DURATION, FIRST_DURATION } from './timeline.ts';

export const GAME_ID = 'draw-guess' as const;
const RULE_VERSION = 1;
const CALL_CONCURRENCY = 2;
const LOOK_QUEUE_MS = 8_000;
const SNAPSHOT_WAIT_MS = 8_000;
/**
 * 作画等模型时不计时，可以多等；看图按收到回答的时间计分，慢了只是少拿分。
 * 推理型模型输出一整幅画常要 30 秒以上，原先的 45 秒容易超时。
 */
const TIMEOUT = {
  draw: 120_000,
  extra: 30_000,
  look: 40_000,
  chat: 20_000,
  remark: 12_000,
} as const;
const PRIORITY = { draw: 0, extra: 1, look: 2, remark: 3, chat: 4 } as const;
const SEAT_COLORS = ['#ffb547', '#4fd1c5', '#9f8cff', '#7cc96b', '#ff8a5c'];
const USER_COLOR = '#ff5d8f';

export class GameCenterError extends Error {
  readonly code: GameCenterErrorCode;
  constructor(code: GameCenterErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface GameCharacterPersona {
  characterId: string;
  revision: number;
  name: string;
}

/** 角色库的只读视图。 */
export interface GameCharacterSource {
  list(): Promise<(GameCharacterOption & { revision: number })[]>;
}

/** 模型调用出口：用当前模型、以角色设定为系统提示发起一次结构化调用。 */
export interface GameModelGateway {
  /** 不传 selection 时描述当前聊天模型。 */
  describe(selection?: GameModelSelection): Promise<GameModelInfo | null>;
  request(input: {
    character: GameCharacterPersona;
    /** 开局时为这个座位固定的档案和模型；没有时用当前聊天模型。 */
    selection?: GameModelSelection;
    prompt: string;
    outputSchema: Record<string, unknown>;
    image?: { dataUrl: string; width: number; height: number };
    timeoutMs: number;
    signal: AbortSignal;
  }): Promise<{ value: unknown; usage?: unknown }>;
}

export interface DrawGuessServiceOptions {
  store: GameStore;
  characters: GameCharacterSource;
  model: GameModelGateway;
  emit: (view: MatchView) => void;
  now?: () => number;
  random?: () => number;
  /** 诊断日志；不含用户内容。 */
  log?: (message: string) => void;
}

interface StoredSegment {
  startAt: number;
  duration: number;
  shapes: CanvasVectorShape[];
  timings: StrokeTiming[];
}

interface Runtime {
  id: string;
  record: GameMatchRecord;
  state: rules.MatchState;
  status: MatchView['status'];
  modelLabel: string;
  seatModels: Record<string, { selection?: GameModelSelection; label: string }>;
  segments: Map<number, Map<number, StoredSegment>>;
  drawings: Map<number, CanvasDocument>;
  queue: CallQueue;
  snapshotsAskedAt: Map<string, number>;
  chain: Promise<unknown>;
  modelCalls: number;
}

type Change = { seat: string | null; actor: 'user' | 'character' | 'system'; action: unknown };

export function createDrawGuessService(options: DrawGuessServiceOptions) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const runtimes = new Map<string, Runtime>();
  const log = options.log ?? (() => undefined);

  // ---------- 载入与提交 ----------

  async function load(id: string): Promise<Runtime> {
    const cached = runtimes.get(id);
    if (cached) return cached;
    const record = await options.store.getGameMatch(id);
    if (!record || record.game !== GAME_ID) throw new GameCenterError('game-not-found');
    const segments = new Map<number, Map<number, StoredSegment>>();
    const drawings = new Map<number, CanvasDocument>();
    for (const asset of await options.store.listGameAssets(id)) {
      if (asset.kind === 'segment') {
        const round = segments.get(asset.round) ?? new Map<number, StoredSegment>();
        round.set(asset.segment, asset.data as StoredSegment);
        segments.set(asset.round, round);
      } else if (asset.kind === 'drawing') drawings.set(asset.round, asset.data as CanvasDocument);
    }
    const runtime: Runtime = {
      id,
      record,
      state: record.state as rules.MatchState,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      modelLabel: (record.options as { modelLabel?: string } | null)?.modelLabel ?? '',
      seatModels:
        (record.options as { seatModels?: Runtime['seatModels'] } | null)?.seatModels ?? {},
      segments,
      drawings,
      queue: new CallQueue(CALL_CONCURRENCY, now),
      snapshotsAskedAt: new Map(),
      chain: Promise.resolve(),
      modelCalls: record.modelCalls,
    };
    runtimes.set(id, runtime);
    return runtime;
  }

  /** 同一局的操作逐个执行，避免序号冲突。 */
  function serial<T>(runtime: Runtime, task: () => Promise<T>): Promise<T> {
    const next = runtime.chain.then(task, task);
    runtime.chain = next.catch(() => undefined);
    return next;
  }

  async function commit(
    runtime: Runtime,
    next: rules.MatchState,
    change: Change,
    clientActionId: string | null = null,
    status: MatchView['status'] = runtime.status,
  ): Promise<'ok' | 'duplicate'> {
    const finalStatus = next.finished && status === 'active' ? 'finished' : status;
    const result = await options.store.commitGameAction({
      matchId: runtime.id,
      expectedSequence: runtime.record.sequence,
      seatId: change.seat,
      actor: change.actor,
      action: change.action,
      events: { feed: next.finished ? 0 : next.round.feed.length },
      clientActionId,
      state: next,
      status: finalStatus,
      ...(next.finished ? { result: { totals: next.totals } } : {}),
      now: now(),
    });
    if (result.ok === false) {
      if (result.reason === 'duplicate') return 'duplicate';
      runtimes.delete(runtime.id);
      throw new GameCenterError(result.reason === 'missing' ? 'game-not-found' : 'game-conflict');
    }
    runtime.record = { ...runtime.record, sequence: result.sequence };
    runtime.state = next;
    runtime.status = finalStatus;
    if (finalStatus !== 'active') runtime.queue.abortAll();
    return 'ok';
  }

  function publish(runtime: Runtime) {
    options.emit(view(runtime));
  }

  // ---------- 视图 ----------

  function segmentsOf(runtime: Runtime, round: number): DrawingSegment[] {
    const stored = runtime.segments.get(round);
    if (stored)
      return [...stored.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, segment]) => ({ index, ...segment }));
    const drawing = runtime.drawings.get(round);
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

  function snapshotRequests(state: rules.MatchState): string[] {
    if (state.finished) return [];
    const round = state.round;
    const ids: string[] = [];
    for (const [seat, looks] of Object.entries(round.looks))
      looks.forEach((look, index) => {
        if (look.status === 'snapshot') ids.push(`${round.index}:look:${seat}:${index}`);
      });
    for (const [attempt, status] of Object.entries(round.extras))
      if (status === 'snapshot') ids.push(`${round.index}:extra:${attempt}`);
    return ids;
  }

  function roundView(runtime: Runtime): RoundView | null {
    const { state } = runtime;
    if (state.finished) return null;
    const round = state.round;
    const userPaints = round.painter === state.userSeat;
    const revealed = round.phase === 'reveal';
    const spent = rules.elapsed(round.clock, now());
    return {
      index: round.index,
      count: state.painters.length,
      painter: round.painter,
      phase: round.phase,
      ...(userPaints && round.phase === 'choosing'
        ? {
            choices: round.choices.map((word) => ({
              answer: word.answer,
              category: word.category,
            })),
          }
        : {}),
      ...((userPaints || revealed) && round.word ? { answer: round.word.answer } : {}),
      hint: round.word
        ? {
            length: [...round.word.answer].length,
            category: round.word.category,
            revealed: rules.revealedHint(round, round.phase === 'drawing' ? spent : 0),
          }
        : null,
      elapsed: Math.round(spent * 1000) / 1000,
      limit: rules.limitOf(state),
      guessers: round.guessers,
      segments: userPaints && !revealed ? [] : segmentsOf(runtime, round.index),
      feed: round.feed,
      ...(round.scores ? { scores: round.scores } : {}),
      ...(round.skipped ? { skipped: true } : {}),
      ...(round.remark ? { remark: round.remark } : {}),
    };
  }

  function view(runtime: Runtime): MatchView {
    const { state } = runtime;
    const round = state.round;
    const gallery: GalleryEntry[] | undefined = state.finished
      ? state.history.map((entry) => ({
          round: entry.round,
          painter: entry.painter,
          answer: entry.answer,
          skipped: entry.skipped,
          segments: segmentsOf(runtime, entry.round),
        }))
      : undefined;
    return {
      id: runtime.id,
      sequence: runtime.record.sequence,
      status: runtime.status,
      banter: state.banter,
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
      round: roundView(runtime),
      ...(gallery ? { gallery } : {}),
      modelCalls: runtime.modelCalls,
      snapshotRequests: runtime.status === 'active' ? snapshotRequests(state) : [],
      thinking:
        runtime.status === 'active' &&
        !state.finished &&
        round.phase === 'choosing' &&
        round.drawRequested &&
        round.painter !== state.userSeat,
    };
  }

  function summary(record: GameMatchRecord): MatchSummary {
    const state = record.state as rules.MatchState;
    return {
      id: record.matchId,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seatNames: record.seats.map((seat) => seat.displayName),
      roundIndex: state.finished ? state.painters.length : state.round.index,
      roundCount: state.painters.length,
    };
  }

  // ---------- 调度 ----------

  /** 状态变化后：过期补笔和截图请求、请求新截图、发起作画和揭晓感想。 */
  async function schedule(runtime: Runtime): Promise<void> {
    if (runtime.status !== 'active' || runtime.state.finished) return;
    let state = rules.expireExtras(runtime.state, now());
    for (const [requestId, askedAt] of runtime.snapshotsAskedAt) {
      if (now() - askedAt < SNAPSHOT_WAIT_MS) continue;
      runtime.snapshotsAskedAt.delete(requestId);
      state = cancelRequest(state, requestId);
    }
    for (const task of rules.dueTasks(state, now())) {
      if (task.kind === 'draw') {
        state = rules.markDrawRequested(state);
        enqueueDraw(runtime, task.round);
      } else if (task.kind === 'look') {
        state = rules.setLookStatus(state, task.seat, task.look, 'snapshot');
        runtime.snapshotsAskedAt.set(`${task.round}:look:${task.seat}:${task.look}`, now());
      } else if (task.kind === 'extra') {
        state = rules.setExtraStatus(state, task.attempt, 'snapshot');
        runtime.snapshotsAskedAt.set(`${task.round}:extra:${task.attempt}`, now());
      } else {
        state = rules.markRemarkRequested(state);
        enqueueRemark(runtime, task.round, state);
      }
    }
    if (state !== runtime.state)
      await commit(runtime, state, { seat: null, actor: 'system', action: { op: 'schedule' } });
  }

  function cancelRequest(state: rules.MatchState, requestId: string): rules.MatchState {
    const parts = requestId.split(':');
    if (Number(parts[0]) !== state.round.index) return state;
    if (parts[1] === 'look')
      return rules.setLookStatus(state, parts[2]!, Number(parts[3]), 'cancelled');
    return rules.setExtraStatus(state, Number(parts[2]), 'cancelled');
  }

  /** 对一个角色发起一次模型调用，先记下“已发出”，再记结果。被中止或失败时抛出。 */
  async function callModel(
    runtime: Runtime,
    input: {
      seat: string;
      purpose: GameModelPurpose;
      round: number;
      prompt: string;
      schema: Record<string, unknown>;
      image?: string;
      signal: AbortSignal;
    },
  ): Promise<unknown> {
    const seat = rules.seatOf(runtime.state, input.seat);
    const stored = runtime.record.seats.find((item) => item.seatId === input.seat);
    if (!seat.characterId || !stored?.characterRevision) throw new Error('not-a-character');
    const callId = randomUUID();
    await options.store.beginGameModelCall({
      callId,
      matchId: runtime.id,
      round: input.round,
      seatId: input.seat,
      purpose: input.purpose,
      now: now(),
    });
    runtime.modelCalls += 1;
    try {
      const result = await options.model.request({
        character: {
          characterId: seat.characterId,
          revision: stored.characterRevision,
          name: seat.name,
        },
        ...(runtime.seatModels[input.seat]?.selection
          ? { selection: runtime.seatModels[input.seat]!.selection! }
          : {}),
        prompt: input.prompt,
        outputSchema: input.schema,
        ...(input.image
          ? { image: { dataUrl: input.image, width: SNAPSHOT_WIDTH, height: SNAPSHOT_HEIGHT } }
          : {}),
        timeoutMs: TIMEOUT[input.purpose],
        signal: input.signal,
      });
      await options.store.settleGameModelCall({
        callId,
        status: 'settled',
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
        now: now(),
      });
      return result.value;
    } catch (error) {
      await options.store
        .settleGameModelCall({ callId, status: 'failed', errorCode: errorCode(error), now: now() })
        .catch(() => undefined);
      throw error;
    }
  }

  function errorCode(error: unknown): string {
    if (error instanceof InvalidStrokesError) return 'invalid-strokes';
    if (error instanceof GameCenterError) return error.code;
    if (!(error instanceof Error)) return 'failed';
    if (error.name === 'AbortError') return 'aborted';
    // 内部错误码（如 private-model-output-limit）不含用户内容，可以原样记录。
    if (/^[a-z0-9-]{3,60}$/.test(error.message)) return error.message;
    return error.name.slice(0, 60) || 'failed';
  }

  function promptContext(state: rules.MatchState, seatId: string): PromptContext {
    const self = rules.seatOf(state, seatId);
    const names = Object.fromEntries(state.seats.map((seat) => [seat.id, seat.name]));
    return {
      self: self.name,
      others: state.seats.filter((seat) => seat.id !== seatId).map((seat) => seat.name),
      banter: state.banter,
      scores: state.seats
        .map((seat) => `${seat.name} ${state.totals[seat.id]?.total ?? 0}`)
        .join('，'),
      recentChat: state.round.feed
        .flatMap((entry) =>
          entry.kind === 'chat' ? [`${names[entry.seat] ?? ''}：${entry.text}`] : [],
        )
        .slice(-RECENT_CHAT_FOR_PROMPT),
      situation: situation(state, seatId),
    };
  }

  /** 用一句话说清这一轮谁在画、自己是什么身份和状态。 */
  function situation(state: rules.MatchState, seatId: string): string {
    const round = state.round;
    const painter = rules.seatOf(state, round.painter).name;
    const at = Math.round(rules.drawingElapsed(state, now()));
    const phase =
      round.phase === 'choosing'
        ? `${painter}正在构思，还没开始画`
        : round.phase === 'drawing'
          ? `${painter}正在画，已经过去 ${at} 秒`
          : '这一轮已经揭晓';
    const people = state.seats
      .filter((seat) => seat.id !== round.painter)
      .map((seat) => {
        const guesser = round.guessers[seat.id];
        const status =
          guesser?.rank !== undefined
            ? `已猜对（第 ${guesser.rank} 个）`
            : guesser && guesser.chancesLeft === 0
              ? '已出局'
              : `还在猜（剩 ${guesser?.chancesLeft ?? 0} 次）`;
        return `${seat.name}${status}`;
      })
      .join('，');
    const self = rules.seatOf(state, seatId).name;
    const role =
      seatId === round.painter
        ? `你（${self}）是这一轮的画家。`
        : `你（${self}）这一轮是猜题人，不是画家，画画的是${painter}。`;
    return `第 ${round.index + 1} / ${state.painters.length} 轮，${phase}。${role}猜题情况：${people}。`;
  }

  function hintText(state: rules.MatchState, at: number): string {
    const word = state.round.word;
    if (!word) return '';
    const shown = rules
      .revealedHint(state.round, at)
      .map((char) => char ?? '□')
      .join('');
    return `${[...word.answer].length} 个字 · ${word.category} · ${shown}`;
  }

  function wrongGuesses(state: rules.MatchState): string[] {
    return state.round.feed.flatMap((entry) => (entry.kind === 'wrong' ? [entry.text] : []));
  }

  /** 角色说的一句话：通过节奏和底线检查才显示；被拦下的也记录在聊天表里。 */
  async function say(runtime: Runtime, seatId: string, text: unknown): Promise<void> {
    if (typeof text !== 'string' || !text.trim() || runtime.status !== 'active') return;
    const result = rules.characterLine(runtime.state, seatId, text, now());
    if (!result.ok) return;
    const value = result.value;
    await options.store
      .addGameChat({
        messageId: randomUUID(),
        matchId: runtime.id,
        round: runtime.state.round.index,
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
      await commit(runtime, result.state, {
        seat: seatId,
        actor: 'character',
        action: { op: 'say' },
      });
  }

  /** 后台任务结束后回到这局的串行队列里写结果。局已暂停或轮次已变时丢弃。 */
  function settle(runtime: Runtime, round: number, apply: () => Promise<void>): Promise<void> {
    return serial(runtime, async () => {
      if (runtime.status !== 'active' || runtime.state.round.index !== round) return;
      await apply();
      await schedule(runtime);
      publish(runtime);
    }).catch((error: unknown) => log(`[game-center] 写入结果失败：${errorCode(error)}`));
  }

  function enqueueDraw(runtime: Runtime, round: number) {
    runtime.queue.enqueue({
      priority: PRIORITY.draw,
      run: async (signal) => {
        const state = runtime.state;
        const painter = state.round.painter;
        const base = drawPrompt(promptContext(state, painter), state.round.choices);
        let drawn: { choice: number; shapes: CanvasVectorShape[]; say?: string } | undefined;
        let feedback = '';
        for (let attempt = 0; attempt < 2 && !drawn; attempt += 1) {
          try {
            const value = drawOutputSchema.parse(
              await callModel(runtime, {
                seat: painter,
                purpose: 'draw',
                round,
                prompt: feedback
                  ? `${base}\n\n上一次的输出不合格：${feedback}\n请修正后重新给出。`
                  : base,
                schema: jsonSchemaOf(drawOutputSchema),
                signal,
              }),
            );
            const strokes = parseStrokes(value.strokes, MAX_FIRST_STROKES);
            drawn = {
              choice: value.word,
              shapes: toCanvasShapes(strokes, `r${round}s0`),
              ...(value.say ? { say: value.say } : {}),
            };
          } catch (error) {
            if (signal.aborted) return;
            feedback =
              error instanceof InvalidStrokesError ? error.detail : '输出不是要求的 JSON 结构';
            // 超时再试一次也多半超时，直接按失败处理；其他失败（格式、瞬时错误）重试一次。
            if (error instanceof Error && error.name === 'TimeoutError') break;
          }
        }
        if (signal.aborted) return;
        await settle(runtime, round, async () => {
          if (runtime.state.round.phase !== 'choosing') return;
          if (!drawn) {
            const skipped = rules.skipRound(runtime.state, round, now());
            if (skipped.ok)
              await commit(runtime, skipped.state, {
                seat: painter,
                actor: 'system',
                action: { op: 'skip-round' },
              });
            return;
          }
          const timeline = buildTimeline(
            drawn.shapes,
            FIRST_DURATION,
            createRng(runtime.state.rng.seed ^ (round + 1)),
          );
          const segment: StoredSegment = {
            startAt: 0,
            duration: timeline.duration,
            shapes: drawn.shapes,
            timings: timeline.timings,
          };
          await options.store.putGameAsset({
            matchId: runtime.id,
            round,
            kind: 'segment',
            segment: 0,
            data: segment,
            now: now(),
          });
          runtime.segments.set(round, new Map([[0, segment]]));
          const applied = rules.applyAiDrawing(runtime.state, {
            round,
            choice: drawn.choice,
            duration: timeline.duration,
            now: now(),
          });
          if (!applied.ok) return;
          await commit(runtime, applied.state, {
            seat: painter,
            actor: 'character',
            action: { op: 'draw', choice: drawn.choice },
          });
          await say(runtime, painter, drawn.say);
        });
      },
    });
  }

  function enqueueLook(
    runtime: Runtime,
    round: number,
    seatId: string,
    look: number,
    image: string,
  ) {
    runtime.queue.enqueue({
      priority: PRIORITY.look,
      maxWaitMs: LOOK_QUEUE_MS,
      onExpire: () =>
        void settle(runtime, round, async () => {
          await commit(runtime, rules.setLookStatus(runtime.state, seatId, look, 'cancelled'), {
            seat: seatId,
            actor: 'system',
            action: { op: 'look-expired', look },
          });
        }),
      run: async (signal) => {
        const state = runtime.state;
        const at = rules.drawingElapsed(state, now());
        const guesser = state.round.guessers[seatId];
        let value:
          | { guess?: string | undefined; pass?: boolean | undefined; say?: string | undefined }
          | undefined;
        try {
          value = guessOutputSchema.parse(
            await callModel(runtime, {
              seat: seatId,
              purpose: 'look',
              round,
              prompt: guessPrompt(promptContext(state, seatId), {
                hint: hintText(state, at),
                wrongGuesses: wrongGuesses(state),
                chancesLeft: guesser?.chancesLeft ?? 0,
                elapsed: at,
                painter: rules.seatOf(state, state.round.painter).name,
              }),
              schema: jsonSchemaOf(guessOutputSchema),
              image,
              signal,
            }),
          );
        } catch {
          value = undefined;
        }
        if (signal.aborted) return;
        await settle(runtime, round, async () => {
          let next = rules.setLookStatus(runtime.state, seatId, look, 'done');
          const text = value?.guess?.trim();
          if (text && !value?.pass) {
            const guessed = rules.guess(next, seatId, [...text].slice(0, 20).join(''), now());
            if (guessed.ok) next = guessed.state;
          }
          await commit(runtime, next, {
            seat: seatId,
            actor: 'character',
            action: { op: 'look', look },
          });
          await say(runtime, seatId, value?.say);
        });
      },
    });
  }

  function enqueueExtra(runtime: Runtime, round: number, attempt: number, image: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.extra,
      run: async (signal) => {
        const state = runtime.state;
        const painter = state.round.painter;
        const at = rules.drawingElapsed(state, now());
        let shapes: CanvasVectorShape[] | undefined;
        let line: string | undefined;
        try {
          const value = extraOutputSchema.parse(
            await callModel(runtime, {
              seat: painter,
              purpose: 'extra',
              round,
              prompt: extraPrompt(promptContext(state, painter), {
                answer: state.round.word?.answer ?? '',
                hint: hintText(state, at),
                wrongGuesses: wrongGuesses(state),
                remaining: ROUND_SECONDS - at,
              }),
              schema: jsonSchemaOf(extraOutputSchema),
              image,
              signal,
            }),
          );
          line = value.say;
          if (value.add && value.strokes?.length) {
            const index = runtime.segments.get(round)?.size ?? 1;
            shapes = toCanvasShapes(
              parseStrokes(value.strokes, MAX_EXTRA_STROKES),
              `r${round}s${index}`,
            );
          }
        } catch {
          shapes = undefined;
        }
        if (signal.aborted) return;
        await settle(runtime, round, async () => {
          if (!shapes) {
            await commit(runtime, rules.setExtraStatus(runtime.state, attempt, 'done'), {
              seat: painter,
              actor: 'character',
              action: { op: 'extra', attempt, add: false },
            });
            await say(runtime, painter, line);
            return;
          }
          const timeline = buildTimeline(
            shapes,
            EXTRA_DURATION,
            createRng(runtime.state.rng.seed ^ (round * 7 + attempt)),
          );
          const applied = rules.applyExtra(runtime.state, {
            round,
            attempt,
            duration: timeline.duration,
            now: now(),
          });
          if (!applied.ok) return;
          const placed = applied.value.segment;
          if (placed) {
            const segment: StoredSegment = {
              startAt: placed.startAt,
              duration: placed.duration,
              shapes,
              timings: timeline.timings,
            };
            await options.store.putGameAsset({
              matchId: runtime.id,
              round,
              kind: 'segment',
              segment: placed.index,
              data: segment,
              now: now(),
            });
            const stored = runtime.segments.get(round) ?? new Map<number, StoredSegment>();
            stored.set(placed.index, segment);
            runtime.segments.set(round, stored);
          }
          await commit(runtime, applied.state, {
            seat: painter,
            actor: 'character',
            action: { op: 'extra', attempt, add: !applied.value.dropped },
          });
          await say(runtime, painter, line);
        });
      },
    });
  }

  function enqueueChatReply(runtime: Runtime, round: number, seatId: string, text: string) {
    runtime.queue.enqueue({
      priority: PRIORITY.chat,
      maxWaitMs: TIMEOUT.chat,
      run: async (signal) => {
        const state = runtime.state;
        let line: string | undefined;
        try {
          const value = chatOutputSchema.parse(
            await callModel(runtime, {
              seat: seatId,
              purpose: 'chat',
              round,
              prompt: chatPrompt(promptContext(state, seatId), {
                speaker: rules.seatOf(state, state.userSeat).name,
                text,
              }),
              schema: jsonSchemaOf(chatOutputSchema),
              signal,
            }),
          );
          line = value.silent ? undefined : value.say;
        } catch {
          line = undefined;
        }
        if (signal.aborted || !line) return;
        await settle(runtime, round, () => say(runtime, seatId, line));
      },
    });
  }

  function enqueueRemark(runtime: Runtime, round: number, state: rules.MatchState) {
    const scores = state.round.scores ?? {};
    const characters = state.seats.filter((seat) => seat.kind === 'character');
    if (characters.length === 0) return;
    const sorted = [...characters].sort(
      (a, b) => (scores[b.id]?.total ?? 0) - (scores[a.id]?.total ?? 0),
    );
    const speaker = (random() < 0.5 ? sorted[0] : sorted.at(-1))!;
    const answer = state.round.word?.answer ?? '';
    const summaryText = state.seats
      .map((seat) => `${seat.name}本轮 +${scores[seat.id]?.total ?? 0}`)
      .join('，');
    runtime.queue.enqueue({
      priority: PRIORITY.remark,
      maxWaitMs: 2_000,
      run: async (signal) => {
        let line: string | undefined;
        try {
          const value = remarkOutputSchema.parse(
            await callModel(runtime, {
              seat: speaker.id,
              purpose: 'remark',
              round,
              prompt: remarkPrompt(promptContext(state, speaker.id), {
                answer,
                summary: summaryText,
              }),
              schema: jsonSchemaOf(remarkOutputSchema),
              signal,
            }),
          );
          line = value.silent ? undefined : value.say?.trim().slice(0, 40);
        } catch {
          line = undefined;
        }
        if (signal.aborted || !line) return;
        const text = line;
        await settle(runtime, round, async () => {
          if (runtime.state.round.phase !== 'reveal') return;
          await commit(runtime, rules.setRemark(runtime.state, round, speaker.id, text), {
            seat: speaker.id,
            actor: 'character',
            action: { op: 'remark' },
          });
        });
      },
    });
  }

  // ---------- 请求 ----------

  function requireActive(runtime: Runtime) {
    if (runtime.status !== 'active') throw new GameCenterError('game-not-active');
  }

  async function createMatch(
    input: Extract<GameCenterRequest, { op: 'create-match' }>,
  ): Promise<MatchView> {
    const model = await options.model.describe();
    const chosen = input.models ?? {};
    // 每位角色都要能看图；指定了模型的角色按指定的检查。
    const seatModels = new Map<string, { selection?: GameModelSelection; label: string }>();
    for (const characterId of new Set(input.characterIds)) {
      const selection = chosen[characterId];
      const info = selection ? await options.model.describe(selection) : model;
      if (!info) throw new GameCenterError('game-model-unavailable');
      if (!info.imageInput) throw new GameCenterError('game-model-no-vision');
      seatModels.set(characterId, { ...(selection ? { selection } : {}), label: info.label });
    }
    const library = await options.characters.list();
    const picked = [...new Set(input.characterIds)].map((characterId) => {
      const found = library.find((item) => item.characterId === characterId);
      if (!found) throw new GameCenterError('game-character-missing');
      return found;
    });
    const seats: rules.SeatState[] = [
      { id: 'user', kind: 'user', name: input.userName?.trim() || '你', color: USER_COLOR },
      ...picked.map((item, index) => ({
        id: `c${index + 1}`,
        kind: 'character' as const,
        characterId: item.characterId,
        name: item.name.slice(0, 40),
        color: SEAT_COLORS[index % SEAT_COLORS.length]!,
      })),
    ];
    const id = randomUUID().replaceAll('-', '');
    const state = rules.createMatch({
      seed: Math.floor(random() * 2 ** 32),
      banter: input.banter as BanterLevel,
      drawsEach: input.drawsEach,
      seats,
      now: now(),
    });
    await options.store.createGameMatch({
      matchId: id,
      game: GAME_ID,
      ruleVersion: RULE_VERSION,
      options: {
        drawsEach: input.drawsEach,
        banter: input.banter,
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
    const runtime = await load(id);
    await serial(runtime, () => schedule(runtime));
    return view(runtime);
  }

  async function act(
    matchId: string,
    task: (runtime: Runtime) => Promise<void>,
    clientActionId?: string,
  ): Promise<MatchView> {
    const runtime = await load(matchId);
    await serial(runtime, async () => {
      // 网络重试送来的同一动作：返回当前视图，不重复执行。
      if (
        clientActionId &&
        (await options.store.findGameAction({ matchId, clientActionId })) !== null
      )
        return;
      await task(runtime);
      await schedule(runtime);
    });
    publish(runtime);
    return view(runtime);
  }

  async function systemTick(runtime: Runtime) {
    const next = rules.tick(runtime.state, now());
    if (next !== runtime.state)
      await commit(runtime, next, { seat: null, actor: 'system', action: { op: 'tick' } });
  }

  async function handleSnapshot(runtime: Runtime, requestId: string, image: string) {
    requireActive(runtime);
    if (!isSnapshotPng(image)) throw new GameCenterError('game-invalid-request');
    if (!snapshotRequests(runtime.state).includes(requestId)) return;
    runtime.snapshotsAskedAt.delete(requestId);
    const [roundText, kind, a, b] = requestId.split(':');
    const round = Number(roundText);
    if (kind === 'look') {
      const look = Number(b);
      await commit(runtime, rules.setLookStatus(runtime.state, a!, look, 'calling'), {
        seat: a!,
        actor: 'system',
        action: { op: 'snapshot', requestId },
      });
      enqueueLook(runtime, round, a!, look, image);
      return;
    }
    const attempt = Number(a);
    await commit(runtime, rules.setExtraStatus(runtime.state, attempt, 'calling'), {
      seat: runtime.state.round.painter,
      actor: 'system',
      action: { op: 'snapshot', requestId },
    });
    enqueueExtra(runtime, round, attempt, image);
  }

  async function userChat(runtime: Runtime, text: string, clientActionId: string) {
    requireActive(runtime);
    const result = rules.userChat(runtime.state, text, now());
    if (!result.ok) throw new GameCenterError('game-rule');
    let next = result.state;
    const round = next.round.index;
    const characters = next.seats
      .filter((seat) => seat.kind === 'character')
      .map((seat) => ({ seat: seat.id, name: seat.name }));
    const replier =
      result.value.kind === 'shown' && next.banter > 0 && next.round.userReplies < USER_REPLY_LIMIT
        ? pickReplier({ text, characters, pacing: next.round.pacing })
        : undefined;
    if (replier) next = rules.countUserReply(next);
    const outcome = await commit(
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
        status: result.value.kind === 'hidden' ? 'hidden-answer' : 'shown',
        now: now(),
      })
      .catch(() => undefined);
    if (replier) enqueueChatReply(runtime, round, replier, text);
  }

  async function userGuess(runtime: Runtime, text: string, clientActionId: string) {
    requireActive(runtime);
    const result = rules.guess(runtime.state, runtime.state.userSeat, text, now());
    if (result.ok === false) {
      if (result.error === 'timeout') await systemTick(runtime);
      throw new GameCenterError('game-rule');
    }
    await commit(
      runtime,
      result.state,
      { seat: runtime.state.userSeat, actor: 'user', action: { op: 'guess', text } },
      clientActionId,
    );
  }

  async function pauseRuntime(runtime: Runtime) {
    runtime.queue.abortAll();
    runtime.snapshotsAskedAt.clear();
    await commit(
      runtime,
      rules.pause(runtime.state, now()),
      { seat: null, actor: 'system', action: { op: 'pause' } },
      null,
      'paused',
    );
  }

  const COMPANIONS_SHOWN = 5;

  /** 主屏小组件的数据：最近一局没下完的对局，按最近一起玩的顺序列出角色。 */
  async function homeSummary() {
    const records = await options.store.listGameMatches({ game: GAME_ID, limit: 100 });
    const unfinished = records.find(
      (record) => record.status === 'paused' || record.status === 'active',
    );
    const library = await options.characters.list().catch(() => []);
    const seen = new Map<string, { name: string; matches: number }>();
    for (const record of records)
      for (const seat of record.seats) {
        if (seat.kind !== 'character' || !seat.characterId) continue;
        const entry = seen.get(seat.characterId) ?? { name: seat.displayName, matches: 0 };
        entry.matches += 1;
        seen.set(seat.characterId, entry);
      }
    const companions = [...seen.entries()]
      .slice(0, COMPANIONS_SHOWN)
      .map(([characterId, entry]) => {
        const current = library.find((item) => item.characterId === characterId);
        return {
          characterId,
          name: current?.name ?? entry.name,
          avatar: current?.avatar ?? null,
          matches: entry.matches,
        };
      });
    return {
      resume: unfinished ? { ...summary(unfinished), game: GAME_ID } : null,
      companions,
      companionCount: seen.size,
    };
  }

  async function request(input: GameCenterRequest): Promise<GameCenterResponse> {
    switch (input.op) {
      case 'list-characters': {
        const characters = await options.characters.list();
        return {
          op: 'list-characters',
          characters: characters.map(({ revision: _revision, ...item }) => item),
        };
      }
      case 'user-identity':
      case 'character-models':
      case 'set-character-model':
        // 由主进程直接回答，不会转到这里。
        throw new GameCenterError('game-invalid-request');
      case 'home-summary':
        return { op: 'home-summary', ...(await homeSummary()) };
      case 'describe-model':
        return { op: 'describe-model', model: await options.model.describe() };
      case 'list-matches': {
        const records = await options.store.listGameMatches({ game: GAME_ID, limit: 20 });
        return { op: 'list-matches', matches: records.map(summary) };
      }
      case 'create-match':
        return { op: 'match', view: await createMatch(input) };
      case 'get-match':
        return { op: 'match', view: view(await load(input.matchId)) };
      case 'pause':
        return {
          op: 'match',
          view: await act(input.matchId, async (runtime) => {
            if (runtime.status === 'active') await pauseRuntime(runtime);
          }),
        };
      case 'resume':
        return {
          op: 'match',
          view: await act(input.matchId, async (runtime) => {
            if (runtime.status !== 'paused') return;
            await commit(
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
          view: await act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active' && runtime.status !== 'paused') return;
            runtime.queue.abortAll();
            await commit(
              runtime,
              rules.pause(runtime.state, now()),
              { seat: null, actor: 'user', action: { op: 'abandon' } },
              null,
              'abandoned',
            );
          }),
        };
      case 'delete-match': {
        const runtime = runtimes.get(input.matchId);
        runtime?.queue.close();
        runtimes.delete(input.matchId);
        await options.store.deleteGameMatch(input.matchId);
        return { op: 'deleted' };
      }
      case 'tick':
        return {
          op: 'match',
          view: await act(input.matchId, async (runtime) => {
            if (runtime.status === 'active') await systemTick(runtime);
          }),
        };
      case 'choose-word':
        return {
          op: 'match',
          view: await act(
            input.matchId,
            async (runtime) => {
              requireActive(runtime);
              const result = rules.chooseWord(
                runtime.state,
                runtime.state.userSeat,
                input.choice,
                now(),
              );
              if (!result.ok) throw new GameCenterError('game-rule');
              await commit(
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
          ),
        };
      case 'guess':
        return {
          op: 'match',
          view: await act(
            input.matchId,
            (runtime) => userGuess(runtime, input.text, input.clientActionId),
            input.clientActionId,
          ),
        };
      case 'chat':
        return {
          op: 'accepted',
          view: await act(
            input.matchId,
            (runtime) => userChat(runtime, input.text, input.clientActionId),
            input.clientActionId,
          ),
        };
      case 'set-banter':
        return {
          op: 'match',
          view: await act(input.matchId, async (runtime) => {
            if (runtime.status !== 'active' && runtime.status !== 'paused') return;
            await commit(runtime, rules.setBanter(runtime.state, input.banter as BanterLevel), {
              seat: runtime.state.userSeat,
              actor: 'user',
              action: { op: 'set-banter', banter: input.banter },
            });
          }),
        };
      case 'save-drawing': {
        const runtime = await load(input.matchId);
        await serial(runtime, async () => {
          const { state } = runtime;
          if (
            state.finished ||
            state.round.index !== input.round ||
            state.round.painter !== state.userSeat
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
          runtime.drawings.set(input.round, input.document);
        });
        return { op: 'match', view: view(runtime) };
      }
      case 'snapshot':
        return {
          op: 'accepted',
          view: await act(input.matchId, (runtime) =>
            handleSnapshot(runtime, input.requestId, input.image),
          ),
        };
    }
  }

  return {
    request,
    /** 游戏中心窗口关闭：所有进行中的对局暂停，进行中的调用中止，不消耗机会。 */
    async pauseAll(): Promise<void> {
      for (const runtime of runtimes.values())
        await serial(runtime, async () => {
          if (runtime.status === 'active') await pauseRuntime(runtime);
        }).catch(() => undefined);
    },
    /** 启动时：上次异常退出时进行中的对局改为暂停；结果不明的调用已由存储标为未知。 */
    async recover(): Promise<void> {
      const { matchIds } = await options.store.recoverGameMatches();
      for (const id of matchIds) {
        const record = await options.store.getGameMatch(id);
        if (!record || record.game !== GAME_ID || record.ruleVersion !== RULE_VERSION) continue;
        const runtime = await load(id);
        await serial(runtime, () =>
          commit(
            runtime,
            rules.pause(runtime.state, record.updatedAt),
            { seat: null, actor: 'system', action: { op: 'recover' } },
            null,
            'paused',
          ),
        ).catch(() => undefined);
      }
    },
    close(): void {
      for (const runtime of runtimes.values()) runtime.queue.close();
      runtimes.clear();
    },
  };
}

export type DrawGuessService = ReturnType<typeof createDrawGuessService>;

/** 检查 PNG 文件头和 IHDR 里的尺寸。 */
export function isSnapshotPng(dataUrl: string): boolean {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  if (bytes.length > SNAPSHOT_MAX_BYTES || bytes.length < 33) return false;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, index) => bytes[index] === byte)) return false;
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') return false;
  return bytes.readUInt32BE(16) === SNAPSHOT_WIDTH && bytes.readUInt32BE(20) === SNAPSHOT_HEIGHT;
}
