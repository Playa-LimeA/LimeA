import { z } from 'zod';
import { normalizeGuess } from '../../../shared/games/text-match.ts';
import type { WordPair } from './words.ts';

/** 模型生成谁是卧底主题词对库的提示词、结构校验与清洗规则。 */

export const MIN_UNDERCOVER_PAIRS = 8;
export const MAX_UNDERCOVER_PAIRS = 40;
export const MAX_SAVED_UNDERCOVER_WORD_BANKS = 50;
export const UNDERCOVER_WORD_BANK_TIMEOUT_MS = 90_000;

const MIN_WORD_CHARS = 2;
const MAX_WORD_CHARS = 8;
const MAX_CATEGORY_CHARS = 10;
const MAX_BANK_NAME_CHARS = 24;
const DISALLOWED_WORD_CHARS = /[\p{P}\p{S}\s]/u;

export const undercoverWordBankOutputSchema = z.object({
  name: z.string().optional(),
  pairs: z.array(
    z.object({
      first: z.string(),
      second: z.string(),
      category: z.string().optional(),
      difficulty: z.number().optional(),
    }),
  ),
});

export function undercoverWordBankPrompt(themePrompt: string): string {
  return [
    '你正在为“谁是卧底”游戏制作一份中文主题词对库。',
    `用户指定的主题要求：${themePrompt}`,
    '',
    '请一次性生成 24 到 32 对适合玩“谁是卧底”的中文词对，并返回结构化结果：',
    '- name：给这份主题词对库起一个简短好懂的中文名称（2 到 16 个字）。',
    '- pairs：词对数组，每条包含 first、second、category、difficulty：',
    '  1. first 与 second：语义相近、同类但有清晰区别的两个中文词（例如“饺子/包子”“拿铁/美式”）。每个词 2 到 8 个字，不要带标点或空格，不要出单字词，也不要以“吧/吗/呢/啦/呀/嘛/哦”等语气字结尾导致只剩一个字。',
    '  2. 词对内两个词不能互为子串（例如不要出“牛奶”和“鲜牛奶”）。',
    '  3. 整份词库里所有词必须全局不重复（每个词最多出现一次）。',
    '  4. category：1 到 8 个字的短类别（例如“美食”“道具”“职业”），不能包含该词对里的词。',
    '  5. difficulty：1（容易区分）、2（中等）、3（很像较难），三档尽量均衡分布。',
  ].join('\n');
}

function charLength(text: string): number {
  return [...text].length;
}

function validWord(raw: string): string | null {
  const text = raw.trim();
  const len = charLength(text);
  if (len < MIN_WORD_CHARS || len > MAX_WORD_CHARS) return null;
  if (DISALLOWED_WORD_CHARS.test(text)) return null;
  if (charLength(normalizeGuess(text)) < MIN_WORD_CHARS) return null;
  return text;
}

function cleanCategory(raw: string | undefined, firstNorm: string, secondNorm: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '主题';
  const sliced = [...trimmed].slice(0, MAX_CATEGORY_CHARS).join('');
  const norm = normalizeGuess(sliced);
  if (!norm || norm.includes(firstNorm) || norm.includes(secondNorm)) return '主题';
  return sliced;
}

function cleanBankName(raw: string | undefined, themePrompt: string): string {
  const candidate = (raw ?? '').trim() || themePrompt.trim();
  const sliced = [...candidate].slice(0, MAX_BANK_NAME_CHARS).join('').trim();
  return sliced || '自定义主题';
}

export function sanitizeGeneratedUndercoverWordBank(
  raw: unknown,
  themePrompt: string,
): { name: string; pairs: WordPair[] } {
  const parsed = undercoverWordBankOutputSchema.parse(raw);
  const seen = new Set<string>();
  const pairs: WordPair[] = [];
  for (const item of parsed.pairs) {
    if (pairs.length >= MAX_UNDERCOVER_PAIRS) break;
    const first = validWord(item.first);
    const second = validWord(item.second);
    if (!first || !second) continue;
    const firstNorm = normalizeGuess(first);
    const secondNorm = normalizeGuess(second);
    if (firstNorm === secondNorm) continue;
    if (firstNorm.includes(secondNorm) || secondNorm.includes(firstNorm)) continue;
    if (seen.has(firstNorm) || seen.has(secondNorm)) continue;
    seen.add(firstNorm);
    seen.add(secondNorm);

    const difficulty: 1 | 2 | 3 =
      item.difficulty === 1 || item.difficulty === 3 ? item.difficulty : 2;
    pairs.push({
      id: `cp${pairs.length + 1}`,
      words: [first, second],
      category: cleanCategory(item.category, firstNorm, secondNorm),
      difficulty,
    });
  }
  return { name: cleanBankName(parsed.name, themePrompt), pairs };
}
