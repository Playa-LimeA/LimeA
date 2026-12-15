/**
 * 牌桌组件看到的展示模型：由后台的对局视图按当前播放进度投影而来（见 use-table.ts）。
 * 别人的手牌和桌上扣着的牌在这里只有张数，用占位牌表示，界面不知道牌面。
 */
export {
  FACE_NAMES,
  FACES,
  HAND_SIZE,
  MAX_PLAY,
  type Face,
} from '../../../../../../shared/games/bluff-tavern/scoring';
import type { Face } from '../../../../../../shared/games/bluff-tavern/scoring';

export interface Card {
  id: string;
  /** 只有自己的手牌和翻开的牌有牌面。 */
  face: Face | null;
}

export interface TableSeat {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
  portrait: string | null;
  user: boolean;
}

export interface Play {
  seat: string;
  cards: Card[];
}

export interface Reveal {
  accused: string;
  challenger: string;
  cards: (Card & { face: Face })[];
  /** 每张翻开的牌是不是真的（本轮的牌或万用牌）。 */
  truths: boolean[];
  lie: boolean;
  loser: string;
  jailed: boolean;
  stamps: number;
}

export interface TableModel {
  seats: TableSeat[];
  gameIndex: number;
  gameCount: number;
  wild: Face;
  target: Face;
  round: number;
  hands: Record<string, Card[]>;
  pile: Play[];
  stamps: Record<string, number>;
  limits: Record<string, number>;
  jailed: string[];
  /** 当前高亮的座位：正在播放的那一手的出牌人，或轮到的人。 */
  turn: string;
  phase: 'turn' | 'reveal' | 'over';
  reveal: Reveal | null;
  winner: string | null;
  /** 整场结束（不是一局结束）。 */
  final: boolean;
  totals: Record<string, { wins: number; stamps: number }>;
}
