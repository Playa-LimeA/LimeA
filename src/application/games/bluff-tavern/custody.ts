import {
  MAX_LIMIT,
  MIN_LIMIT,
  type BluffTotals,
} from '../../../shared/games/bluff-tavern/scoring.ts';
import { randomInt, type RngState } from '../kernel/rng.ts';

/**
 * 嫌疑章与收押（设计 2.5），说谎牌和以后的吹牛骰两种模式共用：
 * 每局给每个人抽一个谁都不知道的案底上限，受罚盖一个章，攒到上限就被收押。
 */

export interface Custody {
  /** 案底上限，只在被收押时和一局结束后公开。 */
  limits: Record<string, number>;
  stamps: Record<string, number>;
  /** 按收押先后排列。 */
  jailed: string[];
}

export function drawLimits(rng: RngState, seats: readonly string[]): Custody {
  return {
    limits: Object.fromEntries(seats.map((id) => [id, randomInt(rng, MIN_LIMIT, MAX_LIMIT)])),
    stamps: Object.fromEntries(seats.map((id) => [id, 0])),
    jailed: [],
  };
}

/** 盖一个章；攒到上限时收押。第一个章因为上限至少是 2，一定放过。 */
export function penalize(custody: Custody, seat: string): { custody: Custody; jailed: boolean } {
  const stamps = (custody.stamps[seat] ?? 0) + 1;
  const jailed = stamps >= (custody.limits[seat] ?? MAX_LIMIT);
  return {
    custody: {
      limits: custody.limits,
      stamps: { ...custody.stamps, [seat]: stamps },
      jailed: jailed && !custody.jailed.includes(seat) ? [...custody.jailed, seat] : custody.jailed,
    },
    jailed,
  };
}

/** 一局结束：赢家获胜局数加一。章数已在每次受罚时累计。 */
export function settleGame(totals: Record<string, BluffTotals>, winner: string): void {
  const entry = totals[winner];
  if (entry) entry.wins += 1;
}
