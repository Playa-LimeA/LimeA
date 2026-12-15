/**
 * 谎言监狱（代码里沿用立项名 bluff-tavern）的牌组、时限、用量估算与排名。
 * 后台用它判定规则，界面用它展示规则说明和开局页的预计调用次数。
 */

export const FACES = ['deepseek', 'claude', 'gpt', 'gemini'] as const;
export type Face = (typeof FACES)[number];

export const FACE_NAMES: Record<Face, string> = {
  deepseek: 'DeepSeek',
  claude: 'Claude',
  gpt: 'GPT',
  gemini: 'Gemini',
};

/** 每局随机一位当万用牌，只有 2 张；其余三位各 6 张，共 20 张。 */
export const WILD_COUNT = 2;
export const FACE_COUNT = 6;
export const HAND_SIZE = 5;
export const MAX_PLAY = 3;

/** 案底上限：每局给每个人抽 2 到 5 个章，谁都不知道。 */
export const MIN_LIMIT = 2;
export const MAX_LIMIT = 5;

export const MIN_CHARACTERS = 1;
export const MAX_CHARACTERS = 3;
export const GAME_COUNTS = [1, 3, 5] as const;
export type GameCount = (typeof GAME_COUNTS)[number];

/** 用户每手的时限、界面迟迟不发 turn-shown 的兜底、翻牌阶段的兜底（秒）。 */
export const TURN_SECONDS = 30;
export const TURN_FALLBACK_SECONDS = 180;
export const REVEAL_FALLBACK_SECONDS = 60;

/** 角色台词最多 24 个字。 */
export const MAX_LINE_CHARS = 24;

/**
 * 预计调用次数的范围（设计 4.5）：一局的轮数约等于总章数，约“收押人数 × 3.5 + 1”；
 * 每轮 2 到 20 手，角色的那部分各一次调用，另加 1 到 2 次反应调用和 10% 的重试。
 */
export function estimateCalls(characters: number, games: number): { min: number; max: number } {
  const players = characters + 1;
  const rounds = (players - 1) * 3.5 + 1;
  const share = characters / players;
  const min = rounds * (4 * share + 1) * 1.1 * games;
  const max = rounds * (10 * share + 2) * 1.1 * games;
  return { min: Math.round(min / 5) * 5 || 5, max: Math.round(max / 5) * 5 || 10 };
}

export interface BluffTotals {
  wins: number;
  stamps: number;
}

/** 多局排名：获胜局数多的在前，相同再比总章数（少的在前），仍相同则并列。 */
export function rankSeats(totals: Record<string, BluffTotals>): Record<string, number> {
  const ids = Object.keys(totals);
  const better = (a: BluffTotals, b: BluffTotals) =>
    a.wins !== b.wins ? a.wins > b.wins : a.stamps < b.stamps;
  return Object.fromEntries(
    ids.map((id) => [id, 1 + ids.filter((other) => better(totals[other]!, totals[id]!)).length]),
  );
}
