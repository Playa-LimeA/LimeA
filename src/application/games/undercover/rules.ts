import { mentionsAnswer } from '../../../shared/games/text-match.ts';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  checkWinner,
  scoreGame,
  undercoverCount,
  type GameScore,
  type Side,
} from '../../../shared/games/undercover/scoring.ts';
import { hitsBlockedWord, truncateChars } from '../kernel/character-lines.ts';
import { createRng, randomInt, shuffle, type RngState } from '../kernel/rng.ts';
import { WORD_PAIRS, type WordPair } from './words.ts';

/**
 * 谁是卧底纯函数规则：时间与随机数由调用方传入，不读时钟、不访问数据库、不调用模型。
 */

export const MAX_DESCRIBE_CHARS = 30;
export const MAX_STATEMENT_CHARS = 40;
export const MAX_TIE_CHARS = 30;
export const MAX_REASON_CHARS = 30;

export const USER_TURN_LIMIT_SECONDS = {
  describe: 60,
  statement: 30,
  tie: 30,
  vote: 30,
  revote: 30,
} as const;

/** 界面迟迟未发 turn-shown 时的后台兜底等待时长（秒）。 */
export const USER_TURN_FALLBACK_SECONDS = 180;

export type ActiveStage = 'describe' | 'statement' | 'vote' | 'tie' | 'revote';
export type Stage = ActiveStage | 'settled';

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

export interface UserTurnState {
  /** 整场内递增的步骤编号，供 turn-shown 对齐。 */
  id: number;
  stage: ActiveStage;
  limitSeconds: number;
  shown: boolean;
  clock: Clock;
  waitClock: Clock;
}

export type LogEntry =
  | {
      id: number;
      round: number;
      kind: 'describe' | 'statement' | 'tie';
      seat: string;
      text: string | null;
    }
  | {
      id: number;
      round: number;
      kind: 'vote';
      seat: string;
      target: string | null;
      text: string | null;
    }
  | { id: number; round: number; kind: 'out'; seat: string; role: Side }
  | { id: number; round: number; kind: 'none' }
  | { id: number; round: number; kind: 'tied'; seats: string[] };

export interface PendingVote {
  target: string | null;
  reason: string | null;
}

export interface SingleGameState {
  index: number;
  pairId: string;
  civilianWord: string;
  undercoverWord: string;
  undercover: string[];
  alive: string[];
  out: Record<string, { role: Side; round: number }>;
  round: number;
  /** 本轮首位描述者在 seats 中的下标，供下一轮顺延。 */
  firstSpeakerIndex: number;
  /** 本轮存活玩家的描述/发言顺序。 */
  roundOrder: string[];
  stage: Stage;
  /** 描述、发言、平票补充阶段尚未完成的座位队列（首项为当前发言人）。 */
  queue: string[];
  /** 当前队列首位的角色调用是否已发出（崩溃恢复据此落地）。 */
  speakerCalling: boolean;
  /** 本轮平票的座位（按座位顺序）。 */
  tied: string[];
  /** 投票/重投阶段本轮有资格投票的座位。 */
  voters: string[];
  /** 投票/重投阶段已收到的秘密选票（到齐前不公开）。 */
  pendingVotes: Record<string, PendingVote>;
  /** 投票/重投阶段已发出调用但尚未回传的角色座位（崩溃恢复据此落地）。 */
  votingCalling: string[];
  /** 本局全部已公开的投票记录，用于结算投中卧底加分。 */
  voteHistory: { voter: string; target: string | null }[];
  /** 轮到用户操作时的计时状态。 */
  userTurn: UserTurnState | null;
  log: LogEntry[];
  nextLogId: number;
  winner: Side | null;
  scores: Record<string, GameScore> | null;
}

export interface PlayerTotals {
  total: number;
  wins: number;
  hits: number;
}

export interface CompletedGame {
  index: number;
  pairId: string;
  civilianWord: string;
  undercoverWord: string;
  undercover: string[];
  winner: Side;
  scores: Record<string, GameScore>;
}

export interface MatchState {
  version: 1;
  rng: RngState;
  gameCount: 1 | 2 | 3 | 4;
  /** 本场固化的主题词对池；使用内置词对库时不存。 */
  wordPool?: WordPair[];
  seats: SeatState[];
  userSeat: string;
  usedPairs: string[];
  /** 全场累计轮序号（从 0 开始一直往上数），用于 game_model_calls.round。 */
  totalRounds: number;
  turnCounter: number;
  game: SingleGameState;
  history: CompletedGame[];
  totals: Record<string, PlayerTotals>;
  finished: boolean;
}

