import { createHash } from 'node:crypto';
import { marked } from 'marked';
import type { WorldbookEntry } from '../../shared/contracts/character-library.ts';

const words = (value: string): string[] =>
  value === '无'
    ? []
    : [
        ...new Set(
          value
            .split(/[,，、]/)
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ];

/** Only top-level headings delimit entries; headings inside fences/lists remain content. */
export function parseWorldbook(source: string, path: string): WorldbookEntry[] {
  if (!source.trim()) return [];
  const entries: WorldbookEntry[] = [];
  let name: string | undefined;
  let body = '';
  const flush = () => {
    if (!name) return;
    const metadata = new Map<string, string>();
    const tokens = marked.lexer(body);
    let content = '';
    let foundContent = false;
    for (const token of tokens) {
      if (!foundContent && token.type === 'list') {
        for (const item of token.items) {
          const match =
            /^(id|触发词|常驻|内在价值|优先级|连带触发词|内容)\s*[:：]\s*([\s\S]*)$/.exec(
              item.text,
            );
          if (!match) throw new Error(`${path} / ${name}：无法识别的条目字段`);
          const key = match[1]!;
          if (metadata.has(key)) throw new Error(`${path} / ${name}：字段重复 ${key}`);
          metadata.set(key, match[2]!.trim());
          if (key === '内容') {
            content = match[2]!.trim();
            foundContent = true;
          }
        }
      } else if (token.type !== 'space') {
        // Existing Cyrene documents put prose after the metadata list.
        foundContent = true;
        content += (content ? '\n\n' : '') + token.raw.trim();
      }
    }
    if (!content.trim()) throw new Error(`${path} / ${name}：内容不能为空`);
    const permanent = metadata.get('常驻');
    if (permanent && !['是', '否'].includes(permanent))
      throw new Error(`${path} / ${name}：常驻必须为是或否`);
    if (!metadata.has('触发词') && permanent !== '是')
      throw new Error(`${path} / ${name}：缺少触发词`);
    const explicitId = metadata.get('id');
    if (explicitId && !/^[\w.-]{1,128}$/.test(explicitId))
      throw new Error(`${path} / ${name}：id 无效`);
    entries.push({
      id: explicitId ?? createHash('sha256').update(`${path}\0${name}`).digest('hex').slice(0, 32),
      name,
      triggers: words(metadata.get('触发词') ?? ''),
      permanent: permanent === '是',
      linkedTriggers: words(metadata.get('连带触发词') ?? '无'),
      content: content.trim(),
    });
  };
  for (const token of marked.lexer(source)) {
    if (token.type === 'heading' && token.depth === 2 && /^ {0,3}##[ \t]+/.test(token.raw)) {
      flush();
      name = marked
        .lexer(token.text)
        .map((t) => (t.type === 'paragraph' ? t.text : t.raw))
        .join('')
        .replace(/^\*\*(.*)\*\*$/, '$1')
        .trim();
      body = '';
    } else if (name) body += token.raw;
  }
  flush();
  if (!entries.length) throw new Error(`${path}：世界书没有条目`);
  if (new Set(entries.map((e) => e.id)).size !== entries.length)
    throw new Error(`${path}：条目 id 重复`);
  return entries;
}
