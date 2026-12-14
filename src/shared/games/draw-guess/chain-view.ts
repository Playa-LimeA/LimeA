import type { DrawingSegment, FeedEntry } from './view.ts';

/**
 * 接龙模式的对局视图。由后台按用户座位裁剪：别人那一棒的词不下发，
 * 画只在轮到用户去猜它、需要离屏渲染给模型看、或走查放到它时才下发。
 */

export type ChainStepKind = 'draw' | 'guess';

export type ChainPhase = 'choosing' | 'chain' | 'reveal' | 'done';

export interface ChainStepView {
  index: number;
  seat: string;
  kind: ChainStepKind;
  done: boolean;
  /** 这一棒的词是系统代答。 */
  auto?: boolean;
  /** 该画却没画出来。 */
  broken?: boolean;
  /** 走查放到这一棒之后才有。 */
  word?: string;
  /** 走查放到这一幅画之后才有。 */
  segments?: DrawingSegment[];
  /** 这一幅画收到的赞，走查放到它之后才有。 */
  likes?: { seat: string; say?: string }[];
  /** 猜的词和上一棒的词一致；代答和断棒没有这个判定。 */
  caught?: boolean;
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
  /** 参与接住的次数，用于排名的并列判定。 */
  caught: number;
}

/** 后台要界面离屏渲染的画：渲染成 512 × 384 的 PNG 后按 `snapshot` 回传，不显示在屏幕上。 */
export interface ChainRenderRequest {
  requestId: string;
  step: number;
  segments: DrawingSegment[];
}

export interface ChainView {
  laps: 1 | 2;
  phase: ChainPhase;
  /** 当前棒次；走查开始后是总棒数。 */
  current: number;
  stepCount: number;
  steps: ChainStepView[];
  /** 当前这一棒是不是用户自己的。 */
  mine: boolean;
  /** 用户这一棒要画的词。 */
  myWord?: string;
  /** 用户这一棒要猜的画。 */
  myPicture?: DrawingSegment[];
  /** 用户这一棒的词由系统代答，因为上一棒没画出来。 */
  brokenBefore?: boolean;
  /** 只有用户在选第一个词时才有。 */
  choices?: { answer: string; category: string }[];
  /** 当前这一棒已经过的秒数（按后台时钟，暂停时冻结）。 */
  elapsed: number;
  limit: number | null;
  /** 用户的猜棒要先回 `turn-shown`，倒计时才开始。 */
  awaitingShown?: boolean;
  /** 走查进度：已经放完的步数，以及总步数。 */
  revealAt: number;
  revealCount: number;
  /** 原词，走查开始后才有。 */
  origin?: string;
  /** 最后一棒的词，走查放完后才有。 */
  ending?: string;
  /** 最后一棒与原词一致且不是代答。 */
  complete?: boolean;
  /** 用户已经点过赞的画。 */
  myVotes: number[];
  /** 得票最多的那一幅画的棒次，走查放完后才有。 */
  bestDrawing?: number;
  /** 走查放完、分数落库后才有。 */
  scores?: Record<string, ChainSeatScore>;
  /** 聊天区：接龙里聊天只是气氛，不参与答题。 */
  feed: FeedEntry[];
  /** 需要界面离屏渲染的画。 */
  renderRequests: ChainRenderRequest[];
}
