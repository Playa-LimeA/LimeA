import type { GameScore, Side } from './scoring.ts';

/** 界面看到的谁是卧底对局视图。由后台按用户座位严格裁剪：本局结束前不含另一个词和未公布身份。 */

export type UndercoverStage = 'describe' | 'statement' | 'vote' | 'tie' | 'revote' | 'settled';

export interface UndercoverSeatView {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  name: string;
  color: string;
  modelLabel?: string;
}

export type UndercoverLogEntry =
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

export interface UndercoverTurnView {
  id: number;
  stage: 'describe' | 'statement' | 'tie' | 'vote' | 'revote';
  shown: boolean;
  elapsed: number;
  limit: number;
}

/** 仅在一局结束后才出现：公布双方的词、全员身份与本局得分。 */
export interface UndercoverRevealView {
  winner: Side;
  civilianWord: string;
  undercoverWord: string;
  roles: Record<string, { role: Side; word: string }>;
  scores: Record<string, GameScore>;
}

export interface UndercoverGameView {
  index: number;
  round: number;
  stage: UndercoverStage;
  /** 用户自己的词，不标明是平民词还是卧底词。 */
  userWord: string;
  alive: string[];
  /** 已出局者公开的身份（不含词）。 */
  out: Record<string, { role: Side; round: number }>;
  /** 描述、发言、平票补充阶段尚未完成发言的顺序（首项为当前发言人）。 */
  queue: string[];
  /** 平票进入补充或重投的并列座位。 */
  tied: string[];
  /** 投票/重投阶段本轮有资格投票的座位，以及已投完的座位（未开票前不公开目标）。 */
  voters: string[];
  voted: string[];
  /** 正在等待模型回复的发言角色座位。 */
  thinkingSeat?: string;
  /** 轮到用户操作时的计时信息。 */
  userTurn: UndercoverTurnView | null;
  log: UndercoverLogEntry[];
  /** 本局结束前恒为 null。 */
  reveal: UndercoverRevealView | null;
}

export interface UndercoverPlayerTotals {
  total: number;
  wins: number;
  hits: number;
}

export interface UndercoverMatchView {
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  gameCount: 1 | 2 | 3 | 4;
  modelLabel: string;
  seats: UndercoverSeatView[];
  userSeat: string;
  game: UndercoverGameView;
  totals: Record<string, UndercoverPlayerTotals>;
  modelCalls: number;
}

export interface UndercoverMatchSummary {
  id: string;
  status: UndercoverMatchView['status'];
  createdAt: number;
  updatedAt: number;
  seatNames: string[];
  roundIndex: number;
  roundCount: number;
}

export interface UndercoverWordBankSummary {
  bankId: string;
  name: string;
  prompt: string;
  pairCount: number;
  createdAt: number;
}
