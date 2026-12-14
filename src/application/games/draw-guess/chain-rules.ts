import {
  CHAIN_BEST_POINTS,
  CHAIN_COMPLETE_POINTS,
  CHAIN_GUESS_SECONDS,
  CHAIN_RELAY_POINTS,
  CHAIN_SHOWN_FALLBACK_SECONDS,
  CHAIN_VOTE_POINTS,
  ROUND_SECONDS,
  isCorrectGuess,
  normalizeGuess,
} from '../../../shared/games/draw-guess/scoring.ts';
import type { ChainSeatScore } from '../../../shared/games/draw-guess/chain-view.ts';
import type { BanterLevel, FeedEntry, SeatTotals } from '../../../shared/games/draw-guess/view.ts';
import { createRng, randomInt, shuffle, type RngState } from '../kernel/rng.ts';
import { checkCharacterLine, emptyPacing, recordLine, type LinePacing } from './chat.ts';
import {
  CHOOSE_SECONDS,
  MAX_GUESS_CHARS,
  MAX_CHAT_CHARS,
  elapsed,
  pauseClock,
  resumeClock,
  type Clock,
  type SeatState,
  type SegmentMeta,
} from './rules.ts';
import { WORDS, type Word } from './words.ts';

/**
 * 接龙模式的规则：纯函数。时间和随机数都由调用方传入，不读时钟、不访问数据库、不调用模型。
 * 棒次表在开局时算好并固定；每一棒的 word 是“这一棒的词”——画棒是要画的词，猜棒是猜出来的词。
 */

export type ChainStepKind = 'draw' | 'guess';
export type ChainPhase = 'choosing' | 'chain' | 'reveal' | 'done';
export type VoteStatus = 'waiting' | 'snapshot' | 'calling' | 'like' | 'skip' | 'cancelled';

/** 离屏截图最多重试几次，超过就按弃票（投票）或代答（猜棒）处理。 */
export const MAX_RENDER_RETRIES = 3;

export interface ChainStepState {
  index: number;
  seat: string;
  kind: ChainStepKind;
  /** 画棒是要画的词，猜棒是猜出来的词；还没定下来时为空。 */
  word?: string;
  /** 这一棒的词由系统代答。 */
  auto?: boolean;
  /** 该画却没画出来。 */
  broken?: boolean;
  /** 画棒的画：时间线段落元数据，画本身在 game_assets。 */
  segments?: SegmentMeta[];
  done?: boolean;
  /** 角色的调用已经发起，避免重复排队。 */
  requested?: boolean;
  /** 用户的猜棒：界面已经渲染出输入框。 */
  shown?: boolean;
}

export interface VoteState {
  status: VoteStatus;
  say?: string;
  /** 离屏截图已经重试过几次。 */
  retries?: number;
}

export interface ChainState {
  version: 1;
  mode: 'chain';
  rng: RngState;
  banter: BanterLevel;
  /** 单棒作画时长（秒）；缺省按 ROUND_SECONDS。 */
  roundSeconds?: number;
  /** 本局固化的主题题库词池；使用内置词库时不存。 */
  wordPool?: Word[];
  seats: SeatState[];
  userSeat: string;
  laps: 1 | 2;
  steps: ChainStepState[];
  /** 当前棒次；走查开始后等于总棒数。 */
  current: number;
  phase: ChainPhase;
  /** 第 0 棒的候选词。 */
  choices: Word[];
  /** 原词，用户选定后才有。 */
  origin?: Word;
  clock: Clock;
  /** 投票人 → 画的棒次 → 状态。 */
  votes: Record<string, Record<string, VoteState>>;
  /** 走查已经放完的步数。 */
  revealAt: number;
  feed: FeedEntry[];
  pacing: LinePacing;
  userReplies: number;
  /** 进入走查时算好的基础分（接住分、完整接龙）。 */
  baseScores?: Record<string, ChainSeatScore>;
  /** 走查结束时合并票分后的最终分。 */
  scores?: Record<string, ChainSeatScore>;
  totals: Record<string, SeatTotals>;
  finished: boolean;
  feedCounter: number;
}

export interface NewChainInput {
  seed: number;
  banter: BanterLevel;
  laps: 1 | 2;
  roundSeconds?: number;
  wordPool?: readonly Word[];
  seats: SeatState[];
  now: number;
}

