const encoder = new TextEncoder();

/** UTF-16 offsets with a UTF-8 byte budget; never splits a surrogate pair. */
export function sliceBoundedText(
  text: string,
  start = 0,
  maxBytes = 8192,
): { text: string; end: number; next: number | null } {
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    start > text.length ||
    (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start] ?? '')) ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 0
  )
    throw new RangeError('Invalid bounded text range');
  let size = 0;
  let end = start;
  for (const character of text.slice(start)) {
    const bytes = encoder.encode(character).byteLength;
    if (size + bytes > maxBytes) break;
    size += bytes;
    end += character.length;
  }
  return { text: text.slice(start, end), end, next: end < text.length ? end : null };
}
