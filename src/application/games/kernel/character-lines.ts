import { mentionsAnswer, normalizeGuess } from '../../../shared/games/text-match.ts';
import type { BanterLevel } from '../../../shared/games/draw-guess/view.ts';

/** 游戏中心共用的角色台词节奏、点名上限与屏蔽词检查，全部由后台执行。 */
export const LINE_MAX_CHARS = 40;
export const LINE_GAP_SECONDS = 10;
export const MENTION_LIMIT = 2;
export const LINES_PER_ROUND: Record<BanterLevel, number> = { 0: 0, 1: 1, 2: 2, 3: 3 };

/** 内置的侮辱和歧视词表。命中的台词直接丢弃。 */
const BLOCKED = [
  '傻逼',
  '煞笔',
  '傻b',
  'sb',
  '智障',
  '弱智',
  '脑残',
  '废物',
  '垃圾人',
  '贱人',
  '婊',
  '去死',
  '滚蛋',
  '尼玛',
  '妈的',
  '操你',
  '残废',
  '死胖子',
  '丑八怪',
  '黑鬼',
  '支那',
  '基佬',
  '娘炮',
  '乡巴佬',
  '穷鬼',
];

export function hitsBlockedWord(text: string): boolean {
  const normalized = normalizeGuess(text);
  return BLOCKED.some((word) => normalized.includes(normalizeGuess(word)));
}

/** 规整空白后按码点截断到指定字数。 */
export function truncateChars(text: string, maxChars: number): string {
  return [...text.trim().replace(/\s+/g, ' ')].slice(0, maxChars).join('');
}

export interface LinePacing {
  /** 本轮每位角色已说的句数。 */
  lines: Record<string, number>;
  /** 每位角色上一句的时间（按单调秒数记录）。 */
  lastAt: Record<string, number>;
  /** 本轮每个人被点名的次数。 */
  mentions: Record<string, number>;
}

export function emptyPacing(): LinePacing {
  return { lines: {}, lastAt: {}, mentions: {} };
}

export type LineVerdict =
  | { ok: true; text: string; mentioned: string[] }
  | { ok: false; reason: 'answer' | 'blocked' | 'pace' | 'empty' };

/**
 * 检查一句角色台词能否显示。at 是单调递增的秒数（毫秒时间戳 / 1000 即可）。
 * names 是其他座位的显示名，用来统计点名次数。
 */
export function checkCharacterLine(input: {
  text: string;
  seat: string;
  at: number;
  banter: BanterLevel;
  pacing: LinePacing;
  answer: string | null;
  aliases: readonly string[];
  names: Record<string, string>;
}): LineVerdict {
  const text = truncateChars(input.text, LINE_MAX_CHARS);
  if (!text) return { ok: false, reason: 'empty' };
  if (input.answer && mentionsAnswer(text, input.answer, input.aliases))
    return { ok: false, reason: 'answer' };
  if (hitsBlockedWord(text)) return { ok: false, reason: 'blocked' };
  const { pacing, seat } = input;
  if ((pacing.lines[seat] ?? 0) >= LINES_PER_ROUND[input.banter])
    return { ok: false, reason: 'pace' };
  const last = pacing.lastAt[seat];
  if (last !== undefined && input.at - last < LINE_GAP_SECONDS)
    return { ok: false, reason: 'pace' };
  const mentioned = Object.entries(input.names)
    .filter(([id, name]) => id !== seat && name && text.includes(name))
    .map(([id]) => id);
  if (mentioned.some((id) => (pacing.mentions[id] ?? 0) >= MENTION_LIMIT))
    return { ok: false, reason: 'pace' };
  return { ok: true, text, mentioned };
}

export function recordLine(
  pacing: LinePacing,
  seat: string,
  at: number,
  mentioned: readonly string[],
): LinePacing {
  const mentions = { ...pacing.mentions };
  for (const id of mentioned) mentions[id] = (mentions[id] ?? 0) + 1;
  return {
    lines: { ...pacing.lines, [seat]: (pacing.lines[seat] ?? 0) + 1 },
    lastAt: { ...pacing.lastAt, [seat]: at },
    mentions,
  };
}