export function roundSecondsOf(state: Pick<ChainState, 'roundSeconds'>): number {
  const seconds = state.roundSeconds;
  return typeof seconds === 'number' && seconds > 0 ? seconds : ROUND_SECONDS;
}

function running(now: number): Clock {
  return { base: 0, since: now };
}

function emptyTotals(): SeatTotals {
  return { total: 0, firstCorrectCount: 0, correctCount: 0, bestPainter: 0 };
}

function clone(state: ChainState): ChainState {
  return structuredClone(state);
}

export function seatOf(state: ChainState, id: string): SeatState {
  const found = state.seats.find((item) => item.id === id);
  if (!found) throw new Error(`未知座位：${id}`);
  return found;
}

export function stepOf(state: ChainState, index: number): ChainStepState | undefined {
  return state.steps[index];
}

export function currentStep(state: ChainState): ChainStepState | undefined {
  return state.steps[state.current];
}

/** 画棒按棒次升序列出；断棒的没有画，不算在内。 */
export function drawingSteps(state: ChainState): ChainStepState[] {
  return state.steps.filter((step) => step.kind === 'draw' && step.done && !step.broken);
}

// ---------- 开局 ----------

/** 一易、一中、一难，彼此不重复。 */
function pickChoices(rng: RngState, wordPool?: readonly Word[]): Word[] {
  const catalog = wordPool && wordPool.length >= 3 ? wordPool : WORDS;
  const chosen = new Set<string>();
  return ([1, 2, 3] as const).map((difficulty) => {
    const remaining = catalog.filter((word) => !chosen.has(word.answer));
    const tier = remaining.filter((word) => word.difficulty === difficulty);
    const list = tier.length > 0 ? tier : remaining.length > 0 ? remaining : catalog;
    const picked = list[randomInt(rng, 0, list.length - 1)]!;
    chosen.add(picked.answer);
    return picked;
  });
}

/**
 * 棒次表：用户固定第 0 棒，角色按种子打乱接在后面。偶数棒画、奇数棒猜；
 * 座位数为偶数时第二圈整体后移一位，让每个人既画过也猜过；总棒数为奇数时补一棒，
 * 保证最后一棒是猜。
 */
export function buildSteps(
  rng: RngState,
  seats: readonly SeatState[],
  userSeat: string,
  laps: 1 | 2,
): ChainStepState[] {
  const characters = shuffle(
    rng,
    seats.filter((item) => item.id !== userSeat).map((item) => item.id),
  );
  const order = [userSeat, ...characters];
  const size = order.length;
  const steps: ChainStepState[] = [];
  for (let lap = 0; lap < laps; lap += 1) {
    const shift = size % 2 === 0 ? lap % size : 0;
    for (let position = 0; position < size; position += 1) {
      const index = steps.length;
      steps.push({
        index,
        seat: order[(position + shift) % size]!,
        kind: index % 2 === 0 ? 'draw' : 'guess',
      });
    }
  }
  if (steps.length % 2 === 1) steps.push({ index: steps.length, seat: order[0]!, kind: 'guess' });
  return steps;
}

export function createChainMatch(input: NewChainInput): ChainState {
  if (input.seats.length < 2 || input.seats.length > 6) throw new Error('需要 2 到 6 个座位');
  const users = input.seats.filter((item) => item.kind === 'user');
  if (users.length !== 1) throw new Error('需要且只能有一位用户');
  const rng = createRng(input.seed);
  const userSeat = users[0]!.id;
  const steps = buildSteps(rng, input.seats, userSeat, input.laps);
  return {
    version: 1,
    mode: 'chain',
    rng,
    banter: input.banter,
    ...(input.roundSeconds && input.roundSeconds !== ROUND_SECONDS
      ? { roundSeconds: input.roundSeconds }
      : {}),
    ...(input.wordPool && input.wordPool.length > 0
      ? { wordPool: input.wordPool.map((word) => ({ ...word, aliases: [...word.aliases] })) }
      : {}),
    seats: input.seats,
    userSeat,
    laps: input.laps,
    steps,
    current: 0,
    phase: 'choosing',
    choices: pickChoices(rng, input.wordPool),
    clock: running(input.now),
    votes: {},
    revealAt: 0,
    feed: [],
    pacing: emptyPacing(),
    userReplies: 0,
    totals: Object.fromEntries(input.seats.map((item) => [item.id, emptyTotals()])),
    finished: false,
    feedCounter: 0,
  };
}

