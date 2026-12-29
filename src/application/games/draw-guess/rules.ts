import {
  ANSWER_CHANCES,
  ROUND_SECONDS,
  isCorrectGuess,
  mentionsAnswer,
  painterScore,
  rankPoints,
  timePoints,
} from '../../../shared/games/draw-guess/scoring.ts';
import { MAX_SEATS } from '../../../shared/games/draw-guess/seats.ts';
import type {
  BanterLevel,
  FeedEntry,
  SeatScore,
  SeatTotals,
} from '../../../shared/games/draw-guess/view.ts';
import { createRng, randomBetween, randomInt, shuffle, type RngState } from '../kernel/rng.ts';
import { checkCharacterLine, emptyPacing, recordLine, type LinePacing } from './chat.ts';
import { WORDS, type Word } from './words.ts';

/**
 * 你画我猜的规则：纯函数。时间（毫秒时间戳）和随机数都由调用方传入，
 * 不读时钟、不访问数据库、不调用模型。每个动作返回新状态，不修改入参。
 */

export const CHOOSE_SECONDS = 15;
export const REVEAL_SECONDS = 6;
export const HINT_SECONDS = [45, 70] as const;
export const LOOK_SECONDS = [15, 30, 50, 70] as const;
export const LOOK_JITTER = 4;
export const EXTRA_SECONDS = [40, 62] as const;
export const EXTRA_LATEST = 62;
/** 补笔结果返回时距离截止不足这个秒数就丢弃。 */
export const EXTRA_MIN_REMAINING = 6;
export const MAX_GUESS_CHARS = 20;
export const MAX_CHAT_CHARS = 40;

export interface SeatState {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  name: string;
  color: string;
}

export interface Clock {
  /** 暂停前已累计的秒数。 */
  base: number;
  /** 正在走时的起点（毫秒时间戳）；暂停或等待时为 null。 */
  since: number | null;
}

export interface GuesserState {
  chancesLeft: number;
  correctAt?: number;
  rank?: number;
}

export type LookStatus = 'waiting' | 'snapshot' | 'calling' | 'done' | 'cancelled';

export interface LookState {
  at: number;
  status: LookStatus;
}

export interface SegmentMeta {
  index: number;
  startAt: number;
  duration: number;
}

export type ExtraStatus = 'snapshot' | 'calling' | 'done' | 'cancelled';

export interface RoundState {
  index: number;
  painter: string;
  phase: 'choosing' | 'drawing' | 'reveal';
  choices: Word[];
  word: Word | null;
  clock: Clock;
  /** 角色画家的首次作画是否已经发起。 */
  drawRequested: boolean;
  guessers: Record<string, GuesserState>;
  correctCount: number;
  segments: SegmentMeta[];
  extras: Record<string, ExtraStatus>;
  looks: Record<string, LookState[]>;
  feed: FeedEntry[];
  pacing: LinePacing;
  userReplies: number;
  remarkRequested: boolean;
  remark?: { seat: string; text: string };
  scores?: Record<string, SeatScore>;
  skipped?: boolean;
}

export interface HistoryEntry {
  round: number;
  painter: string;
  answer: string;
  skipped: boolean;
  segments: SegmentMeta[];
  scores: Record<string, SeatScore>;
}

export interface MatchState {
  version: 1;
  rng: RngState;
  banter: BanterLevel;
  /** 本局单轮作画时长（秒）；旧存档缺失时按 ROUND_SECONDS（90）处理。 */
  roundSeconds?: number;
  /** 本局固化的主题题库词池；使用内置词库时不存。 */
  wordPool?: Word[];
  seats: SeatState[];
  userSeat: string;
  painters: string[];
  round: RoundState;
  history: HistoryEntry[];
  totals: Record<string, SeatTotals>;
  finished: boolean;
  feedCounter: number;
}

export interface NewMatchInput {
  seed: number;
  banter: BanterLevel;
  drawsEach: 1 | 2;
  /** 本局单轮作画时长（秒）；缺省为 90。 */
  roundSeconds?: number;
  /** 本局使用的自定义主题词池；缺省使用内置词库。 */
  wordPool?: readonly Word[];
  seats: SeatState[];
  now: number;
}

