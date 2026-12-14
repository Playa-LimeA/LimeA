import {
  LINE_GAP_SECONDS,
  LINE_MAX_CHARS,
  LINES_PER_ROUND,
  MENTION_LIMIT,
  checkCharacterLine,
  emptyPacing,
  hitsBlockedWord,
  recordLine,
  type LinePacing,
  type LineVerdict,
} from '../kernel/character-lines.ts';

export {
  LINE_GAP_SECONDS,
  LINE_MAX_CHARS,
  LINES_PER_ROUND,
  MENTION_LIMIT,
  checkCharacterLine,
  emptyPacing,
  hitsBlockedWord,
  recordLine,
  type LinePacing,
  type LineVerdict,
};

export const USER_REPLY_LIMIT = 3;
export const RECENT_CHAT_FOR_PROMPT = 8;

/**
 * 用户发言后挑一位角色回复：被 @ 的角色优先，其次是消息里提到名字的，
 * 再其次是最久没说话的。返回 undefined 表示没有合适的角色。
 */
export function pickReplier(input: {
  text: string;
  characters: readonly { seat: string; name: string }[];
  pacing: LinePacing;
}): string | undefined {
  const { text, characters, pacing } = input;
  const at = characters.find((character) => text.includes(`@${character.name}`));
  if (at) return at.seat;
  const named = characters.find((character) => text.includes(character.name));
  if (named) return named.seat;
  return [...characters].sort(
    (a, b) => (pacing.lastAt[a.seat] ?? -Infinity) - (pacing.lastAt[b.seat] ?? -Infinity),
  )[0]?.seat;
}