export interface NewMatchInput {
  seed: number;
  gameCount: 1 | 2 | 3 | 4;
  /** 本场使用的自定义主题词对池；缺省使用内置词对库。 */
  wordPool?: readonly WordPair[];
  seats: SeatState[];
  now: number;
}

export type RuleError =
  | 'finished'
  | 'wrong-phase'
  | 'not-your-turn'
  | 'timeout'
  | 'own-word'
  | 'blocked'
  | 'empty'
  | 'cannot-skip'
  | 'invalid';

export type ActionResult<T = undefined> =
  { ok: true; state: MatchState; value: T } | { ok: false; error: RuleError };

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

function clone(state: MatchState): MatchState {
  return structuredClone(state);
}

// ---------- 时钟 ----------

export function elapsed(clock: Clock, now: number): number {
  return clock.base + (clock.since === null ? 0 : Math.max(0, now - clock.since) / 1000);
}

export function pauseClock(clock: Clock, now: number): Clock {
  return clock.since === null ? clock : { base: elapsed(clock, now), since: null };
}

export function resumeClock(clock: Clock, now: number): Clock {
  return clock.since === null ? { base: clock.base, since: now } : clock;
}

// ---------- 查询辅助 ----------

export function seatOf(state: Pick<MatchState, 'seats'>, id: string): SeatState {
  const found = state.seats.find((item) => item.id === id);
  if (!found) throw new Error(`未知座位：${id}`);
  return found;
}

export function roleOf(game: Pick<SingleGameState, 'undercover'>, seatId: string): Side {
  return game.undercover.includes(seatId) ? 'undercover' : 'civilian';
}

export function wordOf(
  game: Pick<SingleGameState, 'undercover' | 'civilianWord' | 'undercoverWord'>,
  seatId: string,
): string {
  return roleOf(game, seatId) === 'undercover' ? game.undercoverWord : game.civilianWord;
}

export function otherWordOf(
  game: Pick<SingleGameState, 'undercover' | 'civilianWord' | 'undercoverWord'>,
  seatId: string,
): string {
  return roleOf(game, seatId) === 'undercover' ? game.civilianWord : game.undercoverWord;
}

export function candidatesFor(game: SingleGameState, voter: string): string[] {
  if (game.stage === 'revote') return game.tied.filter((id) => id !== voter);
  return game.alive.filter((id) => id !== voter);
}

// ---------- 文本清洗 ----------

/**
 * 有的模型会把整段 JSON 再塞进字段里，例如 text 的值是 `{"text": "……"}`。
 * 这里把外面那层剥掉，只留下真正要说的话；剥不出来就原样返回。
 */
export function unwrapNestedField(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object') {
      const value = Object.values(parsed as Record<string, unknown>).find(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
      if (value) return unwrapNestedField(value);
    }
  } catch {
    // 不是完整的 JSON（比如被截断），按下面的规则剥。
  }
  const match = /^\{\s*"[A-Za-z_]{1,16}"\s*:\s*"([\s\S]*?)"?\s*\}?\s*$/.exec(trimmed);
  return match?.[1] ? match[1].replace(/\\"/g, '"').trim() : trimmed;
}

const SENTENCE_BREAKS = '。！？!?；;，,、…';

/** 超过字数上限时尽量在标点处断开，不在半句话中间截。 */
export function clampSpeech(text: string, maxChars: number): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  const head = chars.slice(0, maxChars);
  for (let index = head.length - 1; index >= Math.floor(maxChars * 0.5); index -= 1) {
    if (SENTENCE_BREAKS.includes(head[index]!)) {
      const cut = head.slice(0, index + 1).join('');
      // 停在逗号、顿号上时换成句号，读起来像说完了一句。
      return /[，,、]$/.test(cut) ? `${cut.slice(0, -1)}。` : cut;
    }
  }
  return `${head.slice(0, maxChars - 1).join('')}…`;
}

export type CharacterTextVerdict =
  { ok: true; text: string } | { ok: false; reason: 'empty' | 'own-word' | 'blocked' };

