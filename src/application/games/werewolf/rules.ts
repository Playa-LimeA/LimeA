import type { WerewolfDecision } from '../../../shared/contracts/game-center.ts';
import type {
  Clue,
  Phase,
  PublicEvent,
  Role,
  Side,
  Turn,
} from '../../../shared/games/werewolf/view.ts';
import { createRng, shuffle } from '../kernel/rng.ts';
import { truncateChars } from '../kernel/character-lines.ts';

export interface State {
  roles: Role[];
  alive: number[];
  day: number;
  phase: Phase;
  turnId: number;
  pending: number[];
  tied: number[];
  ballots: Record<number, number | null>;
  clues: Record<number, Clue[]>;
  log: PublicEvent[];
  cure: boolean;
  poison: boolean;
  victim: number | null;
  poisoned: number | null;
  winner: Side | null;
  fallbacks: number;
}

export function deal(count: number, seed: number): State {
  if (count < 6 || count > 8) throw new RangeError('werewolf-seat-count');
  const alive = Array.from({ length: count }, (_, i) => i + 1);
  const deck: Role[] = ['wolf', 'wolf', 'seer', 'witch'];
  while (deck.length < count) deck.push('villager');
  return {
    roles: shuffle(createRng(seed), deck),
    alive,
    day: 1,
    phase: 'ready',
    turnId: 1,
    pending: [1],
    tied: [],
    ballots: {},
    clues: Object.fromEntries(alive.map((seat) => [seat, []])),
    log: [],
    cure: true,
    poison: true,
    victim: null,
    poisoned: null,
    winner: null,
    fallbacks: 0,
  };
}

export function roleOf(state: State, seat: number): Role {
  return state.roles[seat - 1]!;
}

function living(state: State, role: Role) {
  return state.alive.filter((seat) => roleOf(state, seat) === role);
}

export function actors(state: State) {
  return state.phase === 'vote' || state.phase === 'revote'
    ? state.pending
    : state.pending.slice(0, 1);
}

export function turnFor(state: State, seat: number): Turn | null {
  if (!actors(state).includes(seat)) return null;
  const turn = (kind: Turn['kind'], targets: number[] = [], save: number | null = null): Turn => ({
    id: state.turnId,
    kind,
    targets,
    save,
  });
  const others = state.alive.filter((n) => n !== seat);
  switch (state.phase) {
    case 'over':
      return null;
    case 'vote':
      return turn('vote', others);
    case 'revote':
      return turn('revote', state.tied);
    case 'night': {
      const role = roleOf(state, seat);
      if (role === 'wolf') {
        const proposing = state.pending.slice(1).some((n) => roleOf(state, n) === 'wolf');
        return turn(
          proposing ? 'propose' : 'hunt',
          others.filter((n) => roleOf(state, n) !== 'wolf'),
        );
      }
      if (role === 'seer') return turn('inspect', others);
      const canSave = state.cure && (state.day === 1 || state.victim !== seat);
      return turn('potion', state.poison ? others : [], canSave ? state.victim : null);
    }
    default:
      return turn(state.phase);
  }
}

export function legal(turn: Turn, decision: WerewolfDecision): boolean {
  switch (decision.kind) {
    case 'next':
      return turn.kind === 'ready' || turn.kind === 'dusk';
    case 'save':
      return turn.save !== null;
    case 'select':
      return turn.targets.includes(decision.target);
    case 'say':
      return (turn.kind === 'speech' || turn.kind === 'defense') && Boolean(decision.text.trim());
    case 'skip':
      return ['speech', 'defense', 'vote', 'revote', 'potion'].includes(turn.kind);
  }
}

function checkWinner(s: State): boolean {
  const wolves = living(s, 'wolf').length;
  if (!wolves) s.winner = 'village';
  else if (wolves * 2 >= s.alive.length) s.winner = 'wolves';
  if (!s.winner) return false;
  s.phase = 'over';
  s.pending = [];
  return true;
}

function beginNight(s: State) {
  if (s.phase === 'dusk') s.day++;
  s.phase = 'night';
  s.victim = s.poisoned = null;
  s.tied = [];
  // 双狼时先听同伴建议，用户是狼时由用户最终选定目标。
  const wolves = living(s, 'wolf').reverse();
  s.pending = [...wolves, ...living(s, 'seer'), ...living(s, 'witch')];
}

