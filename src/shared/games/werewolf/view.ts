export type Role = 'wolf' | 'seer' | 'witch' | 'villager';
export type Side = 'wolves' | 'village';
export type Phase = 'ready' | 'night' | 'speech' | 'vote' | 'defense' | 'revote' | 'dusk' | 'over';

export type PublicEvent = { day: number } & (
  | { kind: 'dawn' | 'tie'; seats: number[] }
  | { kind: 'speech' | 'defense'; seat: number; text: string }
  | { kind: 'vote' | 'revote'; votes: { seat: number; target: number | null }[] }
  | { kind: 'exile'; target: number | null }
);

export interface Clue {
  day: number;
  kind: 'proposal' | 'hunt' | 'wolf' | 'good' | 'attacked' | 'saved' | 'poisoned';
  target: number;
}

export interface Turn {
  id: number;
  kind:
    | 'ready'
    | 'propose'
    | 'hunt'
    | 'inspect'
    | 'potion'
    | 'speech'
    | 'defense'
    | 'vote'
    | 'revote'
    | 'dusk';
  targets: number[];
  save: number | null;
}

/** 1 号固定为用户。夜间行动者、未开票的选票和别人的线索不会出现在这里。 */
export interface WerewolfView {
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  modelCalls: number | null;
  fallbacks: number;
  seats: { seat: number; characterId?: string; name: string; alive: boolean; role: Role | null }[];
  day: number;
  phase: Phase;
  role: Role;
  potions: { cure: boolean; poison: boolean } | null;
  clues: Clue[];
  log: PublicEvent[];
  speaker: number | null;
  turn: Turn | null;
  winner: Side | null;
}

export interface WerewolfSummary {
  id: string;
  status: WerewolfView['status'];
  createdAt: number;
  updatedAt: number;
  seatNames: string[];
  roundIndex: number;
  roundCount: number;
}