export function checkCharacterSpeech(
  raw: string,
  ownWord: string,
  maxChars: number,
): CharacterTextVerdict {
  const cleaned = unwrapNestedField(raw).replace(/\s+/g, ' ');
  if (!cleaned) return { ok: false, reason: 'empty' };
  if (mentionsAnswer(cleaned, ownWord)) return { ok: false, reason: 'own-word' };
  if (hitsBlockedWord(cleaned)) return { ok: false, reason: 'blocked' };
  const text = clampSpeech(cleaned, maxChars);
  return text ? { ok: true, text } : { ok: false, reason: 'empty' };
}

/** 投票理由检查：含自己的词或命中屏蔽词时丢弃理由返回 null，超长截断至 30 字。 */
export function sanitizeVoteReason(raw: string | undefined | null, ownWord: string): string | null {
  if (!raw) return null;
  const cleaned = unwrapNestedField(raw).replace(/\s+/g, ' ');
  if (!cleaned) return null;
  if (mentionsAnswer(cleaned, ownWord) || hitsBlockedWord(cleaned)) return null;
  const text = clampSpeech(cleaned, MAX_REASON_CHARS);
  return text || null;
}

// ---------- 内部流转 ----------

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

function pushLog(game: SingleGameState, entry: DistributiveOmit<LogEntry, 'id' | 'round'>): void {
  game.log.push({ ...entry, id: game.nextLogId, round: game.round } as LogEntry);
  game.nextLogId += 1;
}

function circularOrder(
  seats: readonly SeatState[],
  alive: readonly string[],
  startIndex: number,
): { firstIndex: number; order: string[] } {
  const count = seats.length;
  const order: string[] = [];
  let firstIndex = startIndex;
  for (let offset = 0; offset < count; offset += 1) {
    const idx = (startIndex + offset) % count;
    const seat = seats[idx]!;
    if (alive.includes(seat.id)) {
      if (order.length === 0) firstIndex = idx;
      order.push(seat.id);
    }
  }
  return { firstIndex, order };
}

function openUserTurn(state: MatchState, stage: ActiveStage, now: number): void {
  state.turnCounter += 1;
  state.game.userTurn = {
    id: state.turnCounter,
    stage,
    limitSeconds: USER_TURN_LIMIT_SECONDS[stage],
    shown: false,
    clock: { base: 0, since: null },
    waitClock: { base: 0, since: now },
  };
}

function syncUserTurn(state: MatchState, now: number): void {
  const { game, userSeat } = state;
  if (game.stage === 'describe' || game.stage === 'statement' || game.stage === 'tie') {
    if (game.queue[0] === userSeat) {
      if (!game.userTurn || game.userTurn.stage !== game.stage)
        openUserTurn(state, game.stage, now);
    } else {
      game.userTurn = null;
    }
    return;
  }
  if (game.stage === 'vote' || game.stage === 'revote') {
    if (game.voters.includes(userSeat) && !(userSeat in game.pendingVotes)) {
      if (!game.userTurn || game.userTurn.stage !== game.stage)
        openUserTurn(state, game.stage, now);
    } else {
      game.userTurn = null;
    }
    return;
  }
  game.userTurn = null;
}

function enterStage(state: MatchState, stage: ActiveStage, now: number): void {
  const { game } = state;
  game.stage = stage;
  game.speakerCalling = false;
  game.pendingVotes = {};
  game.votingCalling = [];
  game.userTurn = null;
  if (stage === 'describe' || stage === 'statement') {
    game.queue = [...game.roundOrder];
    game.voters = [];
  } else if (stage === 'tie') {
    game.queue = state.seats.map((s) => s.id).filter((id) => game.tied.includes(id));
    game.voters = [];
  } else if (stage === 'vote') {
    game.queue = [];
    game.voters = [...game.alive];
  } else {
    game.queue = [];
    game.voters = game.alive.filter((id) => !game.tied.includes(id));
  }
  if (stage === 'revote' && game.voters.length === 0) {
    // 极端保护：若无人能参与重投，直接无人出局。
    pushLog(game, { kind: 'none' });
    endRound(state, now);
    return;
  }
  syncUserTurn(state, now);
}

function pickPair(
  rng: RngState,
  usedPairs: readonly string[],
  wordPool?: readonly WordPair[],
): WordPair {
  const catalog = wordPool && wordPool.length > 0 ? wordPool : WORD_PAIRS;
  const unused = catalog.filter((pair) => !usedPairs.includes(pair.id));
  const pool = unused.length > 0 ? unused : catalog;
  return pool[randomInt(rng, 0, pool.length - 1)]!;
}

