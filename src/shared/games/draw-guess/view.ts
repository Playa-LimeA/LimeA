import type { CanvasShape } from '@limea/plugin-api/canvas';
import type { ChainView } from './chain-view.ts';

/** 界面看到的你画我猜对局视图。由后台按用户座位裁剪：用户是猜题人时没有答案。 */

export type BanterLevel = 0 | 1 | 2 | 3;

export interface StrokeTiming {
  id: string;
  /** 相对于所在时间段开始的秒数。 */
  start: number;
  end: number;
}

/** 一段作画：首次作画是第 0 段，每次补笔追加一段。 */
export interface DrawingSegment {
  index: number;
  /** 相对于作画开始的秒数。 */
  startAt: number;
  duration: number;
  /** 用户的画是一段静态画作，所有笔画的时间都为 0。 */
  shapes: CanvasShape[];
  timings: StrokeTiming[];
}

export interface SeatView {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  name: string;
  color: string;
  avatar?: string;
  /** 角色这局用的模型。 */
  modelLabel?: string;
}

export interface GuesserView {
  chancesLeft: number;
  correctAt?: number;
  rank?: number;
}

export interface SeatScore {
  time: number;
  rank: number;
  share: number;
  quick: number;
  total: number;
  correctAt?: number;
  place?: number;
}

export interface SeatTotals {
  total: number;
  firstCorrectCount: number;
  correctCount: number;
  fastest?: number;
  bestPainter: number;
}

export type FeedEntry =
  | { id: string; kind: 'wrong'; seat: string; text: string; at: number }
  | { id: string; kind: 'correct'; seat: string; points: number; viaChat: boolean; at: number }
  | { id: string; kind: 'out'; seat: string; at: number }
  | { id: string; kind: 'chat'; seat: string; text: string; at: number }
  | { id: string; kind: 'hidden'; seat: string; at: number }
  | { id: string; kind: 'extra'; seat: string; at: number };

export interface RoundView {
  index: number;
  count: number;
  painter: string;
  phase: 'choosing' | 'drawing' | 'reveal';
  /** 只有用户是画家且正在选词时才有。 */
  choices?: { answer: string; category: string }[];
  /** 用户是画家或已经揭晓时才有。 */
  answer?: string;
  hint: { length: number; category: string; revealed: (string | null)[] } | null;
  /** 当前阶段已经过的秒数（按后台时钟，暂停时冻结）。 */
  elapsed: number;
  /** 当前阶段的时长上限：选词 15 秒（角色画家为空）、作画 90 秒、揭晓 6 秒。 */
  limit: number | null;
  guessers: Record<string, GuesserView>;
  segments: DrawingSegment[];
  feed: FeedEntry[];
  /** 揭晓后才有。 */
  scores?: Record<string, SeatScore>;
  /** 角色作画失败时为 true，这一轮无人得分。 */
  skipped?: boolean;
  /** 揭晓时某位角色的一句赛后感想。 */
  remark?: { seat: string; text: string };
}

export interface GalleryEntry {
  round: number;
  painter: string;
  answer: string;
  segments: DrawingSegment[];
  skipped: boolean;
}

export interface MatchView {
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  /** 玩法模式；旧存档没有这个字段时按经典处理。 */
  mode: 'classic' | 'chain';
  banter: BanterLevel;
  /** 本局单轮作画时长（秒），默认 90。 */
  roundSeconds: number;
  modelLabel: string;
  seats: SeatView[];
  userSeat: string;
  totals: Record<string, SeatTotals>;
  round: RoundView | null;
  /** 接龙局的对局内容；和 round 互斥，经典局为空。 */
  chain?: ChainView;
  /** 结束后才有。 */
  gallery?: GalleryEntry[];
  modelCalls: number;
  /** 后台等着界面提供的截图请求（看图或补笔）。 */
  snapshotRequests: string[];
  /** 角色画家正在构思（首次作画的调用进行中）。 */
  thinking: boolean;
}

export interface DrawGuessWordBankSummary {
  bankId: string;
  name: string;
  prompt: string;
  wordCount: number;
  createdAt: number;
}

export interface MatchSummary {
  id: string;
  status: MatchView['status'];
  createdAt: number;
  updatedAt: number;
  seatNames: string[];
  roundIndex: number;
  roundCount: number;
}
