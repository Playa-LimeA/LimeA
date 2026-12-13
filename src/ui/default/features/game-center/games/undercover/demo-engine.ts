import { mentionsAnswer } from '../../../../../../shared/games/draw-guess/scoring';
import {
  checkWinner,
  scoreGame,
  type GameScore,
  type Side,
} from '../../../../../../shared/games/undercover/scoring';
import {
  FALLBACK_DESCRIBE,
  FALLBACK_REASON,
  FALLBACK_STATEMENT,
  USER_ID,
  type DemoPair,
  type DemoSeat,
} from './demo-data';

/**
 * 占位版的对局脚本：按设计文档第 2 节的流程推进，角色的台词和投票来自演示数据。
 * 接入后台后整个文件删除，界面改读后台推送的视图。
 */

export type Stage = 'describe' | 'statement' | 'vote' | 'tie' | 'revote';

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

export type Beat =
  | { type: 'deal' }
  | { type: 'banner'; stage: Stage }
  | { type: 'thinking'; seat: string; stage: Stage }
  | { type: 'line'; seat: string; stage: Stage; text: string }
  | { type: 'await'; stage: Stage }
  | {
      type: 'tally';
      stage: 'vote' | 'revote';
      votes: Record<string, string | null>;
      counts: Record<string, number>;
    }
  | { type: 'out'; seat: string; role: Side }
  | { type: 'none' }
  | { type: 'over'; winner: Side };

export interface DemoGame {
  pair: DemoPair;
  seats: DemoSeat[];
  alive: string[];
  round: number;
  stage: Stage;
  queue: string[];
  tied: string[];
  votes: Record<string, { voter: string; target: string | null }[]>;
  log: LogEntry[];
  beat: Beat;
  out: Record<string, { role: Side; round: number }>;
  scores?: Record<string, GameScore>;
  nextId: number;
}

const seatOrder = (game: DemoGame) => game.seats.map((seat) => seat.id);

export function roleOf(game: Pick<DemoGame, 'pair'>, seat: string): Side {
  return game.pair.undercover.includes(seat) ? 'undercover' : 'civilian';
}

export function wordOf(game: Pick<DemoGame, 'pair'>, seat: string): string {
  return roleOf(game, seat) === 'undercover' ? game.pair.undercoverWord : game.pair.civilian;
}

export function createGame(pair: DemoPair, seats: DemoSeat[]): DemoGame {
  return {
    pair,
    seats,
    alive: seats.map((seat) => seat.id),
    round: 0,
    stage: 'describe',
    queue: [],
    tied: [],
    votes: {},
    log: [],
    beat: { type: 'deal' },
    out: {},
    nextId: 1,
  };
}

function clone(game: DemoGame): DemoGame {
  return structuredClone(game);
}