// ---------- 时钟 ----------

/** 角色那一棒在等模型，不计时；用户的猜棒要等界面回报已显示。 */
export function limitOf(state: ChainState): number | null {
  if (state.phase === 'choosing') return CHOOSE_SECONDS;
  if (state.phase !== 'chain') return null;
  const step = currentStep(state);
  if (!step || seatOf(state, step.seat).kind !== 'user') return null;
  if (step.kind === 'draw') return roundSecondsOf(state);
  return step.shown ? CHAIN_GUESS_SECONDS : CHAIN_SHOWN_FALLBACK_SECONDS;
}

export function stepElapsed(state: ChainState, now: number): number {
  return elapsed(state.clock, now);
}

// ---------- 推进 ----------

function pushFeed(state: ChainState, entry: DistributiveOmit<FeedEntry, 'id'>): void {
  state.feedCounter += 1;
  state.feed.push({ ...entry, id: `f${state.feedCounter}` } as FeedEntry);
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** 本局词池；没有主题题库时就是内置词库。 */
function poolOf(state: ChainState): readonly Word[] {
  return state.wordPool && state.wordPool.length > 0 ? state.wordPool : WORDS;
}

/** 系统代答：从词池随机取一个词，优先避开本局已经出现过的。 */
export function randomWord(state: ChainState): string {
  const used = new Set(state.steps.flatMap((step) => (step.word ? [step.word] : [])));
  const pool = poolOf(state);
  const unused = pool.filter((word) => !used.has(word.answer));
  const source = unused.length > 0 ? unused : pool;
  return source[randomInt(state.rng, 0, source.length - 1)]!.answer;
}

/** 这一棒完成后进入下一棒；最后一棒完成后进入走查。 */
function advance(state: ChainState, now: number): void {
  const next = state.current + 1;
  if (next >= state.steps.length) {
    enterReveal(state, now);
    return;
  }
  state.current = next;
  state.phase = 'chain';
  state.clock = running(now);
  const step = state.steps[next]!;
  // 上一棒断棒时这一棒没有画可看，直接代答，不让任何人对着空白作答。
  if (step.kind === 'guess' && state.steps[next - 1]?.broken) {
    step.word = randomWord(state);
    step.auto = true;
    step.done = true;
    advance(state, now);
    return;
  }
  // 画棒的词就是上一棒猜出来的词。
  if (step.kind === 'draw') step.word = state.steps[next - 1]?.word ?? randomWord(state);
}

export type ChainError = 'not-your-turn' | 'wrong-phase' | 'timeout' | 'invalid' | 'finished';

export type ChainResult<T = undefined> =
  { ok: true; state: ChainState; value: T } | { ok: false; error: ChainError };

function fail(error: ChainError): { ok: false; error: ChainError } {
  return { ok: false, error };
}

/** 用户给整条链选第一个词。 */
export function chooseOrigin(
  state: ChainState,
  seatId: string,
  choice: number,
  now: number,
): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'choosing') return fail('wrong-phase');
  if (seatId !== state.userSeat || state.steps[0]?.seat !== seatId) return fail('not-your-turn');
  const word = state.choices[choice];
  if (!word) return fail('invalid');
  const next = clone(state);
  startChain(next, word, now);
  return { ok: true, state: next, value: undefined };
}

function startChain(state: ChainState, word: Word, now: number): void {
  state.origin = { ...word, aliases: [...word.aliases] };
  state.phase = 'chain';
  state.clock = running(now);
  state.steps[0]!.word = word.answer;
}

export function markRequested(state: ChainState, step: number): ChainState {
  const next = clone(state);
  const item = next.steps[step];
  if (item) item.requested = true;
  return next;
}

