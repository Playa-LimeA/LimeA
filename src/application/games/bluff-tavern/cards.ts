import {
  FACE_COUNT,
  FACES,
  HAND_SIZE,
  MAX_LINE_CHARS,
  MAX_PLAY,
  REVEAL_FALLBACK_SECONDS,
  TURN_FALLBACK_SECONDS,
  TURN_SECONDS,
  WILD_COUNT,
  type BluffTotals,
  type Face,
  type GameCount,
} from '../../../shared/games/bluff-tavern/scoring.ts';
import { hitsBlockedWord, truncateChars } from '../kernel/character-lines.ts';
import { nextRandom, randomInt, shuffle, type RngState } from '../kernel/rng.ts';
import { drawLimits, penalize, settleGame, type Custody } from './custody.ts';

/**
 * 谎言监狱（代码里沿用立项名 bluff-tavern）说谎牌模式的纯函数规则。
 * 时间与随机数由调用方传入，不读时钟、不访问数据库、不调用模型。
 */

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
  /** 正在走时的起点（毫秒时间戳）；未开始或暂停时为 null。 */
  since: number | null;
}

export interface Card {
  /** 每轮发牌时随机分配的不透明编号，与牌面、与上一轮都无关。 */
  id: string;
  face: Face;
}

export interface PlayEntry {
  id: number;
  seat: string;
  cards: Card[];
  lineId?: number;
}

export interface Line {
  id: number;
  seat: string;
  kind: 'play' | 'challenge' | 'react';
  text: string;
}

export type ReactionStatus = 'waiting' | 'calling' | 'done' | 'dropped';

export interface RevealState {
  /** 这次翻牌的编号，与拍桌那一手的回合编号相同。 */
  id: number;
  accused: string;
  challenger: string;
  cards: Card[];
  lie: boolean;
  loser: string;
  /** 受罚前的章数，反应提示词只用它，不提前说出罚的结果。 */
  stampsBefore: number;
  stamps: number;
  jailed: boolean;
  challengeLineId?: number;
  reactions: Record<string, { status: ReactionStatus; lineId?: number }>;
  /** 翻牌阶段的停表时钟：界面 60 秒没发 reveal-shown 时后台自行继续。 */
  clock: Clock;
}

export interface UserTurnState {
  id: number;
  shown: boolean;
  clock: Clock;
  waitClock: Clock;
}

export interface Stats {
  plays: number;
  challenged: number;
  caught: number;
  calls: number;
  hits: number;
}

/** 已结束的一轮，只含公开信息，供角色回看。 */
export interface RoundSummary {
  round: number;
  target: Face;
  plays: { seat: string; count: number }[];
  accused: string;
  challenger: string;
  faces: Face[];
  lie: boolean;
  loser: string;
  jailed: boolean;
}

export interface GameState {
  index: number;
  wild: Face;
  custody: Custody;
  round: number;
  target: Face;
  dealt: Record<string, number>;
  hands: Record<string, Card[]>;
  pile: PlayEntry[];
  turnSeat: string;
  turnId: number;
  stage: 'turn' | 'reveal' | 'settled';
  /** 已发出、结果未到的角色出牌调用；先持久记录，崩溃后据此由决策器落地。 */
  turnCalling: { seat: string; turn: number } | null;
  userTurn: UserTurnState | null;
  reveal: RevealState | null;
  stats: Record<string, Stats>;
  history: RoundSummary[];
  lines: Line[];
  winner: string | null;
}

export interface MatchState {
  version: 1;
  seats: SeatState[];
  userSeat: string;
  gameCount: GameCount;
  rng: RngState;
  /** 全场累计的轮序号，用作模型调用记录的 round。 */
  totalRounds: number;
  nextTurnId: number;
  nextLineId: number;
  game: GameState;
  totals: Record<string, BluffTotals>;
  winners: string[];
  finished: boolean;
}

export type Move = { action: 'play'; cards: string[] } | { action: 'challenge' };