export function roundSecondsOf(state: Pick<MatchState, 'roundSeconds'>): number {
  const seconds = state.roundSeconds;
  return typeof seconds === 'number' && seconds > 0 ? seconds : ROUND_SECONDS;
}

export function hintSecondsFor(roundSeconds: number): readonly [number, number] {
  const scale = roundSeconds / ROUND_SECONDS;
  return [Math.round(HINT_SECONDS[0] * scale), Math.round(HINT_SECONDS[1] * scale)];
}

export function lookSecondsFor(roundSeconds: number): readonly [number, number, number, number] {
  const scale = roundSeconds / ROUND_SECONDS;
  return [
    Math.round(LOOK_SECONDS[0] * scale),
    Math.round(LOOK_SECONDS[1] * scale),
    Math.round(LOOK_SECONDS[2] * scale),
    Math.round(LOOK_SECONDS[3] * scale),
  ];
}

export function extraSecondsFor(roundSeconds: number): readonly [number, number] {
  const scale = roundSeconds / ROUND_SECONDS;
  return [Math.round(EXTRA_SECONDS[0] * scale), Math.round(EXTRA_SECONDS[1] * scale)];
}

export function extraLatestFor(roundSeconds: number): number {
  return Math.round(EXTRA_LATEST * (roundSeconds / ROUND_SECONDS));
}

// ---------- 时钟 ----------

export function elapsed(clock: Clock, now: number): number {
  return clock.base + (clock.since === null ? 0 : Math.max(0, now - clock.since) / 1000);
}

function running(now: number): Clock {
  return { base: 0, since: now };
}

export function pauseClock(clock: Clock, now: number): Clock {
  return clock.since === null ? clock : { base: elapsed(clock, now), since: null };
}

export function resumeClock(clock: Clock, now: number): Clock {
  return clock.since === null ? { base: clock.base, since: now } : clock;
}

/** 角色画家等模型构思时不计时，作画开始后才走时。 */
function phaseLimit(state: MatchState): number | null {
  const { round } = state;
  if (round.phase === 'drawing') return roundSecondsOf(state);
  if (round.phase === 'reveal') return REVEAL_SECONDS;
  return seat(state, round.painter).kind === 'user' ? CHOOSE_SECONDS : null;
}

export function limitOf(state: MatchState): number | null {
  return phaseLimit(state);
}

// ---------- 开局 ----------

function seat(state: MatchState, id: string): SeatState {
  const found = state.seats.find((item) => item.id === id);
  if (!found) throw new Error(`未知座位：${id}`);
  return found;
}

function emptyTotals(): SeatTotals {
  return { total: 0, firstCorrectCount: 0, correctCount: 0, bestPainter: 0 };
}

/** 一易、一中、一难；同一局内优先不重复，且单轮三个候选词彼此不重复。 */
function pickChoices(rng: RngState, used: ReadonlySet<string>, wordPool?: readonly Word[]): Word[] {
  const catalog = wordPool && wordPool.length >= 3 ? wordPool : WORDS;
  const unused = catalog.filter((word) => !used.has(word.answer));
  const source = unused.length >= 3 ? unused : catalog;
  const chosen = new Set<string>();
  return ([1, 2, 3] as const).map((difficulty) => {
    const remaining = source.filter((word) => !chosen.has(word.answer));
    const tier = remaining.filter((word) => word.difficulty === difficulty);
    const list = tier.length > 0 ? tier : remaining.length > 0 ? remaining : catalog;
    const picked = list[randomInt(rng, 0, list.length - 1)]!;
    chosen.add(picked.answer);
    return picked;
  });
}

function usedAnswers(state: Pick<MatchState, 'history' | 'round'>): Set<string> {
  const used = new Set(state.history.map((entry) => entry.answer));
  for (const word of state.round?.choices ?? []) used.add(word.answer);
  return used;
}

