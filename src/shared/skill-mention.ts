import { marked } from 'marked';
import { skillIdentitySchema } from './contracts/skills.ts';

export interface SkillMention {
  name: string;
  label: string;
  start: number;
  end: number;
  value: string;
}

/** A readable user request, never a host command or a source of tool permissions. */
export function serializeSkillMention(name: string, displayName = name): string {
  skillIdentitySchema.parse(name);
  const label =
    displayName
      .replace(/[[\]\\\r\n`]/g, ' ')
      .trim()
      .slice(0, 193) || name;
  return `[$${label}](skill://${name})`;
}

/** Reuse Markdown syntax recognition while keeping exact original-text offsets. */
export function skillMentions(text: string): SkillMention[] {
  if (!text.includes('](skill://')) return [];
  const candidates = new Map<string, SkillMention>();
  let prefix = 'limea-skill-mention:';
  while (text.includes(prefix)) prefix = `x-${prefix}`;
  // Unique temporary hrefs identify each occurrence even when the lexer removes
  // list/quote prefixes or normalizes line endings. They never enter saved content.
  const probe = text.replace(
    /\[\$([^[\]\\\r\n`]+)\]\(skill:\/\/([a-z0-9._:-]+)\)/g,
    (value: string, label: string, name: string, start: number) => {
      if (!skillIdentitySchema.safeParse(name).success) return value;
      const href = `${prefix}${start}`;
      candidates.set(href, { name, label, start, end: start + value.length, value });
      return `[$${label}](${href})`;
    },
  );
  const mentions: SkillMention[] = [];
  const seen = new Set<number>();
  void marked.walkTokens(marked.lexer(probe), (token) => {
    if (token.type !== 'link') return;
    const mention = candidates.get(token.href);
    if (mention && !seen.has(mention.start) && token.raw === `[$${mention.label}](${token.href})`) {
      seen.add(mention.start);
      mentions.push(mention);
    }
  });
  return mentions.sort((a, b) => a.start - b.start);
}

export function skillMentionDisplayText(text: string): string {
  let result = '';
  let cursor = 0;
  for (const mention of skillMentions(text)) {
    result += text.slice(cursor, mention.start) + mention.label;
    cursor = mention.end;
  }
  return result + text.slice(cursor);
}
