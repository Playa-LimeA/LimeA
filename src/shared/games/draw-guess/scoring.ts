/** 你画我猜的计分常量与纯函数。后台用它算分，界面用它展示规则和得分明细。 */

export const ROUND_SECONDS = 90;
export const ANSWER_CHANCES = 3;

/** 时间分：每 15 秒一档，档位起点包含在内，第 90 秒仍算最后一档。 */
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

export const PAINTER_SHARE_POINTS = 60;
export const PAINTER_QUICK_BONUS = 20;
export const PAINTER_QUICK_SECONDS = 30;

export function timeTierIndex(elapsedSeconds: number): number {
  const clamped = Math.min(Math.max(elapsedSeconds, 0), ROUND_SECONDS);
  let index = 0;
  TIME_TIERS.forEach((tier, i) => {
    if (clamped >= tier.from) index = i;
  });
  return index;
}

export function timePoints(elapsedSeconds: number): number {
  return TIME_TIERS[timeTierIndex(elapsedSeconds)]?.points ?? 0;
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
): PainterScore {
  const share =
    guesserCount > 0 ? Math.round((PAINTER_SHARE_POINTS * correctCount) / guesserCount) : 0;
  const quickBonus =
    firstCorrectSeconds !== undefined && firstCorrectSeconds < PAINTER_QUICK_SECONDS
      ? PAINTER_QUICK_BONUS
      : 0;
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

const TRAILING_PARTICLES = /^[是]+|[是吗吧呢啦呀嘛哦]+$/gu;
const PUNCTUATION = /[\p{P}\p{S}\s]+/gu;

/** 规范化后与答案或任一别名完全一致才算答对。 */
export function normalizeGuess(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(PUNCTUATION, '')
    .replace(TRAILING_PARTICLES, '');
}

export function isCorrectGuess(
  text: string,
  answer: string,
  aliases: readonly string[] = [],
): boolean {
  const guess = normalizeGuess(text);
  return guess.length > 0 && [answer, ...aliases].some((item) => normalizeGuess(item) === guess);
}

/** 聊天消息里是否说出了答案或别名。 */
export function mentionsAnswer(
  text: string,
  answer: string,
  aliases: readonly string[] = [],
): boolean {
  const message = normalizeGuess(text);
  return [answer, ...aliases].some((item) => {
    const target = normalizeGuess(item);
    return target.length > 0 && message.includes(target);
  });
}
