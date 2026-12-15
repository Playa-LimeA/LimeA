import type { BluffTotals, Face, GameCount } from './scoring.ts';

/**
 * 界面看到的谎言监狱对局视图。后台按用户座位裁剪：只有自己的手牌和翻开的牌带牌面，
 * 案底上限只有被收押的人公开，一局结束后才公开全部。
 */

export interface BluffSeatView {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  name: string;
  color: string;
  modelLabel?: string;
}

export interface BluffCardView {
  id: string;
  face: Face;
}

/** 桌上的一手：只有张数，牌面要翻开后才在 reveal 里出现。 */
export interface BluffPlayView {
  id: number;
  seat: string;
  count: number;
  /** 这一手配的台词编号（lines 里的 id）。 */
  lineId?: number;
}

export interface BluffLineView {
  id: number;
  seat: string;
  kind: 'play' | 'challenge' | 'react';
  text: string;
}

export type BluffReactionStatus = 'waiting' | 'calling' | 'done' | 'dropped';

/** 拍桌后的翻牌。罚的结果已经在里面，界面按播放顺序呈现，不提前显示放过或收押。 */
export interface BluffRevealView {
  id: number;
  accused: string;
  challenger: string;
  cards: BluffCardView[];
  lie: boolean;
  loser: string;
  stamps: number;
  jailed: boolean;
  /** 被收押时公开他的案底上限。 */
  limit?: number;
  challengeLineId?: number;
  reactions: Record<string, { status: BluffReactionStatus; lineId?: number }>;
}

export interface BluffTurnView {
  id: number;
  shown: boolean;
  elapsed: number;
  limit: number;
  canPlay: boolean;
  canChallenge: boolean;
}

export interface BluffStatsView {
  plays: number;
  challenged: number;
  caught: number;
  calls: number;
  hits: number;
}

export interface BluffGameView {
  index: number;
  round: number;
  stage: 'turn' | 'reveal' | 'settled';
  wild: Face;
  target: Face;
  /** 本轮发给每个人的张数，界面据此和 pile 算出各人手里还剩几张。 */
  dealt: Record<string, number>;
  hand: BluffCardView[];
  pile: BluffPlayView[];
  turnSeat: string;
  stamps: Record<string, number>;
  jailed: string[];
  /** 已公开的案底上限：被收押的人，以及一局结束后的所有人。 */
  limits: Record<string, number>;
  stats: Record<string, BluffStatsView>;
  thinkingSeat?: string;
  userTurn: BluffTurnView | null;
  reveal: BluffRevealView | null;
  lines: BluffLineView[];
  winner: string | null;
}

export interface BluffMatchView {
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  gameCount: GameCount;
  modelLabel: string;
  seats: BluffSeatView[];
  userSeat: string;
  game: BluffGameView;
  totals: Record<string, BluffTotals>;
  /** 每一局的赢家，按局序。 */
  winners: string[];
  modelCalls: number;
}

export interface BluffMatchSummary {
  id: string;
  status: BluffMatchView['status'];
  createdAt: number;
  updatedAt: number;
  seatNames: string[];
  roundIndex: number;
  roundCount: number;
}
