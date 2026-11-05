import { KNOWLEDGE_SOURCE_BYTES, KnowledgeSourceError } from './source-io.ts';

export const KNOWLEDGE_TEXT_PARSER_VERSION = 'text-1';
export const KNOWLEDGE_TEXT_BLOCK_CHARS = 8 * 1024;
export interface KnowledgeParsedBlock {
  ordinal: number;
  text: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  page?: number;
}
/** Offsets use UTF-16 code units in the decoded, BOM-free text. No newline rewriting. */
export function splitKnowledgeText(text: string, page?: number): KnowledgeParsedBlock[] {
  const result: KnowledgeParsedBlock[] = [];
  let start = 0;
  let line = 1;
  while (start < text.length) {
    let end = Math.min(start + KNOWLEDGE_TEXT_BLOCK_CHARS, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    if (end < text.length && text[end - 1] === '\r' && text[end] === '\n') end--;
    const content = text.slice(start, end);
    const newlines = content.match(/\r\n|\r|\n/g)?.length ?? 0;
    result.push({
      ordinal: result.length,
      text: content,
      startOffset: start,
      endOffset: end,
      startLine: line,
      endLine: line + newlines,
      ...(page === undefined ? {} : { page }),
    });
    line += newlines;
    start = end;
  }
  return result;
}
export function parseKnowledgeText(bytes: Uint8Array) {
  if (bytes.byteLength > KNOWLEDGE_SOURCE_BYTES)
    throw new KnowledgeSourceError('source-byte-limit');
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new KnowledgeSourceError('unsupported-encoding');
  }
  // NUL in a BOM-free input usually indicates UTF-16 without its required byte-order mark.
  if (encoding === 'utf-8' && text.includes('\0'))
    throw new KnowledgeSourceError('unsupported-encoding');
  return {
    extractorVersion: KNOWLEDGE_TEXT_PARSER_VERSION,
    encoding,
    textLength: text.length,
    status: text.trim() ? ('complete' as const) : ('no-text' as const),
    blocks: splitKnowledgeText(text),
  };
}