function dawn(s: State) {
  const dead = s.alive.filter((n) => n === s.victim || n === s.poisoned);
  s.alive = s.alive.filter((n) => !dead.includes(n));
  s.log.push({ kind: 'dawn', day: s.day, seats: dead });
  if (checkWinner(s)) return;
  s.phase = 'speech';
  // 首日让用户先听两席，之后逐日轮换起点。
  const start = (s.alive.length - 2 + s.day - 1) % s.alive.length;
  s.pending = [...s.alive.slice(start), ...s.alive.slice(0, start)];
}

function playNight(s: State, seat: number, turn: Turn, choice: WerewolfDecision) {
  function note(who: number, kind: Clue['kind'], target: number) {
    s.clues[who]!.push({ day: s.day, kind, target });
  }
  if (choice.kind === 'select') {
    const { target } = choice;
    switch (turn.kind) {
      case 'propose':
      case 'hunt':
        for (const wolf of living(s, 'wolf'))
          note(wolf, turn.kind === 'hunt' ? 'hunt' : 'proposal', target);
        if (turn.kind === 'hunt') s.victim = target;
        break;
      case 'inspect':
        note(seat, roleOf(s, target) === 'wolf' ? 'wolf' : 'good', target);
        break;
      case 'potion':
        s.poison = false;
        s.poisoned = target;
        note(seat, 'poisoned', target);
        break;
    }
  } else if (choice.kind === 'save') {
    note(seat, 'saved', turn.save!);
    s.cure = false;
    s.victim = null;
  }
  const next = s.pending[0];
  if (next && roleOf(s, next) === 'witch') {
    if (s.cure && s.victim) note(next, 'attacked', s.victim);
    const witch = turnFor(s, next)!;
    if (witch.save === null && !witch.targets.length) s.pending.shift();
  }
  if (!s.pending.length) dawn(s);
}

function finishVote(s: State, target: number | null) {
  s.log.push({ kind: 'exile', day: s.day, target });
  s.alive = s.alive.filter((n) => n !== target);
  if (checkWinner(s)) return;
  s.phase = 'dusk';
  s.pending = [1];
}

function tally(s: State, kind: 'vote' | 'revote') {
  const votes = s.alive
    .filter((seat) => Object.hasOwn(s.ballots, seat))
    .map((seat) => ({ seat, target: s.ballots[seat]! }));
  s.log.push({ kind, day: s.day, votes });
  s.ballots = {};
  const counts = s.alive.map((n) => votes.filter((v) => v.target === n).length);
  const max = Math.max(...counts);
  const tied = max ? s.alive.filter((_, i) => counts[i] === max) : [];
  if (tied.length === 1) return finishVote(s, tied[0]!);
  if (tied.length > 1) {
    s.log.push({ kind: 'tie', day: s.day, seats: tied });
    if (kind === 'vote' && tied.length < s.alive.length) {
      s.phase = 'defense';
      s.tied = tied;
      s.pending = [...tied];
      return;
    }
  }
  finishVote(s, null);
}

/** 同一轮暗票共用回合号，每一票都独立落库。重启后仅剩未投的人需要行动。 */
export function play(
  state: State,
  seat: number,
  turnId: number,
  choice: WerewolfDecision,
): State | null {
  const turn = turnFor(state, seat);
  if (!turn || turn.id !== turnId || !legal(turn, choice)) return null;
  const s = structuredClone(state);
  s.pending = s.pending.filter((n) => n !== seat);
  switch (s.phase) {
    case 'ready':
    case 'dusk':
      beginNight(s);
      break;
    case 'night':
      playNight(s, seat, turn, choice);
      break;
    case 'speech':
    case 'defense': {
      const text = choice.kind === 'say' ? truncateChars(choice.text, 200) : '';
      s.log.push({ day: s.day, kind: s.phase, seat, text });
      if (!s.pending.length) {
        s.phase = s.phase === 'speech' ? 'vote' : 'revote';
        s.pending = s.alive.filter((n) => !s.tied.includes(n));
      }
      break;
    }
    case 'vote':
    case 'revote':
      s.ballots[seat] = choice.kind === 'select' ? choice.target : null;
      if (s.pending.length) return s;
      tally(s, s.phase);
      break;
  }
  s.turnId++;
  return s;
}