function newRound(
  state: Omit<MatchState, 'round'> & { round?: RoundState },
  index: number,
  now: number,
): RoundState {
  const painter = state.painters[index]!;
  const rng = state.rng;
  const roundSeconds = roundSecondsOf(state);
  const lookSchedule = lookSecondsFor(roundSeconds);
  const choices = pickChoices(
    rng,
    usedAnswers({ history: state.history, round: state.round! }),
    state.wordPool,
  );
  const guessers: Record<string, GuesserState> = {};
  const looks: Record<string, LookState[]> = {};
  for (const item of state.seats) {
    if (item.id === painter) continue;
    guessers[item.id] = { chancesLeft: ANSWER_CHANCES };
    if (item.kind === 'character')
      looks[item.id] = lookSchedule.map((at) => ({
        at: Math.round((at + randomBetween(rng, 0, LOOK_JITTER)) * 10) / 10,
        status: 'waiting' as const,
      }));
  }
  const userPaints = state.seats.find((item) => item.id === painter)?.kind === 'user';
  return {
    index,
    painter,
    phase: 'choosing',
    choices,
    word: null,
    clock: userPaints ? running(now) : { base: 0, since: null },
    drawRequested: false,
    guessers,
    correctCount: 0,
    segments: [],
    extras: {},
    looks,
    feed: [],
    pacing: emptyPacing(),
    userReplies: 0,
    remarkRequested: false,
  };
}

export function requireUserSeat(seats: readonly SeatState[]): string {
  if (seats.length < 2 || seats.length > MAX_SEATS)
    throw new Error(`需要 2 到 ${MAX_SEATS} 个座位`);
  const users = seats.filter((item) => item.kind === 'user');
  if (users.length !== 1) throw new Error('需要且只能有一位用户');
  return users[0]!.id;
}

export function createMatch(input: NewMatchInput): MatchState {
  const userSeat = requireUserSeat(input.seats);
  const rng = createRng(input.seed);
  const order = shuffle(
    rng,
    input.seats.map((item) => item.id),
  );
  const painters = Array.from({ length: input.drawsEach }, () => order).flat();
  const base = {
    version: 1 as const,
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
    painters,
    history: [],
    totals: Object.fromEntries(input.seats.map((item) => [item.id, emptyTotals()])),
    finished: false,
    feedCounter: 0,
  };
  return { ...base, round: newRound(base, 0, input.now) };
}

// ---------- 工具 ----------

function clone(state: MatchState): MatchState {
  return structuredClone(state);
}