/** 用户的猜棒：界面渲染出输入框后才开始走 20 秒。 */
export function markShown(state: ChainState, step: number, now: number): ChainState {
  const item = state.steps[step];
  if (
    state.phase !== 'chain' ||
    state.current !== step ||
    !item ||
    item.kind !== 'guess' ||
    item.seat !== state.userSeat ||
    item.shown
  )
    return state;
  const next = clone(state);
  next.steps[step]!.shown = true;
  next.clock = running(now);
  return next;
}

/** 交一棒画：segments 由调用方从画布文档或生成的时间线给出。 */
export function submitDrawing(
  state: ChainState,
  input: { step: number; seat: string; segments: SegmentMeta[]; now: number },
): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'chain' || state.current !== input.step) return fail('wrong-phase');
  const step = state.steps[input.step];
  if (!step || step.kind !== 'draw' || step.done) return fail('wrong-phase');
  if (step.seat !== input.seat) return fail('not-your-turn');
  const next = clone(state);
  const target = next.steps[input.step]!;
  target.segments = input.segments;
  target.done = true;
  advance(next, input.now);
  return { ok: true, state: next, value: undefined };
}

/** 角色作画两次都失败：这一棒断棒，不留画。 */
export function breakStep(state: ChainState, step: number, now: number): ChainResult {
  if (state.phase !== 'chain' || state.current !== step) return fail('wrong-phase');
  const item = state.steps[step];
  if (!item || item.kind !== 'draw' || item.done) return fail('wrong-phase');
  const next = clone(state);
  const target = next.steps[step]!;
  target.broken = true;
  target.done = true;
  advance(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 交一棒猜。auto 为真表示系统代答（超时、调用失败或拿不到画）。 */
export function submitGuess(
  state: ChainState,
  input: { step: number; seat: string; text: string; auto?: boolean; now: number },
): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'chain' || state.current !== input.step) return fail('wrong-phase');
  const step = state.steps[input.step];
  if (!step || step.kind !== 'guess' || step.done) return fail('wrong-phase');
  if (step.seat !== input.seat) return fail('not-your-turn');
  const trimmed = input.text.trim();
  if (!trimmed || [...trimmed].length > MAX_GUESS_CHARS) return fail('invalid');
  const next = clone(state);
  const target = next.steps[input.step]!;
  target.word = trimmed;
  target.done = true;
  if (input.auto) target.auto = true;
  advance(next, input.now);
  return { ok: true, state: next, value: undefined };
}

// ---------- 聊天 ----------

/** 用户在聊天区发言。接龙里聊天不参与答题，只做气氛。 */
export function userChat(state: ChainState, text: string, now: number): ChainResult {
  if (state.finished) return fail('finished');
  const trimmed = text.trim();
  if (!trimmed || [...trimmed].length > MAX_CHAT_CHARS) return fail('invalid');
  const next = clone(state);
  pushFeed(next, { kind: 'chat', seat: next.userSeat, text: trimmed, at: stepElapsed(next, now) });
  return { ok: true, state: next, value: undefined };
}

export type LineOutcome = { kind: 'shown'; text: string } | { kind: 'dropped'; reason: string };

/** 角色的一句台词。当前这一棒的词要当作答案过滤掉，避免泄题。 */
export function characterLine(
  state: ChainState,
  seatId: string,
  text: string,
  now: number,
): ChainResult<LineOutcome> {
  if (state.finished) return fail('finished');
  if (seatOf(state, seatId).kind !== 'character') return fail('invalid');
  const secret = state.phase === 'chain' ? (currentStep(state)?.word ?? null) : null;
  const verdict = checkCharacterLine({
    text,
    seat: seatId,
    at: now / 1000,
    banter: state.banter,
    pacing: state.pacing,
    answer: secret,
    aliases: secret && state.origin?.answer === secret ? state.origin.aliases : [],
    names: Object.fromEntries(state.seats.map((item) => [item.id, item.name])),
  });
  if (verdict.ok === false)
    return { ok: true, state, value: { kind: 'dropped', reason: verdict.reason } };
  const next = clone(state);
  next.pacing = recordLine(next.pacing, seatId, now / 1000, verdict.mentioned);
  pushFeed(next, { kind: 'chat', seat: seatId, text: verdict.text, at: stepElapsed(next, now) });
  return { ok: true, state: next, value: { kind: 'shown', text: verdict.text } };
}

export function setBanter(state: ChainState, banter: BanterLevel): ChainState {
  const next = clone(state);
  next.banter = banter;
  return next;
}