export type ActionResult =
  | { ok: true; state: MatchState }
  | { ok: false; error: 'timeout' | 'not-your-turn' | 'invalid' | 'finished' };

function clone(state: MatchState): MatchState {
  return structuredClone(state);
}

function pick<T>(rng: RngState, items: readonly T[]): T {
  return items[randomInt(rng, 0, items.length - 1)]!;
}

// ---------- 时钟 ----------

export function elapsed(clock: Clock, now: number): number {
  return clock.base + (clock.since === null ? 0 : Math.max(0, now - clock.since) / 1000);
}

function pauseClock(clock: Clock, now: number): Clock {
  return clock.since === null ? clock : { base: elapsed(clock, now), since: null };
}

function resumeClock(clock: Clock, now: number): Clock {
  return clock.since === null ? { base: clock.base, since: now } : clock;
}

// ---------- 查询 ----------

export function seatOf(state: Pick<MatchState, 'seats'>, id: string): SeatState {
  const seat = state.seats.find((item) => item.id === id);
  if (!seat) throw new Error(`unknown seat ${id}`);
  return seat;
}

export function isTrue(card: Card | Face, game: Pick<GameState, 'target' | 'wild'>): boolean {
  const face = typeof card === 'string' ? card : card.face;
  return face === game.target || face === game.wild;
}

function free(game: GameState, seat: string): boolean {
  return !game.custody.jailed.includes(seat);
}

/** 当前轮到的人能做什么：只剩他手里有牌时只能拍桌；本轮第一手不能拍桌。 */
export function turnOptions(game: GameState): { canPlay: boolean; canChallenge: boolean } {
  if (game.stage !== 'turn') return { canPlay: false, canChallenge: false };
  const others = Object.entries(game.hands).some(
    ([seat, hand]) => seat !== game.turnSeat && free(game, seat) && hand.length > 0,
  );
  return { canPlay: others, canChallenge: game.pile.length > 0 };
}

/** 从 from 的下一位开始，按座位顺序找第一个满足条件的人。 */
function nextSeat(
  state: MatchState,
  from: string,
  accept: (seat: string) => boolean,
): string | undefined {
  const ids = state.seats.map((seat) => seat.id);
  const start = ids.indexOf(from);
  for (let step = 1; step <= ids.length; step += 1) {
    const id = ids[(start + step) % ids.length]!;
    if (accept(id)) return id;
  }
  return undefined;
}

// ---------- 开局与发牌 ----------

function opaqueIds(rng: RngState, count: number): string[] {
  const ids = new Set<string>();
  while (ids.size < count)
    ids.add(
      Math.floor(nextRandom(rng) * 36 ** 4)
        .toString(36)
        .padStart(4, '0'),
    );
  return [...ids];
}

function emptyStats(): Stats {
  return { plays: 0, challenged: 0, caught: 0, calls: 0, hits: 0 };
}

function deal(state: MatchState, starter: string, now: number): void {
  const { game, rng } = state;
  const others = FACES.filter((face) => face !== game.wild);
  const faces = shuffle(rng, [
    ...Array.from({ length: WILD_COUNT }, () => game.wild),
    ...others.flatMap((face) => Array.from({ length: FACE_COUNT }, () => face)),
  ]);
  const ids = opaqueIds(rng, faces.length);
  const deck = faces.map((face, index) => ({ id: ids[index]!, face }));
  game.hands = {};
  game.dealt = {};
  for (const seat of state.seats) {
    const hand = free(game, seat.id) ? deck.splice(0, HAND_SIZE) : [];
    game.hands[seat.id] = hand;
    game.dealt[seat.id] = hand.length;
  }
  game.round += 1;
  state.totalRounds += 1;
  game.target = pick(rng, others);
  game.pile = [];
  game.reveal = null;
  game.turnCalling = null;
  game.stage = 'turn';
  startTurn(state, starter, now);
}

