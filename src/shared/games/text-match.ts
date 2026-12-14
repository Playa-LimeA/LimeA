/** 游戏中心共用的答案与关键词规范化及包含判定。 */

const TRAILING_PARTICLES = /^[是]+|[是吗吧呢啦呀嘛哦]+$/gu;
const PUNCTUATION = /[\p{P}\p{S}\s]+/gu;

/** 规范化后与目标词或任一别名完全一致才算命中。 */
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

/** 一句话里是否说出了目标词或别名。 */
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