function createSingleGame(
  rng: RngState,
  seats: readonly SeatState[],
  usedPairs: string[],
  gameIndex: number,
  wordPool?: readonly WordPair[],
): SingleGameState {
  const pair = pickPair(rng, usedPairs, wordPool);
  usedPairs.push(pair.id);
  const swap = randomInt(rng, 0, 1) === 1;
  const civilianWord = swap ? pair.words[1] : pair.words[0];
  const undercoverWord = swap ? pair.words[0] : pair.words[1];
  const spyCount = undercoverCount(seats.length);
  const shuffled = shuffle(
    rng,
    seats.map((seat) => seat.id),
  );
  const undercover = shuffled.slice(0, spyCount);
  const alive = seats.map((seat) => seat.id);
  const startIndex = randomInt(rng, 0, seats.length - 1);
  const { firstIndex, order } = circularOrder(seats, alive, startIndex);
  return {
    index: gameIndex,
    pairId: pair.id,
    civilianWord,
    undercoverWord,
    undercover,
    alive,
    out: {},
    round: 0,
    firstSpeakerIndex: firstIndex,
    roundOrder: order,
    stage: 'describe',
    queue: [...order],
    speakerCalling: false,
    tied: [],
    voters: [],
    pendingVotes: {},
    votingCalling: [],
    voteHistory: [],
    userTurn: null,
    log: [],
    nextLogId: 1,
    winner: null,
    scores: null,
  };
}

function advanceQueue(state: MatchState, now: number): void {
  const { game } = state;
  game.speakerCalling = false;
  game.queue.shift();
  if (game.queue.length > 0) {
    syncUserTurn(state, now);
    return;
  }
  if (game.stage === 'describe') enterStage(state, 'statement', now);
  else if (game.stage === 'statement') enterStage(state, 'vote', now);
  else if (game.stage === 'tie') enterStage(state, 'revote', now);
}

function resolveVotesIfReady(state: MatchState, now: number): void {
  const { game } = state;
  if (game.stage !== 'vote' && game.stage !== 'revote') return;
  if (!game.voters.every((voter) => voter in game.pendingVotes)) {
    syncUserTurn(state, now);
    return;
  }
  const counts: Record<string, number> = {};
  for (const voter of game.voters) {
    const entry = game.pendingVotes[voter]!;
    pushLog(game, { kind: 'vote', seat: voter, target: entry.target, text: entry.reason });
    game.voteHistory.push({ voter, target: entry.target });
    if (entry.target) counts[entry.target] = (counts[entry.target] ?? 0) + 1;
  }
  game.pendingVotes = {};
  game.votingCalling = [];
  game.userTurn = null;

  const max = Math.max(0, ...Object.values(counts));
  const leaders = state.seats
    .map((seat) => seat.id)
    .filter((id) => (counts[id] ?? 0) === max && max > 0);

  if (leaders.length === 1) {
    const eliminated = leaders[0]!;
    const role = roleOf(game, eliminated);
    game.alive = game.alive.filter((id) => id !== eliminated);
    game.out[eliminated] = { role, round: game.round };
    pushLog(game, { kind: 'out', seat: eliminated, role });
    endRound(state, now);
    return;
  }

  if (leaders.length > 1 && game.stage === 'vote') {
    game.tied = leaders;
    pushLog(game, { kind: 'tied', seats: leaders });
    const revoters = game.alive.filter((id) => !leaders.includes(id));
    if (revoters.length === 0) {
      pushLog(game, { kind: 'none' });
      endRound(state, now);
      return;
    }
    enterStage(state, 'tie', now);
    return;
  }

  pushLog(game, { kind: 'none' });
  endRound(state, now);
}

