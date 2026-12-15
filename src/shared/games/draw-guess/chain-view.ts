import type { DrawingSegment, FeedEntry } from './view.ts';

/**
 * 接龙模式的对局视图。由后台按用户座位裁剪：进行中只下发用户这一轮自己的任务，
 * 别的链的词一律不下发；走查放到某一棒之后才下发那一棒的词、画和票。
 * 唯一的例外是离屏渲染请求，它只带画、不带词，渲染在离屏画布上完成。
 */

export type ChainStepKind = 'draw' | 'guess';

export type ChainPhase = 'choosing' | 'rounds' | 'reveal' | 'done';

export interface ChainStepView {
  /** 一棒的编号：链号 × 总轮数 + 轮次。 */
  key: number;
  chain: number;
  round: number;
  seat: string;
  kind: ChainStepKind;
  done: boolean;
  /** 以下内容在走查放到这一棒之后才有。 */
  auto?: boolean;
  broken?: boolean;
  blank?: boolean;
  word?: string;
  segments?: DrawingSegment[];
  likes?: { seat: string; say?: string }[];
  /** 猜的词和上一棒的词一致；代答、断棒和空白画没有这个判定。 */
  caught?: boolean;
}

export interface ChainLineView {
  /** 这条链的起头人。 */
  owner: string;
  /** 原词，走查放到这条链之后才有。 */
  origin?: string;
  steps: ChainStepView[];
  /** 这条链放完之后才有。 */
  ending?: string;
  complete?: boolean;
}

export interface ChainSeatScore {
  /** 接住分：自己画的被接住、自己猜对上一棒，各算一次。 */
  relay: number;
  votes: number;
  best: number;
  complete: number;
  total: number;
  /** 自己的画一共收到几个赞。 */
  likes: number;
  /** 参与接住的次数。 */
  caught: number;
}

/** 后台要界面离屏渲染的画：渲染成 512 × 384 的 PNG 后按 `snapshot` 回传，不显示在屏幕上。 */
export interface ChainRenderRequest {
  requestId: string;
  key: number;
  segments: DrawingSegment[];
}

/** 用户这一轮的任务。 */
export interface ChainTaskView {
  key: number;
  chain: number;
  kind: ChainStepKind;
  done: boolean;
  /** 画的一棒：要画的词。 */
  word?: string;
  /** 猜的一棒：上一棒的画。 */
  picture?: DrawingSegment[];
  /** 上一棒没画出来或交了空白画，这一棒已由系统代答。 */
  brokenBefore?: boolean;
  /** 这一棒已由系统代答。 */
  auto?: boolean;
}

export interface ChainView {
  phase: ChainPhase;
  /** 当前轮；走查开始后等于总轮数。 */
  round: number;
  rounds: number;
  /** 用户这一轮的任务；选词阶段和走查阶段为空。 */
  task?: ChainTaskView;
  /** 这一轮每个人交了没有，不含任何内容。 */
  progress: { seat: string; done: boolean }[];
  /** 只有用户在选原词时才有。 */
  choices?: { answer: string; category: string }[];
  /** 当前这一棒已经过的秒数（按后台时钟，暂停时冻结）。 */
  elapsed: number;
  limit: number | null;
  /** 用户的猜棒要先回 `turn-shown`，倒计时才开始。 */
  awaitingShown?: boolean;
  /** 走查进度：已经放到的步数，以及总步数。 */
  revealAt: number;
  revealCount: number;
  chains: ChainLineView[];
  /** 用户已经点过赞的画的编号。 */
  myVotes: number[];
  /** 得票最多的那一幅画的编号，走查放完后才有。 */
  bestDrawing?: number;
  /** 走查放完、分数落库后才有。 */
  scores?: Record<string, ChainSeatScore>;
  /** 聊天区：接龙里聊天只是气氛，不参与答题。 */
  feed: FeedEntry[];
  /** 需要界面离屏渲染的画。 */
  renderRequests: ChainRenderRequest[];
}
