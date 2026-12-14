import { z } from 'zod';
import { normalizeGuess } from '../../../shared/games/text-match.ts';
import type { Word } from './words.ts';

/** 模型生成你画我猜主题题库的提示词、结构校验与清洗规则。 */

export const MIN_WORD_BANK_WORDS = 12;
export const MAX_WORD_BANK_WORDS = 50;
export const MAX_SAVED_WORD_BANKS = 50;
export const WORD_BANK_TIMEOUT_MS = 90_000;

const MIN_WORD_CHARS = 2;
const MAX_WORD_CHARS = 8;
const MAX_CATEGORY_CHARS = 10;
const MAX_BANK_NAME_CHARS = 24;
const MAX_ALIASES_PER_WORD = 4;
const DISALLOWED_WORD_CHARS = /[\p{P}\p{S}\s]/u;

export const wordBankOutputSchema = z.object({
  name: z.string().optional(),
  words: z.array(
    z.object({
      answer: z.string(),
      category: z.string().optional(),
      difficulty: z.number().optional(),
      aliases: z.array(z.string()).optional(),
    }),
  ),
});

export function wordBankPrompt(themePrompt: string): string {
  return [
    '你正在为“你画我猜”游戏制作一份中文主题词库。',
    `用户指定的主题要求：${themePrompt}`,
    '',
    '请一次性生成 36 到 45 个适合画出来、也容易让人看图猜出的中文题目，并返回结构化结果：',
    '- name：给这份主题题库起一个简短好懂的中文名称（2 到 16 个字）。',
    '- words：词条数组，每条包含 answer、category、difficulty、aliases：',
    '  1. answer：2 到 8 个字的具体事物、人物、食物、道具、动物、场景或易画动作；不能出现单字词，不要出抽象概念或生僻词。',
    '  2. category：1 到 8 个字的短类别提示（例如“食物”“角色”“道具”“场景”），用于游戏中给猜题人做提示，不能直接包含答案本身。',
    '  3. difficulty：1（容易画）、2（中等）、3（较难），三档尽量均衡分布，每档至少 8 个词。',
    '  4. aliases：常见同义词数组（可为空数组 []），每个别名也必须是 2 到 8 个字，且不能与其他题目的答案或别名重复。',
    '  5. 整份词库不能有重复题目，也不要带序号或标点。',
  ].join('\n');
}

function charLength(text: string): number {
  return [...text].length;
}

function validDisplayWord(raw: string): string | null {
  const text = raw.trim();
  const len = charLength(text);
  if (len < MIN_WORD_CHARS || len > MAX_WORD_CHARS) return null;
  if (DISALLOWED_WORD_CHARS.test(text)) return null;
  if (charLength(normalizeGuess(text)) < MIN_WORD_CHARS) return null;
  return text;
}

function cleanCategory(raw: string | undefined, answerNorm: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '主题';
  const sliced = [...trimmed].slice(0, MAX_CATEGORY_CHARS).join('');
  const norm = normalizeGuess(sliced);
  if (!norm || norm.includes(answerNorm)) return '主题';
  return sliced;
}

function cleanBankName(raw: string | undefined, themePrompt: string): string {
  const candidate = (raw ?? '').trim() || themePrompt.trim();
  const sliced = [...candidate].slice(0, MAX_BANK_NAME_CHARS).join('').trim();
  return sliced || '自定义主题';
}

export function sanitizeGeneratedWordBank(
  raw: unknown,
  themePrompt: string,
): { name: string; words: Word[] } {
  const parsed = wordBankOutputSchema.parse(raw);
  const seen = new Set<string>();
  const words: Word[] = [];
  for (const item of parsed.words) {
    if (words.length >= MAX_WORD_BANK_WORDS) break;
    const answer = validDisplayWord(item.answer);
    if (!answer) continue;
    const answerKey = normalizeGuess(answer);
    if (seen.has(answerKey)) continue;
    seen.add(answerKey);

    const aliases: string[] = [];
    for (const candidate of item.aliases ?? []) {
      if (aliases.length >= MAX_ALIASES_PER_WORD) break;
      const alias = validDisplayWord(candidate);
      if (!alias) continue;
      const aliasKey = normalizeGuess(alias);
      if (seen.has(aliasKey)) continue;
      seen.add(aliasKey);
      aliases.push(alias);
    }

    const difficulty: 1 | 2 | 3 =
      item.difficulty === 1 || item.difficulty === 3 ? item.difficulty : 2;
    words.push({
      answer,
      category: cleanCategory(item.category, answerKey),
      difficulty,
      aliases,
    });
  }
  return { name: cleanBankName(parsed.name, themePrompt), words };
}