export function countUserReply(state: ChainState): ChainState {
  const next = clone(state);
  next.userReplies += 1;
  return next;
}

// ---------- 投票 ----------

function voteKey(step: number): string {
  return String(step);
}

/** 进入走查时给每位座位、每一幅不是自己画的画建一条投票记录。 */
function seedVotes(state: ChainState): void {
  const drawings = drawingSteps(state);
  state.votes = {};
  for (const seat of state.seats) {
    const own: Record<string, VoteState> = {};
    for (const drawing of drawings) {
      if (drawing.seat === seat.id) continue;
      own[voteKey(drawing.index)] = { status: 'waiting' };
    }
    state.votes[seat.id] = own;
  }
}

export function voteStateOf(state: ChainState, voter: string, step: number): VoteState | undefined {
  return state.votes[voter]?.[voteKey(step)];
}

export function setVoteStatus(
  state: ChainState,
  voter: string,
  step: number,
  status: VoteStatus,
): ChainState {
  const next = clone(state);
  const item = next.votes[voter]?.[voteKey(step)];
  if (item) item.status = status;
  return next;
}

/** 离屏截图没拿到：退回等待并记一次重试，超过上限按弃票。 */
export function retryVoteRender(state: ChainState, voter: string, step: number): ChainState {
  const next = clone(state);
  const item = next.votes[voter]?.[voteKey(step)];
  if (!item) return next;
  const retries = (item.retries ?? 0) + 1;
  item.retries = retries;
  item.status = retries > MAX_RENDER_RETRIES ? 'cancelled' : 'waiting';
  return next;
}

/** 角色投票返回。 */
export function applyVote(
  state: ChainState,
  input: { voter: string; step: number; like: boolean; say?: string },
): ChainState {
  const next = clone(state);
  const item = next.votes[input.voter]?.[voteKey(input.step)];
  if (!item) return next;
  item.status = input.like ? 'like' : 'skip';
  if (input.like && input.say) item.say = input.say;
  return next;
}

/** 用户点赞。走查阶段才接受，只能点不是自己画的画。 */
export function userVote(state: ChainState, step: number): ChainResult {
  if (state.phase !== 'reveal') return fail('wrong-phase');
  const item = state.votes[state.userSeat]?.[voteKey(step)];
  if (!item) return fail('invalid');
  if (item.status === 'like') return { ok: true, state, value: undefined };
  const next = clone(state);
  next.votes[next.userSeat]![voteKey(step)]!.status = 'like';
  return { ok: true, state: next, value: undefined };
}

export function likesOf(state: ChainState, step: number): { seat: string; say?: string }[] {
  const likes: { seat: string; say?: string }[] = [];
  for (const [voter, entries] of Object.entries(state.votes)) {
    const item = entries[voteKey(step)];
    if (item?.status === 'like')
      likes.push({ seat: voter, ...(item.say ? { say: item.say } : {}) });
  }
  return likes;
}

/** 得票最多的一幅画；全员 0 票时没有最佳画作。同票按棒次靠前的优先。 */
export function bestDrawing(state: ChainState): number | undefined {
  let best: { step: number; likes: number } | undefined;
  for (const drawing of drawingSteps(state)) {
    const likes = likesOf(state, drawing.index).length;
    if (likes > 0 && (!best || likes > best.likes)) best = { step: drawing.index, likes };
  }
  return best?.step;
}

// ---------- 接住判定与计分 ----------

/** 这一棒猜的词是否接住了上一棒。代答和断棒都不算。 */
export function caughtAt(state: ChainState, index: number): boolean {
  const step = state.steps[index];
  const previous = state.steps[index - 1];
  if (!step || step.kind !== 'guess' || step.auto || !step.word) return false;
  if (!previous || previous.broken || !previous.word) return false;
  // 只有原词带别名；之后每一棒的词都是自由文本，按归一化后的字面比对。
  if (index === 1 && state.origin)
    return isCorrectGuess(step.word, state.origin.answer, state.origin.aliases);
  return normalizeGuess(step.word) === normalizeGuess(previous.word);
}