function endRound(state: MatchState, now: number): void {
  const { game } = state;
  const winner = checkWinner({
    alive: game.alive,
    undercover: game.undercover,
    roundsPlayed: game.round + 1,
    startCount: state.seats.length,
  });
  if (winner) {
    const scores = scoreGame({
      seats: state.seats.map((seat) => seat.id),
      undercover: game.undercover,
      alive: game.alive,
      winner,
      votes: game.voteHistory,
    });
    game.winner = winner;
    game.scores = scores;
    game.stage = 'settled';
    game.queue = [];
    game.voters = [];
    game.userTurn = null;
    for (const seat of state.seats) {
      const prev = state.totals[seat.id] ?? { total: 0, wins: 0, hits: 0 };
      const score = scores[seat.id];
      state.totals[seat.id] = {
        total: prev.total + (score?.total ?? 0),
        wins: prev.wins + (roleOf(game, seat.id) === winner ? 1 : 0),
        hits: prev.hits + (score?.hits ?? 0),
      };
    }
    state.history.push({
      index: game.index,
      pairId: game.pairId,
      civilianWord: game.civilianWord,
      undercoverWord: game.undercoverWord,
      undercover: [...game.undercover],
      winner,
      scores,
    });
    if (game.index + 1 >= state.gameCount) state.finished = true;
    return;
  }

  game.round += 1;
  state.totalRounds += 1;
  game.tied = [];
  const nextStart = (game.firstSpeakerIndex + 1) % state.seats.length;
  const { firstIndex, order } = circularOrder(state.seats, game.alive, nextStart);
  game.firstSpeakerIndex = firstIndex;
  game.roundOrder = order;
  enterStage(state, 'describe', now);
}

// ---------- 公开规则动作 ----------

export function createMatch(input: NewMatchInput): MatchState {
  if (input.seats.length < MIN_PLAYERS || input.seats.length > MAX_PLAYERS)
    throw new Error(`需要 ${MIN_PLAYERS} 到 ${MAX_PLAYERS} 个座位`);
  const users = input.seats.filter((item) => item.kind === 'user');
  if (users.length !== 1) throw new Error('需要且只能有一位用户');
  const rng = createRng(input.seed);
  const usedPairs: string[] = [];
  const wordPool =
    input.wordPool && input.wordPool.length > 0
      ? input.wordPool.map((pair) => ({
          ...pair,
          words: [pair.words[0], pair.words[1]] as const,
        }))
      : undefined;
  const game = createSingleGame(rng, input.seats, usedPairs, 0, wordPool);
  const state: MatchState = {
    version: 1,
    rng,
    gameCount: input.gameCount,
    ...(wordPool ? { wordPool } : {}),
    seats: input.seats,
    userSeat: users[0]!.id,
    usedPairs,
    totalRounds: 0,
    turnCounter: 0,
    game,
    history: [],
    totals: Object.fromEntries(
      input.seats.map((seat) => [seat.id, { total: 0, wins: 0, hits: 0 }]),
    ),
    finished: false,
  };
  syncUserTurn(state, input.now);
  return state;
}

/** 界面真正展示出用户输入框/投票栏后上报，开始用户本步倒计时。 */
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

function isUserTurnExpired(turn: UserTurnState, now: number): boolean {
  if (turn.shown) return elapsed(turn.clock, now) >= turn.limitSeconds;
  const wait = elapsed(turn.waitClock, now);
  if (wait < USER_TURN_FALLBACK_SECONDS) return false;
  return turn.clock.base + (wait - USER_TURN_FALLBACK_SECONDS) >= turn.limitSeconds;
}

