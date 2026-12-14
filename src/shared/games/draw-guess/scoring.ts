/** 你画我猜的计分常量与纯函数。后台用它算分，界面用它展示规则和得分明细。 */

export const ROUND_SECONDS = 90;
export const ROUND_SECONDS_OPTIONS = [60, 90, 120, 180] as const;
export type RoundSecondsOption = (typeof ROUND_SECONDS_OPTIONS)[number];
export const ANSWER_CHANCES = 3;

/** 时间分：默认 90 秒按每 15 秒一档；自定义时长按总时长等比切分 6 档。 */
export const TIME_TIERS: readonly { from: number; points: number }[] = [
  { from: 0, points: 50 },
  { from: 15, points: 40 },
  { from: 30, points: 30 },
  { from: 45, points: 20 },
  { from: 60, points: 12 },
  { from: 75, points: 6 },
];

/** 名次分：第 1、2、3 名，其后都按最后一项。 */
export const RANK_POINTS: readonly number[] = [30, 20, 12, 6];

/** 接龙模式：相邻接住时画的人和猜的人各得的分、每票分、最佳画作、完整接龙。 */
export const CHAIN_RELAY_POINTS = 3;
export const CHAIN_VOTE_POINTS = 2;
export const CHAIN_BEST_POINTS = 3;
export const CHAIN_COMPLETE_POINTS = 2;
/** 接龙模式：用户猜一棒的时限，以及界面迟迟没回报已显示时的兜底。 */
export const CHAIN_GUESS_SECONDS = 20;
export const CHAIN_SHOWN_FALLBACK_SECONDS = 180;

export const PAINTER_SHARE_POINTS = 60;
export const PAINTER_QUICK_BONUS = 20;
export const PAINTER_QUICK_SECONDS = 30;

export function timeTierIndex(elapsedSeconds: number, roundSeconds = ROUND_SECONDS): number {
  const total = roundSeconds > 0 ? roundSeconds : ROUND_SECONDS;
  const scale = total / ROUND_SECONDS;
  const clamped = Math.min(Math.max(elapsedSeconds, 0), total);
  let index = 0;
  TIME_TIERS.forEach((tier, i) => {
    if (clamped >= tier.from * scale) index = i;
  });
  return index;
}

export function timePoints(elapsedSeconds: number, roundSeconds = ROUND_SECONDS): number {
  return TIME_TIERS[timeTierIndex(elapsedSeconds, roundSeconds)]?.points ?? 0;
}

/** rank 从 1 开始。 */
export function rankPoints(rank: number): number {
  return RANK_POINTS[Math.min(Math.max(rank, 1), RANK_POINTS.length) - 1] ?? 0;
}

export interface PainterScore {
  share: number;
  quickBonus: number;
  total: number;
}

export function painterScore(
  correctCount: number,
  guesserCount: number,
  firstCorrectSeconds: number | undefined,
  roundSeconds = ROUND_SECONDS,
): PainterScore {
  const total = roundSeconds > 0 ? roundSeconds : ROUND_SECONDS;
  const quickLimit = PAINTER_QUICK_SECONDS * (total / ROUND_SECONDS);
  const share =
    guesserCount > 0 ? Math.round((PAINTER_SHARE_POINTS * correctCount) / guesserCount) : 0;
  const quickBonus =
    firstCorrectSeconds !== undefined && firstCorrectSeconds < quickLimit ? PAINTER_QUICK_BONUS : 0;
  return { share, quickBonus, total: share + quickBonus };
}

export interface RankedPlayer {
  id: string;
  total: number;
  firstCorrectCount: number;
  correctCount: number;
}

/** 按总分、第一个答对的次数、猜对总次数排名；全部相同则并列，名次从 1 开始。 */
export function rankPlayers<T extends RankedPlayer>(
  players: readonly T[],
): (T & { place: number })[] {
  const sorted = [...players].sort(
    (a, b) =>
      b.total - a.total ||
      b.firstCorrectCount - a.firstCorrectCount ||
      b.correctCount - a.correctCount,
  );
  return sorted.map((player, index) => {
    let place = index + 1;
    const previous = sorted[index - 1];
    if (
      previous &&
      previous.total === player.total &&
      previous.firstCorrectCount === player.firstCorrectCount &&
      previous.correctCount === player.correctCount
    )
      place = index;
    return { ...player, place };
  });
}

export { isCorrectGuess, mentionsAnswer, normalizeGuess } from '../text-match.ts';