/** 最后一棒是否接回了原词。 */
export function isComplete(state: ChainState): boolean {
  const last = state.steps[state.steps.length - 1];
  if (!last || last.kind !== 'guess' || last.auto || !last.word || !state.origin) return false;
  return isCorrectGuess(last.word, state.origin.answer, state.origin.aliases);
}

function emptyScore(): ChainSeatScore {
  return { relay: 0, votes: 0, best: 0, complete: 0, total: 0, likes: 0, caught: 0 };
}

/** 基础分：接住分和完整接龙，进入走查时就能算出来。 */
export function baseScoresOf(state: ChainState): Record<string, ChainSeatScore> {
  const scores = Object.fromEntries(state.seats.map((seat) => [seat.id, emptyScore()]));
  for (const step of state.steps) {
    if (!caughtAt(state, step.index)) continue;
    const drawer = state.steps[step.index - 1]!;
    for (const id of [step.seat, drawer.seat]) {
      const score = scores[id];
      if (!score) continue;
      score.relay += CHAIN_RELAY_POINTS;
      score.caught += 1;
    }
  }
  if (isComplete(state))
    for (const score of Object.values(scores)) score.complete = CHAIN_COMPLETE_POINTS;
  for (const score of Object.values(scores)) score.total = score.relay + score.complete;
  return scores;
}

/** 最终分：基础分加票分和最佳画作。 */
export function finalScoresOf(state: ChainState): Record<string, ChainSeatScore> {
  const scores = state.baseScores ? structuredClone(state.baseScores) : baseScoresOf(state);
  for (const seat of state.seats) if (!scores[seat.id]) scores[seat.id] = emptyScore();
  for (const drawing of drawingSteps(state)) {
    const score = scores[drawing.seat];
    if (!score) continue;
    const likes = likesOf(state, drawing.index).length;
    score.likes += likes;
    score.votes += likes * CHAIN_VOTE_POINTS;
  }
  const best = bestDrawing(state);
  if (best !== undefined) {
    const owner = state.steps[best]?.seat;
    const score = owner ? scores[owner] : undefined;
    if (score) score.best += CHAIN_BEST_POINTS;
  }
  for (const score of Object.values(scores))
    score.total = score.relay + score.complete + score.votes + score.best;
  return scores;
}

function enterReveal(state: ChainState, now: number): void {
  state.phase = 'reveal';
  state.current = state.steps.length;
  state.clock = running(now);
  seedVotes(state);
  state.baseScores = baseScoresOf(state);
}

/** 走查总步数：原词卡、每一棒各一步、最后的对照卡。 */
export function revealCount(state: ChainState): number {
  return state.steps.length + 2;
}