function startTurn(state: MatchState, seat: string, now: number): void {
  const { game } = state;
  game.turnSeat = seat;
  game.turnId = state.nextTurnId;
  state.nextTurnId += 1;
  game.userTurn =
    seat === state.userSeat
      ? {
          id: game.turnId,
          shown: false,
          clock: { base: 0, since: null },
          waitClock: { base: 0, since: now },
        }
      : null;
}

function startGame(state: MatchState, index: number, now: number): void {
  const { rng, seats } = state;
  const wild = pick(rng, FACES);
  state.game = {
    index,
    wild,
    custody: drawLimits(
      rng,
      seats.map((seat) => seat.id),
    ),
    round: 0,
    target: wild,
    dealt: {},
    hands: {},
    pile: [],
    turnSeat: seats[0]!.id,
    turnId: 0,
    stage: 'turn',
    turnCalling: null,
    userTurn: null,
    reveal: null,
    stats: Object.fromEntries(seats.map((seat) => [seat.id, emptyStats()])),
    history: [],
    lines: [],
    winner: null,
  };
  deal(state, pick(rng, seats).id, now);
}

export function createMatch(input: {
  seed: number;
  seats: SeatState[];
  gameCount: GameCount;
  now: number;
}): MatchState {
  const user = input.seats.find((seat) => seat.kind === 'user');
  if (!user || input.seats.length < 2 || input.seats.length > 4) throw new Error('invalid seats');
  const state = {
    version: 1,
    seats: input.seats,
    userSeat: user.id,
    gameCount: input.gameCount,
    rng: { seed: input.seed >>> 0 },
    totalRounds: 0,
    nextTurnId: 1,
    nextLineId: 1,
    totals: Object.fromEntries(input.seats.map((seat) => [seat.id, { wins: 0, stamps: 0 }])),
    winners: [],
    finished: false,
  } as unknown as MatchState;
  startGame(state, 0, input.now);
  return state;
}

// ---------- 台词 ----------

/** 角色台词：命中屏蔽词丢弃，超长截断。返回 null 表示不说话。 */
export function cleanLine(text: string | undefined | null): string | null {
  const trimmed = text?.trim();
  if (!trimmed || hitsBlockedWord(trimmed)) return null;
  return truncateChars(trimmed, MAX_LINE_CHARS);
}

function pushLine(
  state: MatchState,
  seat: string,
  kind: Line['kind'],
  text: string | null,
): number | undefined {
  if (!text) return undefined;
  const id = state.nextLineId;
  state.nextLineId += 1;
  state.game.lines.push({ id, seat, kind, text });
  return id;
}

/** 决策器代行时的中性台词，和角色台词一样显示、朗读，不让人从“没台词”认出代行。 */
const NEUTRAL_LINES = [
  '就这些。',
  '跟上。',
  '你们看着办。',
  '我出完了。',
  '轮到下一位。',
  '不多说。',
  '放这儿了。',
  '慢慢猜。',
  '老规矩。',
  '下一个。',
];

// ---------- 行动 ----------

function doPlay(state: MatchState, seat: string, ids: string[], line: string | null): boolean {
  const { game } = state;
  if (game.stage !== 'turn' || game.turnSeat !== seat || !turnOptions(game).canPlay) return false;
  if (ids.length < 1 || ids.length > MAX_PLAY || new Set(ids).size !== ids.length) return false;
  const hand = game.hands[seat] ?? [];
  const cards = ids.map((id) => hand.find((card) => card.id === id));
  if (cards.some((card) => !card)) return false;
  game.hands[seat] = hand.filter((card) => !ids.includes(card.id));
  const lineId = pushLine(state, seat, 'play', line);
  game.pile.push({
    id: game.turnId,
    seat,
    cards: cards as Card[],
    ...(lineId ? { lineId } : {}),
  });
  game.stats[seat]!.plays += 1;
  game.turnCalling = null;
  const next = nextSeat(state, seat, (id) => free(game, id) && (game.hands[id]?.length ?? 0) > 0);
  // 下一位由 apply 调 startTurn 正式开始（需要 now 来开用户的等待时钟）。
  game.turnSeat = next ?? seat;
  return true;
}