/** 用户提交描述、发言或平票补充描述；text 为 null 表示跳过（仅发言阶段允许）。 */
export function submitUserText(state: MatchState, text: string | null, now: number): ActionResult {
  if (state.finished) return fail('finished');
  const { game, userSeat } = state;
  if (game.stage !== 'describe' && game.stage !== 'statement' && game.stage !== 'tie')
    return fail('wrong-phase');
  if (game.queue[0] !== userSeat) return fail('not-your-turn');
  if (game.userTurn && isUserTurnExpired(game.userTurn, now)) return fail('timeout');

  let finalText: string | null;
  if (text === null) {
    if (game.stage !== 'statement') return fail('cannot-skip');
    finalText = null;
  } else {
    const cleaned = text.trim().replace(/\s+/g, ' ');
    if (!cleaned) return fail('empty');
    if (mentionsAnswer(cleaned, wordOf(game, userSeat))) return fail('own-word');
    if (hitsBlockedWord(cleaned)) return fail('blocked');
    const maxChars =
      game.stage === 'statement'
        ? MAX_STATEMENT_CHARS
        : game.stage === 'tie'
          ? MAX_TIE_CHARS
          : MAX_DESCRIBE_CHARS;
    finalText = truncateChars(cleaned, maxChars);
  }

  const next = clone(state);
  pushLog(next.game, { kind: game.stage, seat: userSeat, text: finalText });
  next.game.userTurn = null;
  advanceQueue(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 用户提交投票或重投；target 为 null 表示弃权。 */
export function submitUserVote(
  state: MatchState,
  target: string | null,
  now: number,
): ActionResult {
  if (state.finished) return fail('finished');
  const { game, userSeat } = state;
  if (game.stage !== 'vote' && game.stage !== 'revote') return fail('wrong-phase');
  if (!game.voters.includes(userSeat) || userSeat in game.pendingVotes)
    return fail('not-your-turn');
  if (game.userTurn && isUserTurnExpired(game.userTurn, now)) return fail('timeout');
  if (target !== null && !candidatesFor(game, userSeat).includes(target)) return fail('invalid');

  const next = clone(state);
  next.game.pendingVotes[userSeat] = { target, reason: null };
  next.game.userTurn = null;
  resolveVotesIfReady(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 标记当前队列首位的角色调用已持久化发出。 */
export function markSpeakerCalling(state: MatchState): MatchState {
  if (state.game.speakerCalling) return state;
  const next = clone(state);
  next.game.speakerCalling = true;
  return next;
}

/** 标记多个投票角色调用已持久化发出。 */
export function markVotersCalling(state: MatchState, seatIds: readonly string[]): MatchState {
  const adding = seatIds.filter((id) => !state.game.votingCalling.includes(id));
  if (adding.length === 0) return state;
  const next = clone(state);
  next.game.votingCalling.push(...adding);
  return next;
}

/** 角色描述、发言或平票补充落地（text 为 null 表示“没想好”或跳过）。 */
export function applyCharacterSpeech(
  state: MatchState,
  seatId: string,
  text: string | null,
  now: number,
): ActionResult {
  if (state.finished) return fail('finished');
  const { game } = state;
  if (game.stage !== 'describe' && game.stage !== 'statement' && game.stage !== 'tie')
    return fail('wrong-phase');
  if (game.queue[0] !== seatId || seatOf(state, seatId).kind !== 'character')
    return fail('not-your-turn');
  const next = clone(state);
  pushLog(next.game, { kind: game.stage, seat: seatId, text });
  advanceQueue(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 角色投票或重投落地（target 为 null 表示弃权）。 */
export function applyCharacterVote(
  state: MatchState,
  seatId: string,
  target: string | null,
  reason: string | null,
  now: number,
): ActionResult {
  if (state.finished) return fail('finished');
  const { game } = state;
  if (game.stage !== 'vote' && game.stage !== 'revote') return fail('wrong-phase');
  if (!game.voters.includes(seatId) || seatId in game.pendingVotes) return fail('not-your-turn');
  if (seatOf(state, seatId).kind !== 'character') return fail('invalid');
  const validTarget =
    target !== null && candidatesFor(game, seatId).includes(target) ? target : null;
  const next = clone(state);
  next.game.votingCalling = next.game.votingCalling.filter((id) => id !== seatId);
  next.game.pendingVotes[seatId] = {
    target: validTarget,
    reason: validTarget ? reason : null,
  };
  resolveVotesIfReady(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 多局模式下，从一局结算进入下一局。 */
export function nextGame(state: MatchState, now: number): ActionResult {
  if (state.finished) return fail('finished');
  if (state.game.stage !== 'settled') return fail('wrong-phase');
  const next = clone(state);
  next.totalRounds += 1;
  next.game = createSingleGame(
    next.rng,
    next.seats,
    next.usedPairs,
    next.game.index + 1,
    next.wordPool,
  );
  syncUserTurn(next, now);
  return { ok: true, state: next, value: undefined };
}

/** 推进时间：处理 3 分钟未收到 turn-shown 的兜底启动与用户步骤超时。 */
export function tick(state: MatchState, now: number): MatchState {
  if (state.finished) return state;
  const turn = state.game.userTurn;
  if (!turn) return state;

  let next: MatchState | undefined;
  let currentTurn = turn;

  if (!currentTurn.shown) {
    const wait = elapsed(currentTurn.waitClock, now);
    if (wait < USER_TURN_FALLBACK_SECONDS) return state;
    next = clone(state);
    currentTurn = next.game.userTurn!;
    const overflow = wait - USER_TURN_FALLBACK_SECONDS;
    currentTurn.shown = true;
    currentTurn.clock = { base: currentTurn.clock.base + overflow, since: now };
    currentTurn.waitClock = pauseClock(currentTurn.waitClock, now);
  }

  if (elapsed(currentTurn.clock, now) < currentTurn.limitSeconds) return next ?? state;

  const draft = next ?? clone(state);
  const { game, userSeat } = draft;
  if (game.stage === 'describe' || game.stage === 'statement' || game.stage === 'tie') {
    pushLog(game, { kind: game.stage, seat: userSeat, text: null });
    game.userTurn = null;
    advanceQueue(draft, now);
  } else if (game.stage === 'vote' || game.stage === 'revote') {
    game.pendingVotes[userSeat] = { target: null, reason: null };
    game.userTurn = null;
    resolveVotesIfReady(draft, now);
  }
  return draft;
}

/** 正常暂停：保留用户剩余秒数；中止的角色调用重置回待发起，恢复后继续。 */
export function pause(state: MatchState, now: number): MatchState {
  const next = clone(state);
  if (next.game.userTurn) {
    if (next.game.userTurn.shown)
      next.game.userTurn.clock = pauseClock(next.game.userTurn.clock, now);
    else next.game.userTurn.waitClock = pauseClock(next.game.userTurn.waitClock, now);
  }
  next.game.speakerCalling = false;
  next.game.votingCalling = [];
  return next;
}

/** 从暂停恢复：已显示的步骤从剩余时间继续；尚未显示的步骤继续等待界面 turn-shown。 */
export function resume(state: MatchState, now: number): MatchState {
  const next = clone(state);
  if (next.game.userTurn) {
    if (next.game.userTurn.shown)
      next.game.userTurn.clock = resumeClock(next.game.userTurn.clock, now);
    else next.game.userTurn.waitClock = resumeClock(next.game.userTurn.waitClock, now);
  }
  return next;
}

/**
 * 崩溃恢复（设计 6.5）：结果不明的已发出调用不重发，按所在步骤直接落地：
 * 描述/发言/平票补充记为 null（“没想好”或跳过），投票/重投记为 null（弃权），然后暂停。
 */
export function recover(state: MatchState, now: number): MatchState {
  if (state.finished) return state;
  const next = clone(state);
  const { game } = next;
  if (
    (game.stage === 'describe' || game.stage === 'statement' || game.stage === 'tie') &&
    game.speakerCalling &&
    game.queue[0] &&
    seatOf(next, game.queue[0]).kind === 'character'
  ) {
    pushLog(game, { kind: game.stage, seat: game.queue[0], text: null });
    advanceQueue(next, now);
  } else if ((game.stage === 'vote' || game.stage === 'revote') && game.votingCalling.length > 0) {
    for (const seatId of [...game.votingCalling]) {
      if (game.voters.includes(seatId) && !(seatId in game.pendingVotes))
        game.pendingVotes[seatId] = { target: null, reason: null };
    }
    game.votingCalling = [];
    resolveVotesIfReady(next, now);
  }
  return pause(next, now);
}

/** 当前需要发起的角色调用：描述/发言/平票为串行单个座位，投票/重投为并发列表。 */
export type PendingCharacterWork =
  | { kind: 'speech'; stage: 'describe' | 'statement' | 'tie'; seat: string }
  | { kind: 'vote'; stage: 'vote' | 'revote'; seats: string[] };

export function dueCharacterWork(state: MatchState): PendingCharacterWork | null {
  if (state.finished) return null;
  const { game } = state;
  if (game.stage === 'describe' || game.stage === 'statement' || game.stage === 'tie') {
    const nextSeat = game.queue[0];
    if (!nextSeat || game.speakerCalling) return null;
    if (seatOf(state, nextSeat).kind !== 'character') return null;
    return { kind: 'speech', stage: game.stage, seat: nextSeat };
  }
  if (game.stage === 'vote' || game.stage === 'revote') {
    const seats = game.voters.filter(
      (id) =>
        seatOf(state, id).kind === 'character' &&
        !(id in game.pendingVotes) &&
        !game.votingCalling.includes(id),
    );
    return seats.length > 0 ? { kind: 'vote', stage: game.stage, seats } : null;
  }
  return null;
}
