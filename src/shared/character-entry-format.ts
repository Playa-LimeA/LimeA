import { marked } from 'marked';
import { parseWorldbookEntries } from './worldbook-format.ts';

export type WorldbookDraft = {
  name: string;
  id: string;
  triggers: string;
  permanent: boolean;
  linkedTriggers: string;
  content: string;
  retainedFields?: Array<{ key: '内在价值' | '优先级'; value: string }>;
};
export type ExampleDraft = { description: string; quote: string };
export type EntryPart<T> = { value: T; raw: string };
export type EntryFile<T> = { prefix: string; entries: EntryPart<T>[] };

/** Only expose entries whose data can be edited without discarding unknown fields. */
export function readWorldbook(source: string): EntryFile<WorldbookDraft> | null {
  if (!source.trim()) return { prefix: source, entries: [] };
  const tokens = marked.lexer(source);
  if (tokens.map((token) => token.raw).join('') !== source) return null;
  let prefix = '';
  const chunks: string[] = [];
  for (const token of tokens) {
    if (token.type === 'heading' && token.depth === 2 && /^ {0,3}##[ \t]+/.test(token.raw)) {
      chunks.push(token.raw);
    } else if (chunks.length) chunks[chunks.length - 1] += token.raw;
    else prefix += token.raw;
  }
  if (!chunks.length) return null;
  const entries: EntryPart<WorldbookDraft>[] = [];
  for (const raw of chunks) {
    const body = marked.lexer(raw);
    const retainedFields: NonNullable<WorldbookDraft['retainedFields']> = [];
    let foundContent = false;
    for (const token of body) {
      if (token.type === 'heading' || token.type === 'space') continue;
      if (foundContent) break;
      if (token.type !== 'list') {
        foundContent = true;
        continue;
      }
      for (const item of token.items as Array<{ text: string }>) {
        const match = /^(内在价值|优先级)\s*[:：]\s*([\s\S]*)$/.exec(item.text);
        if (match) {
          if (match[2]!.includes('\n')) return null;
          retainedFields.push({ key: match[1] as '内在价值' | '优先级', value: match[2]! });
        }
        if (/^内容\s*[:：]/.test(item.text)) foundContent = true;
      }
    }
    try {
      const [entry] = parseWorldbookEntries(raw, '世界书', () => '');
      if (!entry) return null;
      entries.push({
        raw,
        value: {
          ...entry,
          triggers: entry.triggers.join(', '),
          linkedTriggers: entry.linkedTriggers.join(', '),
          retainedFields,
        },
      });
    } catch {
      return null;
    }
  }
  return { prefix, entries };
}

export function writeWorldbookEntry(entry: WorldbookDraft): string {
  const content = entry.content.trim().split('\n');
  return `## ${entry.name.trim()}\n\n- id: ${entry.id}\n- 触发词: ${entry.triggers.trim() || '无'}\n- 常驻: ${entry.permanent ? '是' : '否'}\n- 连带触发词: ${entry.linkedTriggers.trim() || '无'}\n${(entry.retainedFields ?? []).map(({ key, value }) => `- ${key}: ${value}\n`).join('')}- 内容: ${content[0]}\n${content
    .slice(1)
    .map((line) => `  ${line}\n`)
    .join('')}\n`;
}

export function readExamples(source: string): EntryFile<ExampleDraft> | null {
  if (!source.trim()) return { prefix: source, entries: [] };
  const prefix = /^[ \t\n]*/.exec(source)![0];
  let rest = source.slice(prefix.length);
  const entries: EntryPart<ExampleDraft>[] = [];
  while (rest) {
    const match = /^- \*\*([^\n*]+)\*\*\n\n((?:>[^\n]*(?:\n|$))+)(\n*)/.exec(rest);
    if (!match) return null;
    const quote = match[2]!.replace(/^> ?/gm, '').replace(/\n$/, '');
    if (!quote.trim()) return null;
    entries.push({ raw: match[0], value: { description: match[1]!, quote } });
    rest = rest.slice(match[0].length);
  }
  return { prefix, entries };
}

export function writeExample(entry: ExampleDraft): string {
  return `- **${entry.description.trim()}**\n\n${entry.quote
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')}\n\n`;
}

export function replaceEntry<T>(file: EntryFile<T>, index: number, replacement: string): string {
  const parts = file.entries.map((entry) => entry.raw);
  if (index === parts.length) parts.push(replacement);
  else parts.splice(index, 1, replacement);
  if (index === file.entries.length && replacement) {
    const original = file.prefix + file.entries.map((entry) => entry.raw).join('');
    return (
      original +
      (original && !original.endsWith('\n')
        ? '\n\n'
        : original && !original.endsWith('\n\n')
          ? '\n'
          : '') +
      replacement
    );
  }
  return file.prefix + parts.join('');
}