function doChallenge(state: MatchState, seat: string, line: string | null, now: number): boolean {
  const { game } = state;
  if (game.stage !== 'turn' || game.turnSeat !== seat || !turnOptions(game).canChallenge)
    return false;
  const last = game.pile[game.pile.length - 1]!;
  const lie = last.cards.some((card) => !isTrue(card, game));
  const loser = lie ? last.seat : seat;
  const before = game.custody.stamps[loser] ?? 0;
  const { custody, jailed } = penalize(game.custody, loser);
  game.custody = custody;
  state.totals[loser]!.stamps += 1;
  const accusedStats = game.stats[last.seat]!;
  accusedStats.challenged += 1;
  if (lie) accusedStats.caught += 1;
  const callerStats = game.stats[seat]!;
  callerStats.calls += 1;
  if (lie) callerStats.hits += 1;
  const challengeLineId = pushLine(state, seat, 'challenge', line);
  const reactions: RevealState['reactions'] = {};
  for (const id of new Set([last.seat, seat]))
    if (seatOf(state, id).kind === 'character') reactions[id] = { status: 'waiting' };
  game.reveal = {
    id: game.turnId,
    accused: last.seat,
    challenger: seat,
    cards: last.cards,
    lie,
    loser,
    stampsBefore: before,
    stamps: before + 1,
    jailed,
    ...(challengeLineId ? { challengeLineId } : {}),
    reactions,
    clock: { base: 0, since: now },
  };
  game.history.push({
    round: game.round,
    target: game.target,
    plays: game.pile.map((entry) => ({ seat: entry.seat, count: entry.cards.length })),
    accused: last.seat,
    challenger: seat,
    faces: last.cards.map((card) => card.face),
    lie,
    loser,
    jailed,
  });
  game.stage = 'reveal';
  game.userTurn = null;
  game.turnCalling = null;
  return true;
}

function apply(state: MatchState, seat: string, move: Move, line: string | null, now: number) {
  const ok =
    move.action === 'play'
      ? doPlay(state, seat, move.cards, line)
      : doChallenge(state, seat, line, now);
  if (ok && state.game.stage === 'turn') startTurn(state, state.game.turnSeat, now);
  return ok;
}

/** 本地决策器（设计 4.3）：必须拍桌时拍桌；否则扣 1 张，3/10 的概率扣 2 张，有真牌时 3/4 扣真牌。 */
export function fallbackMove(state: MatchState): { move: Move; line: string } {
  const { game, rng } = state;
  const line = pick(rng, NEUTRAL_LINES);
  const options = turnOptions(game);
  if (!options.canPlay) return { move: { action: 'challenge' }, line };
  const hand = game.hands[game.turnSeat] ?? [];
  const honest = hand.filter((card) => isTrue(card, game));
  const count = Math.min(hand.length, nextRandom(rng) < 0.3 ? 2 : 1);
  const source = honest.length >= count && nextRandom(rng) < 0.75 ? honest : hand;
  return {
    move: {
      action: 'play',
      cards: shuffle(rng, source)
        .slice(0, count)
        .map((c) => c.id),
    },
    line,
  };
}

function isUserTurnExpired(turn: UserTurnState, now: number): boolean {
  if (turn.shown) return elapsed(turn.clock, now) >= TURN_SECONDS;
  const wait = elapsed(turn.waitClock, now);
  if (wait < TURN_FALLBACK_SECONDS) return false;
  return turn.clock.base + (wait - TURN_FALLBACK_SECONDS) >= TURN_SECONDS;
}

