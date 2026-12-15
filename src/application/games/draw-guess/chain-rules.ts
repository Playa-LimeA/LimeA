import {
  CHAIN_BEST_POINTS,
  CHAIN_COMPLETE_POINTS,
  CHAIN_GUESS_SECONDS,
  CHAIN_RELAY_POINTS,
  CHAIN_SHOWN_FALLBACK_SECONDS,
  CHAIN_VOTE_POINTS,
  ROUND_SECONDS,
  isCorrectGuess,
  mentionsAnswer,
  normalizeGuess,
} from '../../../shared/games/draw-guess/scoring.ts';
import type { ChainSeatScore } from '../../../shared/games/draw-guess/chain-view.ts';
import type { BanterLevel, FeedEntry, SeatTotals } from '../../../shared/games/draw-guess/view.ts';
import { createRng, randomInt, shuffle, type RngState } from '../kernel/rng.ts';
import { checkCharacterLine, emptyPacing, recordLine, type LinePacing } from './chat.ts';
import {
  CHOOSE_SECONDS,
  MAX_CHAT_CHARS,
  MAX_GUESS_CHARS,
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
 *
 * N 个人有 N 条链，第 k 条链的原词归 order[k]。第 r 轮里，第 k 条链的那一棒由
 * order[(k + r) mod N] 负责；偶数轮画、奇数轮猜。所以每一轮里每个人恰好负责一条链的一棒。
 * N 为偶数时共 N 轮，奇数时 N − 1 轮，保证每条链都以猜结尾。一轮所有链都交了才进下一轮。
 */

export type ChainStepKind = 'draw' | 'guess';
export type ChainPhase = 'choosing' | 'rounds' | 'reveal' | 'done';
export type VoteStatus = 'waiting' | 'snapshot' | 'calling' | 'like' | 'skip' | 'cancelled';

/** 离屏截图最多重试几次，超过就按弃票（投票）或代答（猜棒）处理。 */
export const MAX_RENDER_RETRIES = 3;

export interface ChainStepState {
  chain: number;
  round: number;
  seat: string;
  kind: ChainStepKind;
  /** 画棒是要画的词，猜棒是猜出来的词；还没定下来时为空。 */
  word?: string;
  /** 这一棒的词由系统代答。 */
  auto?: boolean;
  /** 该画却没画出来（角色作画两次都失败）。 */
  broken?: boolean;
  /** 交上来的画没有任何图形。 */
  blank?: boolean;
  /** 画棒的画：时间线段落元数据，画本身在 game_assets。 */
  segments?: SegmentMeta[];
  done?: boolean;
  /** 角色的调用已经发起，避免重复排队。 */
  requested?: boolean;
  /** 角色猜这一棒时，离屏截图已经要过几次。 */
  renderTries?: number;
}

export interface ChainLine {
  /** 这条链的原词；用户那条在选定之前为空。 */
  origin?: Word;
  steps: ChainStepState[];
}

export interface VoteState {
  status: VoteStatus;
  say?: string;
  /** 离屏截图已经要过几次。 */
  tries?: number;
}

export interface ChainState {
  version: 1;
  mode: 'chain';
  rng: RngState;
  banter: BanterLevel;
  /** 单轮作画时长（秒）；缺省按 ROUND_SECONDS。 */
  roundSeconds?: number;
  /** 本局固化的主题题库词池；使用内置词库时不存。 */
  wordPool?: Word[];
  seats: SeatState[];
  userSeat: string;
  /** 座位顺序：用户固定第 0 位。 */
  order: string[];
  /** 总轮数。 */
  rounds: number;
  chains: ChainLine[];
  /** 当前轮；走查开始后等于总轮数。 */
  round: number;
  phase: ChainPhase;
  /** 用户原词的候选词。 */
  choices: Word[];
  clock: Clock;
  /** 用户这一轮的猜棒已经在界面上显示出来。 */
  shown: boolean;
  /** 投票人 → 一棒的编号 → 状态。 */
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
  roundSeconds?: number;
  wordPool?: readonly Word[];
  seats: SeatState[];
  now: number;
}

export function roundSecondsOf(state: Pick<ChainState, 'roundSeconds'>): number {
  const seconds = state.roundSeconds;
  return typeof seconds === 'number' && seconds > 0 ? seconds : ROUND_SECONDS;
}

/** N 为偶数时 N 轮，奇数时 N − 1 轮。 */
export function roundsFor(size: number): number {
  return size % 2 === 0 ? size : size - 1;
}

/** 一棒的编号：第 k 条链第 r 轮是 k × R + r。画布文档、时间线和模型调用记录都用它。 */
export function stepKey(state: Pick<ChainState, 'rounds'>, chain: number, round: number): number {
  return chain * state.rounds + round;
}

export function stepByKey(state: ChainState, key: number): ChainStepState | undefined {
  const chain = Math.floor(key / state.rounds);
  return state.chains[chain]?.steps[key % state.rounds];
}

export function keyOf(state: Pick<ChainState, 'rounds'>, step: ChainStepState): number {
  return stepKey(state, step.chain, step.round);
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

/** 当前这一轮的每一棒（每条链一棒）。 */
export function roundSteps(state: ChainState, round = state.round): ChainStepState[] {
  return state.chains.flatMap((line) => (line.steps[round] ? [line.steps[round]] : []));
}

/** 用户在这一轮负责的那一棒。 */
export function userStep(state: ChainState): ChainStepState | undefined {
  return roundSteps(state).find((step) => step.seat === state.userSeat);
}

/** 所有链上已经画出来的画，按（链号、轮次）排序；断棒和空白画不算。 */
export function drawingSteps(state: ChainState): ChainStepState[] {
  return state.chains.flatMap((line) =>
    line.steps.filter((step) => step.kind === 'draw' && step.done && !step.broken && !step.blank),
  );
}

// ---------- 开局 ----------

/** 从词池里取不重复的词。 */
function takeWords(rng: RngState, pool: readonly Word[], used: Set<string>, count: number): Word[] {
  const picked: Word[] = [];
  for (let i = 0; i < count; i += 1) {
    const unused = pool.filter((word) => !used.has(word.answer));
    const source = unused.length > 0 ? unused : pool;
    const word = source[randomInt(rng, 0, source.length - 1)]!;
    used.add(word.answer);
    picked.push({ ...word, aliases: [...word.aliases] });
  }
  return picked;
}

/** 用户的候选词：一易一中一难，避开已经分给角色的原词。 */
function pickChoices(rng: RngState, pool: readonly Word[], used: Set<string>): Word[] {
  return ([1, 2, 3] as const).map((difficulty) => {
    const remaining = pool.filter((word) => !used.has(word.answer));
    const tier = remaining.filter((word) => word.difficulty === difficulty);
    const list = tier.length > 0 ? tier : remaining.length > 0 ? remaining : pool;
    const word = list[randomInt(rng, 0, list.length - 1)]!;
    used.add(word.answer);
    return { ...word, aliases: [...word.aliases] };
  });
}

/** 建链：第 k 条链第 r 轮由 order[(k + r) mod N] 负责，偶数轮画、奇数轮猜。 */
export function buildChains(order: readonly string[]): ChainLine[] {
  const size = order.length;
  const rounds = roundsFor(size);
  return order.map((_, chain) => ({
    steps: Array.from({ length: rounds }, (_, round) => ({
      chain,
      round,
      seat: order[(chain + round) % size]!,
      kind: round % 2 === 0 ? ('draw' as const) : ('guess' as const),
    })),
  }));
}

export function createChainMatch(input: NewChainInput): ChainState {
  if (input.seats.length < 2 || input.seats.length > 6) throw new Error('需要 2 到 6 个座位');
  const users = input.seats.filter((item) => item.kind === 'user');
  if (users.length !== 1) throw new Error('需要且只能有一位用户');
  const rng = createRng(input.seed);
  const userSeat = users[0]!.id;
  const order = [
    userSeat,
    ...shuffle(
      rng,
      input.seats.filter((item) => item.id !== userSeat).map((item) => item.id),
    ),
  ];
  const chains = buildChains(order);
  const pool = input.wordPool && input.wordPool.length >= 3 ? input.wordPool : WORDS;
  const used = new Set<string>();
  // 角色的原词开局就分好，第 0 轮的作画调用可以立刻发出。
  const origins = takeWords(rng, pool, used, order.length - 1);
  origins.forEach((word, index) => {
    const line = chains[index + 1]!;
    line.origin = word;
    line.steps[0]!.word = word.answer;
  });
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
    order,
    rounds: roundsFor(order.length),
    chains,
    round: 0,
    phase: 'choosing',
    choices: pickChoices(rng, pool, used),
    clock: running(input.now),
    shown: false,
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

/** 用户这一棒的时限；用户这一轮已经交了，或者不在选词和轮次阶段时为空。 */
export function limitOf(state: ChainState): number | null {
  if (state.phase === 'choosing') return CHOOSE_SECONDS;
  if (state.phase !== 'rounds') return null;
  const step = userStep(state);
  if (!step || step.done) return null;
  if (step.kind === 'draw') return roundSecondsOf(state);
  return state.shown ? CHAIN_GUESS_SECONDS : CHAIN_SHOWN_FALLBACK_SECONDS;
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

function poolOf(state: ChainState): readonly Word[] {
  return state.wordPool && state.wordPool.length > 0 ? state.wordPool : WORDS;
}

/** 系统代答：从词池随机取一个词，优先避开本局已经出现过的。 */
export function randomWord(state: ChainState): string {
  const used = new Set(
    state.chains.flatMap((line) => line.steps.flatMap((step) => (step.word ? [step.word] : []))),
  );
  const pool = poolOf(state);
  const unused = pool.filter((word) => !used.has(word.answer));
  const source = unused.length > 0 ? unused : pool;
  return source[randomInt(state.rng, 0, source.length - 1)]!.answer;
}

function roundComplete(state: ChainState): boolean {
  return roundSteps(state).every((step) => step.done);
}

/** 这一轮交齐了就进下一轮；最后一轮交齐后进入走查。新一轮里没有画可看的猜棒直接代答。 */
function settleRound(state: ChainState, now: number): void {
  for (let guard = 0; guard <= state.rounds && state.phase === 'rounds'; guard += 1) {
    if (!roundComplete(state)) return;
    const next = state.round + 1;
    if (next >= state.rounds) {
      enterReveal(state, now);
      return;
    }
    state.round = next;
    state.clock = running(now);
    state.shown = false;
    // 每一轮的发言额度重新计算。
    state.pacing = emptyPacing();
    for (const line of state.chains) {
      const step = line.steps[next]!;
      const previous = line.steps[next - 1]!;
      if (step.kind === 'draw') step.word = previous.word ?? randomWord(state);
      else if (previous.broken || previous.blank) {
        step.word = randomWord(state);
        step.auto = true;
        step.done = true;
      }
    }
  }
}

export type ChainError = 'not-your-turn' | 'wrong-phase' | 'timeout' | 'invalid' | 'finished';

export type ChainResult<T = undefined> =
  { ok: true; state: ChainState; value: T } | { ok: false; error: ChainError };

function fail(error: ChainError): { ok: false; error: ChainError } {
  return { ok: false, error };
}

function startRounds(state: ChainState, word: Word, now: number): void {
  const line = state.chains[0]!;
  line.origin = { ...word, aliases: [...word.aliases] };
  line.steps[0]!.word = word.answer;
  state.phase = 'rounds';
  state.clock = running(now);
  state.shown = false;
  // 选词期间角色可能已经把第 0 轮都画完了。
  settleRound(state, now);
}

/** 用户给自己的那条链选原词。 */
export function chooseOrigin(state: ChainState, choice: number, now: number): ChainResult {
  if (state.finished) return fail('finished');
  if (state.phase !== 'choosing') return fail('wrong-phase');
  const word = state.choices[choice];
  if (!word) return fail('invalid');
  const next = clone(state);
  startRounds(next, word, now);
  return { ok: true, state: next, value: undefined };
}

export function markRequested(state: ChainState, key: number): ChainState {
  const next = clone(state);
  const step = stepByKey(next, key);
  if (step) step.requested = true;
  return next;
}

/** 角色猜棒要截图时记一次尝试；返回这次尝试的序号（从 1 开始）。 */
export function markRenderTry(state: ChainState, key: number): ChainState {
  const next = clone(state);
  const step = stepByKey(next, key);
  if (step) step.renderTries = (step.renderTries ?? 0) + 1;
  return next;
}

/** 用户的猜棒：界面渲染出输入框后才开始走 20 秒。 */
export function markShown(state: ChainState, now: number): ChainState {
  const step = userStep(state);
  if (state.phase !== 'rounds' || !step || step.kind !== 'guess' || step.done || state.shown)
    return state;
  const next = clone(state);
  next.shown = true;
  next.clock = running(now);
  return next;
}

/** 这一棒是否还在等结果：属于当前轮且未交。调用返回时用它丢弃过期结果。 */
export function isPending(state: ChainState, key: number): boolean {
  const step = stepByKey(state, key);
  if (!step || step.done) return false;
  if (state.phase === 'choosing') return step.round === 0 && step.kind === 'draw';
  return state.phase === 'rounds' && step.round === state.round;
}

/** 交一棒画。segments 为空表示空白画。 */
export function submitDrawing(
  state: ChainState,
  input: { key: number; seat: string; segments: SegmentMeta[]; now: number },
): ChainResult {
  if (state.finished) return fail('finished');
  if (!isPending(state, input.key)) return fail('wrong-phase');
  const step = stepByKey(state, input.key)!;
  if (step.kind !== 'draw') return fail('wrong-phase');
  if (step.seat !== input.seat) return fail('not-your-turn');
  const next = clone(state);
  const target = stepByKey(next, input.key)!;
  target.done = true;
  if (input.segments.length === 0) target.blank = true;
  else target.segments = input.segments;
  if (next.phase === 'rounds') settleRound(next, input.now);
  return { ok: true, state: next, value: undefined };
}

/** 角色作画两次都失败：这一棒断棒，不留画。 */
export function breakStep(state: ChainState, key: number, now: number): ChainResult {
  if (!isPending(state, key)) return fail('wrong-phase');
  const step = stepByKey(state, key)!;
  if (step.kind !== 'draw') return fail('wrong-phase');
  const next = clone(state);
  const target = stepByKey(next, key)!;
  target.broken = true;
  target.done = true;
  if (next.phase === 'rounds') settleRound(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 交一棒猜。auto 为真表示系统代答（超时、调用失败或拿不到画）。 */
export function submitGuess(
  state: ChainState,
  input: { key: number; seat: string; text: string; auto?: boolean; now: number },
): ChainResult {
  if (state.finished) return fail('finished');
  if (!isPending(state, input.key)) return fail('wrong-phase');
  const step = stepByKey(state, input.key)!;
  if (step.kind !== 'guess') return fail('wrong-phase');
  if (step.seat !== input.seat) return fail('not-your-turn');
  const trimmed = input.text.trim();
  if (!trimmed || [...trimmed].length > MAX_GUESS_CHARS) return fail('invalid');
  const next = clone(state);
  const target = stepByKey(next, input.key)!;
  target.word = trimmed;
  target.done = true;
  if (input.auto) target.auto = true;
  settleRound(next, input.now);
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

/** 走查里第 k 条链第 r 轮那一棒所在的步数。 */
export function revealPosition(state: ChainState, chain: number, round: number): number {
  return chain * (state.rounds + 2) + 2 + round;
}

/** 这一棒是否已经在走查里放过（含正在放的这一棒）。 */
export function isRevealed(state: ChainState, step: ChainStepState): boolean {
  if (state.phase === 'done') return true;
  if (state.phase !== 'reveal') return false;
  return state.revealAt >= revealPosition(state, step.chain, step.round);
}

/** 角色台词要过滤的词：所有链里尚未向用户揭晓的词，以及原词的别名。 */
export function secretsOf(state: ChainState): { answer: string; aliases: readonly string[] }[] {
  if (state.phase === 'done') return [];
  const secrets: { answer: string; aliases: readonly string[] }[] = [];
  for (const line of state.chains)
    for (const step of line.steps) {
      if (!step.word || isRevealed(state, step)) continue;
      const aliases = step.round === 0 && line.origin ? line.origin.aliases : [];
      secrets.push({ answer: step.word, aliases });
    }
  return secrets;
}

export type LineOutcome = { kind: 'shown'; text: string } | { kind: 'dropped'; reason: string };

/** 角色的一句台词。同一轮里有 N 个词同时在途，命中任何一个未揭晓的词都隐藏。 */
export function characterLine(
  state: ChainState,
  seatId: string,
  text: string,
  now: number,
): ChainResult<LineOutcome> {
  if (state.finished) return fail('finished');
  if (seatOf(state, seatId).kind !== 'character') return fail('invalid');
  if (secretsOf(state).some((secret) => mentionsAnswer(text, secret.answer, secret.aliases)))
    return { ok: true, state, value: { kind: 'dropped', reason: 'answer' } };
  const verdict = checkCharacterLine({
    text,
    seat: seatId,
    at: now / 1000,
    banter: state.banter,
    pacing: state.pacing,
    answer: null,
    aliases: [],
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

/** 进入走查时给每位座位、每一幅不是自己画的画建一条投票记录。 */
function seedVotes(state: ChainState): void {
  const drawings = drawingSteps(state);
  state.votes = {};
  for (const seat of state.seats) {
    const own: Record<string, VoteState> = {};
    for (const drawing of drawings) {
      if (drawing.seat === seat.id) continue;
      own[String(keyOf(state, drawing))] = { status: 'waiting' };
    }
    state.votes[seat.id] = own;
  }
}

export function voteStateOf(state: ChainState, voter: string, key: number): VoteState | undefined {
  return state.votes[voter]?.[String(key)];
}

export function setVoteStatus(
  state: ChainState,
  voter: string,
  key: number,
  status: VoteStatus,
): ChainState {
  const next = clone(state);
  const item = next.votes[voter]?.[String(key)];
  if (item) item.status = status;
  return next;
}

/** 投票要截图：记一次尝试并标为等图。 */
export function markVoteRender(state: ChainState, voter: string, key: number): ChainState {
  const next = clone(state);
  const item = next.votes[voter]?.[String(key)];
  if (!item) return next;
  item.status = 'snapshot';
  item.tries = (item.tries ?? 0) + 1;
  return next;
}

/** 截图没拿到：退回等待，超过上限按弃票。 */
export function retryVoteRender(state: ChainState, voter: string, key: number): ChainState {
  const next = clone(state);
  const item = next.votes[voter]?.[String(key)];
  if (!item || item.status !== 'snapshot') return next;
  item.status = (item.tries ?? 0) >= MAX_RENDER_RETRIES ? 'cancelled' : 'waiting';
  return next;
}

/** 角色投票返回。 */
export function applyVote(
  state: ChainState,
  input: { voter: string; key: number; like: boolean; say?: string },
): ChainState {
  const next = clone(state);
  const item = next.votes[input.voter]?.[String(input.key)];
  if (!item) return next;
  item.status = input.like ? 'like' : 'skip';
  if (input.like && input.say) item.say = input.say;
  return next;
}

/** 用户点赞。走查阶段才接受，只能点不是自己画的画。 */
export function userVote(state: ChainState, key: number): ChainResult {
  if (state.phase !== 'reveal') return fail('wrong-phase');
  const item = state.votes[state.userSeat]?.[String(key)];
  if (!item) return fail('invalid');
  if (item.status === 'like') return { ok: true, state, value: undefined };
  const next = clone(state);
  next.votes[next.userSeat]![String(key)]!.status = 'like';
  return { ok: true, state: next, value: undefined };
}

export function likesOf(state: ChainState, key: number): { seat: string; say?: string }[] {
  const likes: { seat: string; say?: string }[] = [];
  for (const [voter, entries] of Object.entries(state.votes)) {
    const item = entries[String(key)];
    if (item?.status === 'like')
      likes.push({ seat: voter, ...(item.say ? { say: item.say } : {}) });
  }
  return likes;
}

/** 全局得票最多的一幅画；全员 0 票时没有。同票按（链号、轮次）靠前的优先。 */
export function bestDrawing(state: ChainState): number | undefined {
  let best: { key: number; likes: number } | undefined;
  for (const drawing of drawingSteps(state)) {
    const key = keyOf(state, drawing);
    const likes = likesOf(state, key).length;
    if (likes > 0 && (!best || likes > best.likes)) best = { key, likes };
  }
  return best?.key;
}

// ---------- 接住判定与计分 ----------

/** 这一棒猜的词是否接住了上一棒。代答、断棒和空白画都不算。 */
export function caughtAt(state: ChainState, chain: number, round: number): boolean {
  const line = state.chains[chain];
  const step = line?.steps[round];
  const previous = line?.steps[round - 1];
  if (!line || !step || step.kind !== 'guess' || step.auto || !step.word) return false;
  if (!previous || previous.broken || previous.blank || !previous.word) return false;
  // 只有原词带别名；之后每一棒的词都是自由文本，按归一化后的字面比对。
  if (round === 1 && line.origin)
    return isCorrectGuess(step.word, line.origin.answer, line.origin.aliases);
  return normalizeGuess(step.word) === normalizeGuess(previous.word);
}

/** 这条链最后一棒是否接回了原词。 */
export function isComplete(state: ChainState, chain: number): boolean {
  const line = state.chains[chain];
  const last = line?.steps.at(-1);
  if (!line?.origin || !last || last.kind !== 'guess' || last.auto || !last.word) return false;
  return isCorrectGuess(last.word, line.origin.answer, line.origin.aliases);
}

function emptyScore(): ChainSeatScore {
  return { relay: 0, votes: 0, best: 0, complete: 0, total: 0, likes: 0, caught: 0 };
}

/** 基础分：接住分和完整接龙，进入走查时就能算出来。 */
export function baseScoresOf(state: ChainState): Record<string, ChainSeatScore> {
  const scores = Object.fromEntries(state.seats.map((seat) => [seat.id, emptyScore()]));
  state.chains.forEach((line, chain) => {
    for (const step of line.steps) {
      if (!caughtAt(state, chain, step.round)) continue;
      const drawer = line.steps[step.round - 1]!;
      for (const id of [step.seat, drawer.seat]) {
        const score = scores[id];
        if (!score) continue;
        score.relay += CHAIN_RELAY_POINTS;
        score.caught += 1;
      }
    }
    if (isComplete(state, chain))
      for (const id of new Set(line.steps.map((step) => step.seat))) {
        const score = scores[id];
        if (score) score.complete += CHAIN_COMPLETE_POINTS;
      }
  });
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
    const likes = likesOf(state, keyOf(state, drawing)).length;
    score.likes += likes;
    score.votes += likes * CHAIN_VOTE_POINTS;
  }
  const best = bestDrawing(state);
  if (best !== undefined) {
    const owner = stepByKey(state, best)?.seat;
    const score = owner ? scores[owner] : undefined;
    if (score) score.best += CHAIN_BEST_POINTS;
  }
  for (const score of Object.values(scores))
    score.total = score.relay + score.complete + score.votes + score.best;
  return scores;
}

function enterReveal(state: ChainState, now: number): void {
  state.phase = 'reveal';
  state.round = state.rounds;
  state.clock = running(now);
  state.shown = false;
  seedVotes(state);
  state.baseScores = baseScoresOf(state);
}

/** 走查总步数：每条链有原词卡、R 棒、对照卡。 */
export function revealCount(state: ChainState): number {
  return state.chains.length * (state.rounds + 2);
}

/** 走查推进，只能往前。到最后一步就结算。 */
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
  if (state.phase === 'choosing') {
    if (elapsed(state.clock, now) < CHOOSE_SECONDS) return state;
    const next = clone(state);
    // 超时未选：按易词（候选词第 0 个就是易词）。
    startRounds(next, next.choices[0]!, now);
    return next;
  }
  if (state.phase !== 'rounds') return state;
  const step = userStep(state);
  const limit = limitOf(state);
  if (!step || step.kind !== 'guess' || limit === null || elapsed(state.clock, now) < limit)
    return state;
  const result = submitGuess(state, {
    key: keyOf(state, step),
    seat: step.seat,
    text: randomWord(state),
    auto: true,
    now,
  });
  return result.ok ? result.state : state;
}

/** 用户的画棒已经到点，调用方应当把画布现有内容交上来。 */
export function drawingDue(state: ChainState, now: number): boolean {
  if (state.phase !== 'rounds') return false;
  const step = userStep(state);
  if (!step || step.kind !== 'draw' || step.done) return false;
  return elapsed(state.clock, now) >= roundSecondsOf(state);
}

export function pause(state: ChainState, now: number): ChainState {
  const next = clone(state);
  next.clock = pauseClock(next.clock, now);
  // 中止的调用不算数：这一轮角色未交的棒回到未发起，投票回到等待。
  const round = next.phase === 'choosing' ? 0 : next.round;
  for (const line of next.chains) {
    const step = line.steps[round];
    if (step && !step.done && step.seat !== next.userSeat) step.requested = false;
  }
  for (const entries of Object.values(next.votes))
    for (const item of Object.values(entries))
      if (item.status === 'snapshot' || item.status === 'calling') item.status = 'waiting';
  next.shown = false;
  return next;
}

export function resume(state: ChainState, now: number): ChainState {
  const next = clone(state);
  if (next.phase === 'choosing' || next.phase === 'rounds')
    next.clock = resumeClock(next.clock, now);
  return next;
}

// ---------- 待办 ----------

export type ChainTask =
  | { kind: 'draw'; key: number; seat: string }
  | { kind: 'guess'; key: number; seat: string; picture: number }
  | { kind: 'finish-draw'; key: number; seat: string }
  | { kind: 'vote'; key: number; voter: string };

/** 当前需要后台去做的事。投票按走查顺序（链号、轮次）产出。 */
export function dueTasks(state: ChainState, now: number): ChainTask[] {
  if (state.finished) return [];
  const tasks: ChainTask[] = [];
  if (state.phase === 'choosing' || state.phase === 'rounds') {
    const round = state.phase === 'choosing' ? 0 : state.round;
    for (const line of state.chains) {
      const step = line.steps[round];
      if (!step || step.done) continue;
      const key = keyOf(state, step);
      if (step.seat === state.userSeat) {
        if (step.kind === 'draw' && drawingDue(state, now))
          tasks.push({ kind: 'finish-draw', key, seat: step.seat });
        continue;
      }
      if (step.requested) continue;
      if (step.kind === 'draw') {
        if (step.word) tasks.push({ kind: 'draw', key, seat: step.seat });
        continue;
      }
      // 选词阶段只有第 0 轮的画，没有猜棒。
      if (state.phase !== 'rounds') continue;
      const picture = line.steps[round - 1];
      if (picture && !picture.broken && !picture.blank)
        tasks.push({ kind: 'guess', key, seat: step.seat, picture: keyOf(state, picture) });
    }
  }
  if (state.phase === 'reveal')
    for (const drawing of drawingSteps(state)) {
      const key = keyOf(state, drawing);
      for (const [voter, entries] of Object.entries(state.votes)) {
        if (voter === state.userSeat) continue;
        if (entries[String(key)]?.status === 'waiting') tasks.push({ kind: 'vote', key, voter });
      }
    }
  return tasks;
}
