import { createHash } from 'node:crypto';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import type { KnowledgeCitation, KnowledgeRange } from '../../shared/contracts/knowledge.ts';
import { KnowledgeError } from '../../shared/contracts/tools/knowledge.ts';

export function knowledgeId(kind: string, ...parts: string[]): string {
  return `${kind}_${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)}`;
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function requireKnowledge<T>(value: T | null | undefined, message = '知识记录不存在'): T {
  if (value === null || value === undefined)
    throw new KnowledgeError('knowledge-not-found', message);
  return value;
}
export function boundedText(
  text: string,
  start = 0,
  maxBytes = 8192,
): { text: string; end: number; next: number | null } {
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    start > text.length ||
    (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start] ?? ''))
  )
    throw new KnowledgeError('knowledge-range-invalid', '读取位置无效');
  let size = 0;
  let end = start;
  for (const character of text.slice(start)) {
    const bytes = Buffer.byteLength(character);
    if (size + bytes > maxBytes) break;
    size += bytes;
    end += character.length;
  }
  return { text: text.slice(start, end), end, next: end < text.length ? end : null };
}
export async function citationFor(
  store: KnowledgeStore,
  baseId: string,
  range: KnowledgeRange,
): Promise<KnowledgeCitation> {
  const block = requireKnowledge(await store.getKnowledgeTextBlock(range.blockId));
  const version = requireKnowledge(await store.getKnowledgeSourceVersion(range.versionId));
  if (
    block.baseId !== baseId ||
    version.baseId !== baseId ||
    block.versionId !== range.versionId ||
    block.extractionId !== range.extractionId ||
    range.start < 0 ||
    range.end > block.text.length ||
    range.end <= range.start
  )
    throw new KnowledgeError('knowledge-citation-invalid', '引用范围或来源版本不匹配');
  boundedText(block.text, range.start);
  boundedText(block.text, range.end);
  const quote = block.text.slice(range.start, range.end);
  const quoteHash = createHash('sha256').update(quote).digest('hex');
  return {
    ...range,
    citationId: knowledgeId(
      'cite',
      baseId,
      range.blockId,
      String(range.start),
      String(range.end),
      quoteHash,
    ),
    baseId,
    sourceId: version.sourceId,
    quoteHash,
    quote,
  };
}
export function jsonData(
  value: unknown,
): import('../../shared/contracts/tools/knowledge.ts').KnowledgeToolResult['data'] {
  return JSON.parse(
    JSON.stringify(value),
  ) as import('../../shared/contracts/tools/knowledge.ts').KnowledgeToolResult['data'];
}