/** 用户出牌或拍桌。 */
export function submitUserMove(state: MatchState, move: Move, now: number): ActionResult {
  if (state.finished) return { ok: false, error: 'finished' };
  const { game, userSeat } = state;
  if (game.stage !== 'turn' || game.turnSeat !== userSeat || !game.userTurn)
    return { ok: false, error: 'not-your-turn' };
  if (isUserTurnExpired(game.userTurn, now)) return { ok: false, error: 'timeout' };
  const next = clone(state);
  return apply(next, userSeat, move, null, now)
    ? { ok: true, state: next }
    : { ok: false, error: 'invalid' };
}

/** 界面真正显示出用户的操作区后上报，开始用户这一手的倒计时。 */
export function markTurnShown(state: MatchState, turnId: number, now: number): MatchState {
  const turn = state.game.userTurn;
  if (state.finished || !turn || turn.id !== turnId || turn.shown) return state;
  const next = clone(state);
  const target = next.game.userTurn!;
  target.shown = true;
  target.clock = resumeClock(target.clock, now);
  target.waitClock = pauseClock(target.waitClock, now);
  return next;
}

// ---------- 角色调用 ----------

export type DueWork =
  { kind: 'turn'; seat: string; turn: number } | { kind: 'react'; reveal: number; seats: string[] };

export function dueWork(state: MatchState): DueWork | null {
  if (state.finished) return null;
  const { game } = state;
  if (game.stage === 'turn') {
    if (game.turnCalling || seatOf(state, game.turnSeat).kind !== 'character') return null;
    return { kind: 'turn', seat: game.turnSeat, turn: game.turnId };
  }
  if (game.stage === 'reveal' && game.reveal) {
    const seats = Object.entries(game.reveal.reactions)
      .filter(([, item]) => item.status === 'waiting')
      .map(([seat]) => seat);
    return seats.length > 0 ? { kind: 'react', reveal: game.reveal.id, seats } : null;
  }
  return null;
}

/** 发起出牌调用前先记下意图。 */
export function markTurnCalling(state: MatchState, seat: string, turn: number): MatchState {
  const next = clone(state);
  next.game.turnCalling = { seat, turn };
  return next;
}

export function markReactionsCalling(state: MatchState, seats: readonly string[]): MatchState {
  const next = clone(state);
  for (const seat of seats) {
    const item = next.game.reveal?.reactions[seat];
    if (item?.status === 'waiting') item.status = 'calling';
  }
  return next;
}

/**
 * 角色出牌结果落地：只接受标记里的这一手。move 为 null 或不合法时交给决策器。
 * 返回 null 表示这是迟到的旧结果，丢弃。
 */
export function applyCharacterMove(
  state: MatchState,
  seat: string,
  turn: number,
  move: Move | null,
  line: string | null,
  now: number,
): { state: MatchState; fallback: boolean } | null {
  const calling = state.game.turnCalling;
  if (state.finished || !calling || calling.seat !== seat || calling.turn !== turn) return null;
  const next = clone(state);
  if (move && apply(next, seat, move, cleanLine(line), now))
    return { state: next, fallback: false };
  const retry = clone(state);
  const fallback = fallbackMove(retry);
  apply(retry, seat, fallback.move, fallback.line, now);
  return { state: retry, fallback: true };
}

/** 反应台词落地：只接受这一次翻牌里还在调用中的座位。 */
export function applyReaction(
  state: MatchState,
  reveal: number,
  seat: string,
  text: string | null,
): MatchState | null {
  const item = state.game.reveal?.reactions[seat];
  if (
    state.game.stage !== 'reveal' ||
    state.game.reveal?.id !== reveal ||
    item?.status !== 'calling'
  )
    return null;
  const next = clone(state);
  const lineId = pushLine(next, seat, 'react', cleanLine(text));
  next.game.reveal!.reactions[seat] = {
    status: lineId ? 'done' : 'dropped',
    ...(lineId ? { lineId } : {}),
  };
  return next;
}

// ---------- 翻牌之后 ----------