/** 走查推进。到最后一步就结算。 */
export function advanceReveal(state: ChainState, at: number, now: number): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'reveal') return fail('wrong-phase');
  const target = Math.min(Math.max(at, state.revealAt), revealCount(state));
  if (target === state.revealAt) return { ok: true, state, value: undefined };
  const next = clone(state);
  next.revealAt = target;
  if (target >= revealCount(next)) settle(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 跳过走查：直接按当前已收到的票结算。 */
export function skipReveal(state: ChainState, now: number): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'reveal') return fail('wrong-phase');
  const next = clone(state);
  next.revealAt = revealCount(next);
  settle(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 结算：在途的票按弃票作废，合并票分，写入总分。 */
export function settle(state: ChainState, _now: number): void {
  for (const entries of Object.values(state.votes))
    for (const item of Object.values(entries))
      if (item.status === 'waiting' || item.status === 'snapshot' || item.status === 'calling')
        item.status = 'cancelled';
  const scores = finalScoresOf(state);
  state.scores = scores;
  for (const [id, score] of Object.entries(scores)) {
    const totals = state.totals[id] ?? emptyTotals();
    state.totals[id] = {
      total: totals.total + score.total,
      firstCorrectCount: totals.firstCorrectCount,
      correctCount: totals.correctCount + score.caught,
      bestPainter: Math.max(totals.bestPainter, score.votes + score.best),
    };
  }
  state.phase = 'done';
  state.finished = true;
}

// ---------- 计时推进 ----------

/**
 * 按时间推进：选词超时按易词、用户猜棒超时按系统代答。
 * 用户画棒到点不在这里收，由调用方带着画布内容调用 submitDrawing。
 */
export function tick(state: ChainState, now: number): ChainState {
  if (state.finished) return state;
  let next: ChainState | undefined;
  const ensure = () => (next ??= clone(state));
  for (let guard = 0; guard < 4; guard += 1) {
    const current = next ?? state;
    if (current.phase === 'choosing') {
      if (elapsed(current.clock, now) < CHOOSE_SECONDS) break;
      const draft = ensure();
      // 超时未选：按易词（候选词第 0 个就是易词）。
      startChain(draft, draft.choices[0]!, now);
      continue;
    }
    if (current.phase !== 'chain') break;
    const step = currentStep(current);
    const limit = limitOf(current);
    if (!step || limit === null || elapsed(current.clock, now) < limit) break;
    if (step.kind !== 'guess') break;
    const draft = ensure();
    const target = draft.steps[draft.current]!;
    target.word = randomWord(draft);
    target.auto = true;
    target.done = true;
    advance(draft, now);
  }
  return next ?? state;
}

/** 用户的画棒已经到点，调用方应当把画布现有内容交上来。 */
export function drawingDue(state: ChainState, now: number): boolean {
  if (state.phase !== 'chain') return false;
  const step = currentStep(state);
  if (!step || step.kind !== 'draw' || step.done) return false;
  if (seatOf(state, step.seat).kind !== 'user') return false;
  return elapsed(state.clock, now) >= roundSecondsOf(state);
}

export function pause(state: ChainState, now: number): ChainState {
  const next = clone(state);
  next.clock = pauseClock(next.clock, now);
  // 中止的调用不算数：角色那一棒回到未发起，投票回到等待。
  const step = currentStep(next);
  if (step && seatOf(next, step.seat).kind === 'character' && !step.done) step.requested = false;
  for (const entries of Object.values(next.votes))
    for (const item of Object.values(entries))
      if (item.status === 'snapshot' || item.status === 'calling') item.status = 'waiting';
  return next;
}

export function resume(state: ChainState, now: number): ChainState {
  const next = clone(state);
  const step = currentStep(next);
  const waitingForAi =
    next.phase === 'chain' && step !== undefined && seatOf(next, step.seat).kind === 'character';
  // 角色那一棒在等模型，不走时；用户的猜棒要等界面重新回报已显示。走查不计时。
  if (next.phase === 'chain' && !waitingForAi) next.clock = resumeClock(next.clock, now);
  if (step && step.kind === 'guess' && step.seat === next.userSeat) step.shown = false;
  return next;
}

// ---------- 待办 ----------

export type ChainTask =
  | { kind: 'draw'; step: number; seat: string }
  | { kind: 'guess'; step: number; seat: string; picture: number }
  | { kind: 'finish-draw'; step: number; seat: string }
  | { kind: 'vote'; step: number; voter: string };

/** 当前需要后台去做的事。投票任务在走查阶段产出，和走查并行。 */
export function dueTasks(state: ChainState, now: number): ChainTask[] {
  if (state.finished) return [];
  const tasks: ChainTask[] = [];
  if (state.phase === 'chain') {
    const step = currentStep(state);
    if (step && !step.done) {
      const isUser = seatOf(state, step.seat).kind === 'user';
      if (isUser) {
        if (step.kind === 'draw' && drawingDue(state, now))
          tasks.push({ kind: 'finish-draw', step: step.index, seat: step.seat });
      } else if (!step.requested) {
        if (step.kind === 'draw') tasks.push({ kind: 'draw', step: step.index, seat: step.seat });
        else {
          const picture = state.steps[step.index - 1];
          // 上一棒断棒时 advance 已经代答，这里只处理有画可看的情况。
          if (picture && picture.kind === 'draw' && !picture.broken)
            tasks.push({
              kind: 'guess',
              step: step.index,
              seat: step.seat,
              picture: picture.index,
            });
        }
      }
    }
  }
  if (state.phase === 'reveal')
    for (const [voter, entries] of Object.entries(state.votes)) {
      if (voter === state.userSeat) continue;
      for (const [key, item] of Object.entries(entries))
        if (item.status === 'waiting') tasks.push({ kind: 'vote', step: Number(key), voter });
    }
  return tasks.slice(0, 12);
}
