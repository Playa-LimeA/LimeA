/** 谁是卧底的人数、胜负和计分。后台用它判定和计分，界面用它展示规则和得分明细。 */

export type Side = 'civilian' | 'undercover';

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 8;

export const UNDERCOVER_SCORES = {
  undercoverWin: 4,
  undercoverSurvive: 2,
  civilianWinAlive: 3,
  civilianWinOut: 1,
  correctVote: 1,
} as const;

/** 4 到 5 人 1 个卧底，6 到 8 人 2 个。 */
export function undercoverCount(players: number): number {
  return players >= 6 ? 2 : 1;
}

/** 打满“开局人数 + 1”轮仍未分出胜负时卧底获胜，防止连续无人出局。 */
export function roundLimit(startCount: number): number {
  return startCount + 1;
}

/** 每轮结束后判定，按顺序检查四个条件；还没分出胜负时返回 null。 */
export function checkWinner(input: {
  alive: readonly string[];
  undercover: readonly string[];
  roundsPlayed: number;
  startCount: number;
}): Side | null {
  const spies = input.alive.filter((id) => input.undercover.includes(id)).length;
  const civilians = input.alive.length - spies;
  if (spies === 0) return 'civilian';
  if (spies >= civilians) return 'undercover';
  if (input.alive.length <= 3) return 'undercover';
  if (input.roundsPlayed >= roundLimit(input.startCount)) return 'undercover';
  return null;
}

export interface GameScore {
  /** 胜负分：卧底获胜 4、平民获胜存活 3 / 出局 1，输的一方 0。 */
  base: number;
  /** 卧底获胜且存活到最后的加分。 */
  survive: number;
  /** 投中卧底的次数，每次 1 分。 */
  hits: number;
  total: number;
}

export function scoreGame(input: {
  seats: readonly string[];
  undercover: readonly string[];
  alive: readonly string[];
  winner: Side;
  votes: readonly { voter: string; target: string | null }[];
}): Record<string, GameScore> {
  const scores: Record<string, GameScore> = {};
  for (const seat of input.seats) {
    const spy = input.undercover.includes(seat);
    const alive = input.alive.includes(seat);
    let base = 0;
    let survive = 0;
    if (input.winner === 'undercover' && spy) {
      base = UNDERCOVER_SCORES.undercoverWin;
      survive = alive ? UNDERCOVER_SCORES.undercoverSurvive : 0;
    } else if (input.winner === 'civilian' && !spy) {
      base = alive ? UNDERCOVER_SCORES.civilianWinAlive : UNDERCOVER_SCORES.civilianWinOut;
    }
    const hits = input.votes.filter(
      (vote) =>
        vote.voter === seat && vote.target !== null && input.undercover.includes(vote.target),
    ).length;
    scores[seat] = {
      base,
      survive,
      hits,
      total: base + survive + hits * UNDERCOVER_SCORES.correctVote,
    };
  }
  return scores;
}

export interface RankedUndercoverPlayer {
  id: string;
  total: number;
  wins: number;
  hits: number;
}

/** 按总分、获胜局数、投中卧底次数排名；全部相同则并列，名次从 1 开始。 */
export function rankUndercover<T extends RankedUndercoverPlayer>(
  players: readonly T[],
): (T & { place: number })[] {
  const sorted = [...players].sort(
    (a, b) => b.total - a.total || b.wins - a.wins || b.hits - a.hits,
  );
  const places: number[] = [];
  sorted.forEach((player, index) => {
    const previous = sorted[index - 1];
    places.push(
      previous &&
        previous.total === player.total &&
        previous.wins === player.wins &&
        previous.hits === player.hits
        ? places[index - 1]!
        : index + 1,
    );
  });
  return sorted.map((player, index) => ({ ...player, place: places[index]! }));
}

/** 用量估算：每位角色每轮 3 次，一局约“人数 ÷ 2”轮，另加 10% 留给重试和平票。 */
export function estimateCalls(characters: number, games: number): number {
  const players = characters + 1;
  return Math.round(characters * 3 * Math.ceil(players / 2) * games * 1.1);
}