function dropReactions(reveal: RevealState): void {
  for (const item of Object.values(reveal.reactions))
    if (item.status === 'waiting' || item.status === 'calling') item.status = 'dropped';
}

function finishReveal(state: MatchState, now: number): void {
  const { game } = state;
  const reveal = game.reveal!;
  dropReactions(reveal);
  const remaining = state.seats.filter((seat) => free(game, seat.id));
  if (remaining.length <= 1) {
    const winner = remaining[0]?.id ?? reveal.challenger;
    game.winner = winner;
    game.stage = 'settled';
    game.userTurn = null;
    settleGame(state.totals, winner);
    state.winners.push(winner);
    if (game.index + 1 >= state.gameCount) state.finished = true;
    return;
  }
  const starter = free(game, reveal.loser)
    ? reveal.loser
    : nextSeat(state, reveal.loser, (id) => free(game, id))!;
  deal(state, starter, now);
}

/** 界面播完这一次翻牌后上报；之后才判定开下一轮、进入一局结算或整场结束。 */
export function markRevealShown(state: MatchState, reveal: number, now: number): MatchState {
  if (state.finished || state.game.stage !== 'reveal' || state.game.reveal?.id !== reveal)
    return state;
  const next = clone(state);
  finishReveal(next, now);
  return next;
}

/** 一局结算后开下一局。 */
export function nextGame(state: MatchState, now: number): ActionResult {
  if (state.finished || state.game.stage !== 'settled') return { ok: false, error: 'invalid' };
  const next = clone(state);
  startGame(next, state.game.index + 1, now);
  return { ok: true, state: next };
}

/** 推进时间：用户这一手的兜底与超时，翻牌阶段的 60 秒兜底。 */
export function tick(state: MatchState, now: number): MatchState {
  if (state.finished) return state;
  const { game } = state;
  if (game.stage === 'reveal' && game.reveal) {
    if (elapsed(game.reveal.clock, now) < REVEAL_FALLBACK_SECONDS) return state;
    const next = clone(state);
    finishReveal(next, now);
    return next;
  }
  const turn = game.userTurn;
  if (game.stage !== 'turn' || !turn || !isUserTurnExpired(turn, now)) return state;
  const next = clone(state);
  const { move } = fallbackMove(next);
  apply(next, state.userSeat, move, null, now);
  return next;
}

// ---------- 暂停与恢复 ----------

/** 正常暂停：停表；中止的出牌调用清掉标记，恢复后重新发起；未完成的反应丢弃。 */
export function pause(state: MatchState, now: number): MatchState {
  const next = clone(state);
  const { game } = next;
  if (game.userTurn) {
    if (game.userTurn.shown) game.userTurn.clock = pauseClock(game.userTurn.clock, now);
    else game.userTurn.waitClock = pauseClock(game.userTurn.waitClock, now);
  }
  if (game.reveal) {
    game.reveal.clock = pauseClock(game.reveal.clock, now);
    dropReactions(game.reveal);
  }
  game.turnCalling = null;
  return next;
}

export function resume(state: MatchState, now: number): MatchState {
  const next = clone(state);
  const { game } = next;
  if (game.userTurn) {
    if (game.userTurn.shown) game.userTurn.clock = resumeClock(game.userTurn.clock, now);
    else game.userTurn.waitClock = resumeClock(game.userTurn.waitClock, now);
  }
  if (game.reveal && game.stage === 'reveal')
    game.reveal.clock = resumeClock(game.reveal.clock, now);
  return next;
}

/** 崩溃恢复（设计 6.5）：有出牌调用标记时由决策器落地这一手，未完成的反应丢弃，然后暂停。 */
export function recover(state: MatchState, now: number): MatchState {
  if (state.finished) return state;
  const calling = state.game.turnCalling;
  let next = state;
  if (calling) {
    const applied = applyCharacterMove(state, calling.seat, calling.turn, null, null, now);
    if (applied) next = applied.state;
  }
  return pause(next, now);
}