function pushFeed(state: MatchState, entry: DistributiveOmit<FeedEntry, 'id'>): void {
  state.feedCounter += 1;
  state.round.feed.push({ ...entry, id: `f${state.feedCounter}` } as FeedEntry);
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export function canGuess(round: RoundState, seatId: string): boolean {
  const guesser = round.guessers[seatId];
  return Boolean(
    round.phase === 'drawing' &&
    guesser &&
    guesser.correctAt === undefined &&
    guesser.chancesLeft > 0,
  );
}

function everyoneResolved(round: RoundState): boolean {
  return Object.values(round.guessers).every(
    (guesser) => guesser.correctAt !== undefined || guesser.chancesLeft === 0,
  );
}

export function drawingElapsed(state: MatchState, now: number): number {
  return state.round.phase === 'drawing'
    ? Math.min(roundSecondsOf(state), elapsed(state.round.clock, now))
    : 0;
}

/** 首次作画（第 0 段）播完的时间。 */
function firstSegmentEnd(round: RoundState): number {
  const first = round.segments[0];
  return first ? first.startAt + first.duration : 0;
}

function segmentsEnd(round: RoundState): number {
  return round.segments.reduce(
    (end, segment) => Math.max(end, segment.startAt + segment.duration),
    0,
  );
}

export function revealedHint(
  round: RoundState,
  at: number,
  roundSeconds = ROUND_SECONDS,
): (string | null)[] {
  const chars = [...(round.word?.answer ?? '')];
  const hints = hintSecondsFor(roundSeconds);
  const shown = hints.filter((second, i) => at >= second && chars.length > i + 1).length;
  return chars.map((char, i) => (i < shown ? char : null));
}

// ---------- 动作 ----------

export type ActionResult<T = undefined> =
  { ok: true; state: MatchState; value: T } | { ok: false; error: RuleError };

export type RuleError =
  'not-your-turn' | 'wrong-phase' | 'timeout' | 'no-chances' | 'invalid' | 'finished';

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

/** 用户画家选词。 */
export function chooseWord(
  state: MatchState,
  seatId: string,
  choice: number,
  now: number,
): ActionResult {
  if (state.finished) return fail('finished');
  const { round } = state;
  if (round.phase !== 'choosing') return fail('wrong-phase');
  if (round.painter !== seatId || seat(state, seatId).kind !== 'user') return fail('not-your-turn');
  const word = round.choices[choice];
  if (!word) return fail('invalid');
  const next = clone(state);
  startDrawing(next, word, now);
  return { ok: true, state: next, value: undefined };
}

function startDrawing(state: MatchState, word: Word, now: number): void {
  state.round.word = word;
  state.round.phase = 'drawing';
  state.round.clock = running(now);
}

export function markDrawRequested(state: MatchState): MatchState {
  const next = clone(state);
  next.round.drawRequested = true;
  return next;
}

/** 角色画家的首次作画返回。choice 是模型选的候选词序号。 */
export function applyAiDrawing(
  state: MatchState,
  input: { round: number; choice: number; duration: number; now: number },
): ActionResult {
  const { round } = state;
  if (round.index !== input.round || round.phase !== 'choosing') return fail('wrong-phase');
  const word = round.choices[input.choice] ?? round.choices[0]!;
  const next = clone(state);
  next.round.segments.push({ index: 0, startAt: 0, duration: input.duration });
  startDrawing(next, word, input.now);
  return { ok: true, state: next, value: undefined };
}

/** 角色作画两次都失败：这一轮跳过，所有人不得分。 */
export function skipRound(state: MatchState, round: number, now: number): ActionResult {
  if (state.round.index !== round || state.round.phase !== 'choosing') return fail('wrong-phase');
  const next = clone(state);
  next.round.word = next.round.choices[0]!;
  next.round.skipped = true;
  enterReveal(next, now);
  return { ok: true, state: next, value: undefined };
}

export type GuessOutcome =
  { kind: 'correct'; points: number; rank: number } | { kind: 'wrong'; chancesLeft: number };

function applyAnswer(
  state: MatchState,
  seatId: string,
  text: string,
  now: number,
  viaChat: boolean,
): GuessOutcome {
  const round = state.round;
  const guesser = round.guessers[seatId]!;
  const at = drawingElapsed(state, now);
  const word = round.word!;
  if (viaChat || isCorrectGuess(text, word.answer, word.aliases)) {
    const rank = round.correctCount + 1;
    round.correctCount = rank;
    guesser.correctAt = Math.round(at * 10) / 10;
    guesser.rank = rank;
    const points = timePoints(at, roundSecondsOf(state)) + rankPoints(rank);
    pushFeed(state, { kind: 'correct', seat: seatId, points, viaChat, at });
    return { kind: 'correct', points, rank };
  }
  guesser.chancesLeft -= 1;
  pushFeed(state, { kind: 'wrong', seat: seatId, text: text.trim(), at });
  if (guesser.chancesLeft === 0) pushFeed(state, { kind: 'out', seat: seatId, at });
  return { kind: 'wrong', chancesLeft: guesser.chancesLeft };
}

/** 任何猜题人从答题出口提交答案。截止之后的答案一律无效。 */
export function guess(
  state: MatchState,
  seatId: string,
  text: string,
  now: number,
): ActionResult<GuessOutcome> {
  if (state.finished) return fail('finished');
  const round = state.round;
  if (round.phase !== 'drawing') return fail(round.phase === 'reveal' ? 'timeout' : 'wrong-phase');
  if (elapsed(round.clock, now) >= roundSecondsOf(state)) return fail('timeout');
  if (round.painter === seatId || !round.guessers[seatId]) return fail('not-your-turn');
  if (!canGuess(round, seatId)) return fail('no-chances');
  const trimmed = text.trim();
  if (!trimmed || [...trimmed].length > MAX_GUESS_CHARS) return fail('invalid');
  const next = clone(state);
  const value = applyAnswer(next, seatId, trimmed, now, false);
  if (everyoneResolved(next.round)) enterReveal(next, now);
  return { ok: true, state: next, value };
}

export type ChatOutcome =
  { kind: 'shown' } | { kind: 'hidden' } | { kind: 'correct'; points: number };

/** 用户从聊天出口发言（设计文档 7.2）。 */
export function userChat(state: MatchState, text: string, now: number): ActionResult<ChatOutcome> {
  if (state.finished) return fail('finished');
  const trimmed = text.trim();
  if (!trimmed || [...trimmed].length > MAX_CHAT_CHARS) return fail('invalid');
  const next = clone(state);
  const round = next.round;
  const seatId = next.userSeat;
  const at = drawingElapsed(next, now);
  const word = round.phase === 'choosing' ? null : round.word;
  if (word && round.phase === 'drawing' && mentionsAnswer(trimmed, word.answer, word.aliases)) {
    if (canGuess(round, seatId) && elapsed(round.clock, now) < roundSecondsOf(next)) {
      const outcome = applyAnswer(next, seatId, trimmed, now, true);
      if (everyoneResolved(next.round)) enterReveal(next, now);
      return {
        ok: true,
        state: next,
        value: { kind: 'correct', points: outcome.kind === 'correct' ? outcome.points : 0 },
      };
    }
    pushFeed(next, { kind: 'hidden', seat: seatId, at });
    return { ok: true, state: next, value: { kind: 'hidden' } };
  }
  pushFeed(next, { kind: 'chat', seat: seatId, text: trimmed, at });
  return { ok: true, state: next, value: { kind: 'shown' } };
}

export type LineOutcome = { kind: 'shown'; text: string } | { kind: 'dropped'; reason: string };

/** 角色的一句台词（来自看图、作画、补笔、聊天或揭晓调用的 say）。 */
export function characterLine(
  state: MatchState,
  seatId: string,
  text: string,
  now: number,
): ActionResult<LineOutcome> {
  if (state.finished) return fail('finished');
  if (seat(state, seatId).kind !== 'character') return fail('invalid');
  const round = state.round;
  // 揭晓阶段答案已公开，不必再隐藏。
  const word = round.phase === 'reveal' ? null : round.word;
  const verdict = checkCharacterLine({
    text,
    seat: seatId,
    at: now / 1000,
    banter: state.banter,
    pacing: round.pacing,
    answer: word?.answer ?? null,
    aliases: word?.aliases ?? [],
    names: Object.fromEntries(state.seats.map((item) => [item.id, item.name])),
  });
  if (verdict.ok === false)
    return { ok: true, state, value: { kind: 'dropped', reason: verdict.reason } };
  const next = clone(state);
  next.round.pacing = recordLine(next.round.pacing, seatId, now / 1000, verdict.mentioned);
  pushFeed(next, { kind: 'chat', seat: seatId, text: verdict.text, at: drawingElapsed(next, now) });
  return { ok: true, state: next, value: { kind: 'shown', text: verdict.text } };
}

export function setBanter(state: MatchState, banter: BanterLevel): MatchState {
  const next = clone(state);
  next.banter = banter;
  return next;
}

export function countUserReply(state: MatchState): MatchState {
  const next = clone(state);
  next.round.userReplies += 1;
  return next;
}

// ---------- 看图与补笔 ----------

export function setLookStatus(
  state: MatchState,
  seatId: string,
  look: number,
  status: LookStatus,
): MatchState {
  const next = clone(state);
  const item = next.round.looks[seatId]?.[look];
  if (item) item.status = status;
  return next;
}

export function setExtraStatus(
  state: MatchState,
  attempt: number,
  status: ExtraStatus,
): MatchState {
  const next = clone(state);
  next.round.extras[String(attempt)] = status;
  return next;
}

/**
 * 补笔返回：画在现有画面上，接在已有时间线后面。
 * 离截止不足 6 秒时丢弃，返回 dropped。
 */
export function applyExtra(
  state: MatchState,
  input: { round: number; attempt: number; duration: number; now: number },
): ActionResult<{ dropped: boolean; segment?: SegmentMeta }> {
  const round = state.round;
  if (round.index !== input.round || round.phase !== 'drawing') return fail('wrong-phase');
  const at = drawingElapsed(state, input.now);
  const startAt = Math.max(at, segmentsEnd(round));
  const next = setExtraStatus(state, input.attempt, 'done');
  if (roundSecondsOf(state) - startAt < EXTRA_MIN_REMAINING)
    return { ok: true, state: next, value: { dropped: true } };
  const segment = {
    index: round.segments.length,
    startAt: Math.round(startAt * 1000) / 1000,
    duration: input.duration,
  };
  next.round.segments.push(segment);
  pushFeed(next, { kind: 'extra', seat: round.painter, at });
  return { ok: true, state: next, value: { dropped: false, segment } };
}

// ---------- 揭晓与推进 ----------

function scoreRound(round: RoundState, roundSeconds: number): Record<string, SeatScore> {
  const scores: Record<string, SeatScore> = {};
  let first: number | undefined;
  for (const [id, guesser] of Object.entries(round.guessers)) {
    if (round.skipped || guesser.correctAt === undefined || guesser.rank === undefined) {
      scores[id] = { time: 0, rank: 0, share: 0, quick: 0, total: 0 };
      continue;
    }
    if (first === undefined || guesser.correctAt < first) first = guesser.correctAt;
    const time = timePoints(guesser.correctAt, roundSeconds);
    const rank = rankPoints(guesser.rank);
    scores[id] = {
      time,
      rank,
      share: 0,
      quick: 0,
      total: time + rank,
      correctAt: guesser.correctAt,
      place: guesser.rank,
    };
  }
  const painter = round.skipped
    ? { share: 0, quickBonus: 0, total: 0 }
    : painterScore(round.correctCount, Object.keys(round.guessers).length, first, roundSeconds);
  scores[round.painter] = {
    time: 0,
    rank: 0,
    share: painter.share,
    quick: painter.quickBonus,
    total: painter.total,
  };
  return scores;
}

function enterReveal(state: MatchState, now: number): void {
  const round = state.round;
  round.phase = 'reveal';
  round.clock = running(now);
  for (const looks of Object.values(round.looks))
    for (const look of looks)
      if (look.status === 'waiting' || look.status === 'snapshot') look.status = 'cancelled';
  for (const [attempt, status] of Object.entries(round.extras))
    if (status === 'snapshot') round.extras[attempt] = 'cancelled';
  const scores = scoreRound(round, roundSecondsOf(state));
  round.scores = scores;
  for (const [id, score] of Object.entries(scores)) {
    const totals = state.totals[id] ?? emptyTotals();
    const fastest =
      score.correctAt !== undefined
        ? Math.min(totals.fastest ?? Infinity, score.correctAt)
        : totals.fastest;
    state.totals[id] = {
      total: totals.total + score.total,
      firstCorrectCount: totals.firstCorrectCount + (score.place === 1 ? 1 : 0),
      correctCount: totals.correctCount + (score.correctAt !== undefined ? 1 : 0),
      bestPainter:
        id === round.painter ? Math.max(totals.bestPainter, score.total) : totals.bestPainter,
      ...(fastest !== undefined ? { fastest } : {}),
    };
  }
}

export function setRemark(
  state: MatchState,
  round: number,
  seatId: string,
  text: string,
): MatchState {
  if (state.round.index !== round || state.round.phase !== 'reveal') return state;
  const next = clone(state);
  next.round.remark = { seat: seatId, text };
  return next;
}

export function markRemarkRequested(state: MatchState): MatchState {
  const next = clone(state);
  next.round.remarkRequested = true;
  return next;
}

function advance(state: MatchState, now: number): void {
  const round = state.round;
  state.history.push({
    round: round.index,
    painter: round.painter,
    answer: round.word?.answer ?? '',
    skipped: Boolean(round.skipped),
    segments: round.segments,
    scores: round.scores ?? {},
  });
  if (round.index + 1 >= state.painters.length) {
    state.finished = true;
    return;
  }
  state.round = newRound(state, round.index + 1, now);
}

/**
 * 按时间推进：选词超时、作画截止、揭晓结束。界面定时调用；
 * 早到的推进不会改变状态（后台用自己的时钟判断）。
 */
export function tick(state: MatchState, now: number): MatchState {
  if (state.finished) return state;
  let next: MatchState | undefined;
  const ensure = () => (next ??= clone(state));
  for (let guard = 0; guard < 4; guard += 1) {
    const current = next ?? state;
    const round = current.round;
    const spent = elapsed(round.clock, now);
    if (round.phase === 'choosing') {
      if (
        current.seats.find((item) => item.id === round.painter)?.kind !== 'user' ||
        spent < CHOOSE_SECONDS
      )
        break;
      const draft = ensure();
      // 用户超时未选：随机选易词（候选词第 0 个就是易词）。
      startDrawing(draft, draft.round.choices[0]!, now);
      continue;
    }
    if (round.phase === 'drawing') {
      const roundSeconds = roundSecondsOf(current);
      if (spent < roundSeconds) break;
      const draft = ensure();
      draft.round.clock = { base: roundSeconds, since: null };
      enterReveal(draft, now);
      continue;
    }
    if (spent < REVEAL_SECONDS) break;
    const draft = ensure();
    advance(draft, now);
    if (draft.finished) break;
  }
  return next ?? state;
}

export function pause(state: MatchState, now: number): MatchState {
  const next = clone(state);
  next.round.clock = pauseClock(next.round.clock, now);
  // 中止的调用不消耗机会：进行中的看图回到等待，补笔视为取消。
  for (const looks of Object.values(next.round.looks))
    for (const look of looks)
      if (look.status === 'snapshot' || look.status === 'calling') look.status = 'waiting';
  for (const [attempt, status] of Object.entries(next.round.extras))
    if (status === 'snapshot' || status === 'calling') next.round.extras[attempt] = 'cancelled';
  if (next.round.phase === 'choosing' && seat(next, next.round.painter).kind === 'character')
    next.round.drawRequested = false;
  if (next.round.phase === 'reveal' && !next.round.remark) next.round.remarkRequested = true;
  return next;
}

export function resume(state: MatchState, now: number): MatchState {
  const next = clone(state);
  const waitingForAi =
    next.round.phase === 'choosing' && seat(next, next.round.painter).kind === 'character';
  if (!waitingForAi) next.round.clock = resumeClock(next.round.clock, now);
  return next;
}

// ---------- 待办 ----------

export type DueTask =
  | { kind: 'draw'; round: number }
  | { kind: 'look'; round: number; seat: string; look: number; dueAt: number }
  | { kind: 'extra'; round: number; attempt: number }
  | { kind: 'remark'; round: number };

/** 当前需要后台去做的事：首次作画、看图、补笔、揭晓感想。 */
export function dueTasks(state: MatchState, now: number): DueTask[] {
  if (state.finished) return [];
  const round = state.round;
  const tasks: DueTask[] = [];
  const painter = seat(state, round.painter);
  if (round.phase === 'choosing') {
    if (painter.kind === 'character' && !round.drawRequested)
      tasks.push({ kind: 'draw', round: round.index });
    return tasks;
  }
  if (round.phase === 'reveal') {
    if (!round.remarkRequested && !round.skipped && state.banter > 0)
      tasks.push({ kind: 'remark', round: round.index });
    return tasks;
  }
  const at = drawingElapsed(state, now);
  for (const [seatId, looks] of Object.entries(round.looks)) {
    if (!canGuess(round, seatId)) continue;
    if (looks.some((look) => look.status === 'snapshot' || look.status === 'calling')) continue;
    const index = looks.findIndex((look) => look.status === 'waiting' && look.at <= at);
    if (index >= 0)
      tasks.push({
        kind: 'look',
        round: round.index,
        seat: seatId,
        look: index,
        dueAt: looks[index]!.at,
      });
  }
  if (painter.kind === 'character' && !everyoneResolved(round) && at >= firstSegmentEnd(round)) {
    const busy = Object.values(round.extras).some(
      (status) => status === 'snapshot' || status === 'calling',
    );
    const roundSeconds = roundSecondsOf(state);
    const extraSchedule = extraSecondsFor(roundSeconds);
    const extraLatest = extraLatestFor(roundSeconds);
    extraSchedule.forEach((second, i) => {
      const attempt = i + 1;
      if (busy || round.extras[String(attempt)] !== undefined || at < second) return;
      if (i > 0 && round.extras['1'] === undefined) return;
      if (at > extraLatest) return;
      tasks.push({ kind: 'extra', round: round.index, attempt });
    });
    // 晚于截止前补笔窗口还没发起的补笔直接取消。
  }
  return tasks;
}

/** 补笔窗口过后仍未发起的补笔标为取消，避免之后再触发。 */
export function expireExtras(state: MatchState, now: number): MatchState {
  const round = state.round;
  if (
    round.phase !== 'drawing' ||
    drawingElapsed(state, now) <= extraLatestFor(roundSecondsOf(state))
  )
    return state;
  const pending = [1, 2].filter((attempt) => round.extras[String(attempt)] === undefined);
  if (pending.length === 0) return state;
  const next = clone(state);
  for (const attempt of pending) next.round.extras[String(attempt)] = 'cancelled';
  return next;
}

export function seatOf(state: MatchState, id: string): SeatState {
  return seat(state, id);
}

export { revealedHint as hintFor };
