import { marked } from 'marked';
import { skillIdentitySchema } from './contracts/skills.ts';
import { pluginId } from './contracts/plugin-common.ts';

const identities = { skill: skillIdentitySchema, plugin: pluginId };
export type MentionKind = keyof typeof identities;
const sigils = { skill: '$', plugin: '@' } as const;

export type ComposerMention = ({ kind: 'skill' } | { kind: 'plugin' }) & {
  name: string;
  label: string;
  start: number;
  end: number;
  value: string;
};

/** A readable user request, never a host command or a source of tool permissions. */
export function serializeComposerMention(
  kind: MentionKind,
  name: string,
  displayName = name,
): string {
  identities[kind].parse(name);
  const label =
    displayName
      .replace(/[[\]\\\r\n`]/g, ' ')
      .trim()
      .slice(0, 193) || name;
  return `[${sigils[kind]}${label}](${kind}://${name})`;
}

/** Reuse Markdown syntax recognition while keeping exact original-text offsets. */
export function composerMentions(text: string): ComposerMention[] {
  if (!text.includes('](skill://') && !text.includes('](plugin://')) return [];
  const candidates = new Map<string, ComposerMention>();
  let prefix = 'limea-composer-mention:';
  while (text.includes(prefix)) prefix = `x-${prefix}`;
  // Unique temporary hrefs identify each occurrence even when the lexer removes
  // list/quote prefixes or normalizes line endings. They never enter saved content.
  const probe = text.replace(
    /\[([$@])([^[\]\\\r\n`]+)\]\((skill|plugin):\/\/([a-z0-9._:-]+)\)/g,
    (
      value: string,
      sigil: string,
      label: string,
      kind: MentionKind,
      name: string,
      start: number,
    ) => {
      if (sigils[kind] !== sigil || !identities[kind].safeParse(name).success) return value;
      const href = `${prefix}${start}`;
      candidates.set(href, { kind, name, label, start, end: start + value.length, value });
      return `[${sigil}${label}](${href})`;
    },
  );
  const mentions: ComposerMention[] = [];
  const seen = new Set<number>();
  void marked.walkTokens(marked.lexer(probe), (token) => {
    if (token.type !== 'link') return;
    const mention = candidates.get(token.href);
    if (
      mention &&
      !seen.has(mention.start) &&
      token.raw === `[${sigils[mention.kind]}${mention.label}](${token.href})`
    ) {
      seen.add(mention.start);
      mentions.push(mention);
    }
  });
  return mentions.sort((a, b) => a.start - b.start);
}

export function composerMentionDisplayText(text: string): string {
  let result = '';
  let cursor = 0;
  for (const mention of composerMentions(text)) {
    result += text.slice(cursor, mention.start) + mention.label;
    cursor = mention.end;
  }
  return result + text.slice(cursor);
}