function push(game: DemoGame, entry: DistributiveOmit<LogEntry, 'id' | 'round'>) {
  game.log.push({ ...entry, id: game.nextId, round: game.round } as LogEntry);
  game.nextId += 1;
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** 每轮从上一轮第一个描述者的下一位开始。 */
function speakingOrder(game: DemoGame): string[] {
  const alive = seatOrder(game).filter((id) => game.alive.includes(id));
  const start = game.round % alive.length;
  return [...alive.slice(start), ...alive.slice(0, start)];
}

function beginStage(game: DemoGame, stage: Stage) {
  game.stage = stage;
  game.queue =
    stage === 'describe' || stage === 'statement'
      ? speakingOrder(game)
      : stage === 'tie'
        ? seatOrder(game).filter((id) => game.tied.includes(id))
        : [];
  game.beat = { type: 'banner', stage };
}

function fallback(list: readonly string[], seat: string, round: number): string {
  const index = (seat.length + round) % list.length;
  return list[index]!;
}

function lineFor(game: DemoGame, seat: string, stage: Stage): string {
  const script = game.pair.rounds[game.round];
  if (stage === 'tie') return game.pair.tie[seat] ?? fallback(FALLBACK_DESCRIBE, seat, game.round);
  if (stage === 'describe')
    return script?.describe[seat] ?? fallback(FALLBACK_DESCRIBE, seat, game.round);
  return script?.statement[seat] ?? fallback(FALLBACK_STATEMENT, seat, game.round);
}

function nextSpeaker(game: DemoGame) {
  const seat = game.queue[0];
  if (seat === undefined) {
    if (game.stage === 'describe') beginStage(game, 'statement');
    else if (game.stage === 'statement') beginStage(game, 'vote');
    else if (game.stage === 'tie') beginStage(game, 'revote');
    return;
  }
  game.beat =
    seat === USER_ID
      ? { type: 'await', stage: game.stage }
      : { type: 'thinking', seat, stage: game.stage };
}

export function userCanVote(game: DemoGame): boolean {
  if (!game.alive.includes(USER_ID)) return false;
  return game.stage === 'vote' || !game.tied.includes(USER_ID);
}

/** 投票候选：投票阶段是其他存活的人，重投只在并列者里选。 */
export function candidatesFor(game: DemoGame, voter: string): string[] {
  return game.stage === 'revote'
    ? game.tied.filter((id) => id !== voter)
    : game.alive.filter((id) => id !== voter);
}

function collectVotes(game: DemoGame, userTarget: string | null | undefined) {
  const stage = game.stage === 'revote' ? 'revote' : 'vote';
  const votes: Record<string, string | null> = {};
  const voters = game.alive.filter((id) => stage === 'vote' || !game.tied.includes(id));
  for (const voter of voters) {
    if (voter === USER_ID) {
      votes[voter] = userTarget ?? null;
      push(game, { kind: 'vote', seat: voter, target: userTarget ?? null, text: null });
      continue;
    }
    const plan = game.pair.rounds[game.round]?.votes[voter];
    const candidates = candidatesFor(game, voter);
    const preferred = (plan?.prefs ?? seatOrder(game)).find((id) => candidates.includes(id));
    const target = preferred ?? candidates[0] ?? null;
    votes[voter] = target;
    const reason = target && plan && plan.prefs[0] === target ? plan.reason : FALLBACK_REASON;
    push(game, { kind: 'vote', seat: voter, target, text: target ? reason : null });
  }
  const counts: Record<string, number> = {};
  for (const target of Object.values(votes)) if (target) counts[target] = (counts[target] ?? 0) + 1;
  const history = game.votes[String(game.round)] ?? [];
  game.votes[String(game.round)] = [
    ...history,
    ...Object.entries(votes).map(([voter, target]) => ({ voter, target })),
  ];
  game.beat = { type: 'tally', stage, votes, counts };
}

function endRound(game: DemoGame) {
  const winner = checkWinner({
    alive: game.alive,
    undercover: game.pair.undercover,
    roundsPlayed: game.round + 1,
    startCount: game.seats.length,
  });
  if (winner) {
    game.beat = { type: 'over', winner };
    game.scores = scoreGame({
      seats: seatOrder(game),
      undercover: game.pair.undercover,
      alive: game.alive,
      winner,
      votes: Object.values(game.votes).flat(),
    });
    return;
  }
  game.round += 1;
  game.tied = [];
  beginStage(game, 'describe');
}

/** 自动推进一步：发牌、阶段提示、角色构思与说话、开票、出局。 */
export function advance(state: DemoGame): DemoGame {
  const game = clone(state);
  const beat = game.beat;
  switch (beat.type) {
    case 'deal':
      beginStage(game, 'describe');
      break;
    case 'banner':
      if (beat.stage === 'vote' || beat.stage === 'revote') {
        if (userCanVote(game)) game.beat = { type: 'await', stage: beat.stage };
        else collectVotes(game, undefined);
      } else nextSpeaker(game);
      break;
    case 'thinking': {
      const text = lineFor(game, beat.seat, beat.stage);
      push(game, {
        kind: beat.stage === 'tie' ? 'tie' : beat.stage === 'describe' ? 'describe' : 'statement',
        seat: beat.seat,
        text,
      });
      game.queue.shift();
      game.beat = { type: 'line', seat: beat.seat, stage: beat.stage, text };
      break;
    }
    case 'line':
      nextSpeaker(game);
      break;
    case 'tally': {
      const max = Math.max(0, ...Object.values(beat.counts));
      const leaders = seatOrder(game).filter((id) => (beat.counts[id] ?? 0) === max && max > 0);
      if (leaders.length === 1) {
        const seat = leaders[0]!;
        game.beat = { type: 'out', seat, role: roleOf(game, seat) };
      } else if (leaders.length > 1 && beat.stage === 'vote') {
        game.tied = leaders;
        push(game, { kind: 'tied', seats: leaders });
        beginStage(game, 'tie');
      } else {
        push(game, { kind: 'none' });
        game.beat = { type: 'none' };
      }
      break;
    }
    case 'out':
      game.alive = game.alive.filter((id) => id !== beat.seat);
      game.out[beat.seat] = { role: beat.role, round: game.round };
      push(game, { kind: 'out', seat: beat.seat, role: beat.role });
      endRound(game);
      break;
    case 'none':
      endRound(game);
      break;
    case 'await':
    case 'over':
      break;
  }
  return game;
}

export type SubmitResult =
  { ok: true; game: DemoGame } | { ok: false; reason: 'own-word' | 'empty' };

/** 用户提交描述、发言或补充描述；text 为 null 表示跳过或超时。 */
export function submitText(state: DemoGame, text: string | null): SubmitResult {
  if (state.beat.type !== 'await' || state.beat.stage === 'vote' || state.beat.stage === 'revote')
    return { ok: true, game: state };
  const trimmed = text?.trim() ?? null;
  if (trimmed !== null && !trimmed) return { ok: false, reason: 'empty' };
  if (trimmed && mentionsAnswer(trimmed, wordOf(state, USER_ID)))
    return { ok: false, reason: 'own-word' };
  const game = clone(state);
  const stage = game.stage;
  push(game, {
    kind: stage === 'tie' ? 'tie' : stage === 'describe' ? 'describe' : 'statement',
    seat: USER_ID,
    text: trimmed,
  });
  game.queue.shift();
  nextSpeaker(game);
  return { ok: true, game };
}

/** 用户投票；target 为 null 表示弃权或超时。 */
export function submitVote(state: DemoGame, target: string | null): DemoGame {
  if (state.beat.type !== 'await' || (state.beat.stage !== 'vote' && state.beat.stage !== 'revote'))
    return state;
  const game = clone(state);
  collectVotes(game, target);
  return game;
}
