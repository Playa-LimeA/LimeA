type Passage = { author: string; body: string; article?: string; title?: string };
export type SearchDocument = {
  title: string;
  siteName: string;
  aliases: string[];
  labels: (string | undefined)[];
  passages: [Passage, ...Passage[]];
};

export type SearchHit<T> = {
  item: T;
  score: number;
  exactTitle: boolean;
  terms: string[];
  preview: Passage;
};

// 完整站名或标题优先，再按相关性（含本局偏好）排序。
export function compareHits(a: SearchHit<unknown>, b: SearchHit<unknown>) {
  return Number(b.exactTitle) - Number(a.exactTitle) || b.score - a.score;
}

function compact(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

export function indexedText(doc: SearchDocument) {
  return [
    doc.title,
    doc.siteName,
    ...doc.aliases,
    ...doc.labels,
    ...doc.passages.flatMap((p) => [p.title, p.author, p.body]),
  ]
    .filter((s): s is string => !!s)
    .map(compact)
    .join(' ');
}

// 允许「DeepSeek曲奇」这样的中英混输，保留「B站」等单字母简称。
export function queryTerms(query: string) {
  const words = query
    .normalize('NFKC')
    .trim()
    .split(/\s+|(?<=\p{Script=Han})(?=[a-z0-9]{2})|(?<=[a-z0-9]{2})(?=\p{Script=Han})/giu);
  return [...new Set(words.map(compact).filter(Boolean))];
}

export function search<T>(
  items: readonly T[],
  query: string,
  describe: (item: T) => SearchDocument,
): SearchHit<T>[] {
  const phrase = compact(query);
  if (!phrase) return [];
  const terms = queryTerms(query);
  const hits: SearchHit<T>[] = [];
  for (const item of items) {
    const { title, siteName, aliases, labels, passages } = describe(item);
    const names = aliases.map(compact);
    // 别名只认整词，不能因为 baidu 含有 ai 就召回整个论坛。
    const weights = terms.map<number>((term) => (names.includes(term) ? 1 : 0));
    let whole = 0;
    function measure(text: string, weight: number) {
      const value = compact(text);
      const continuous = value.includes(phrase);
      if (continuous) whole = Math.max(whole, weight);
      let matches = 0;
      terms.forEach((term, i) => {
        if (!value.includes(term)) return;
        weights[i] = Math.max(weights[i]!, weight);
        matches++;
      });
      return matches + Number(continuous);
    }
    measure(siteName, 1);
    const heading = compact(title);
    const titleMatch = heading.includes(phrase);
    measure(title, 8);
    let preview = passages[0];
    let best = 0;
    // 搜索站名时展示首页介绍，匹配作品则优先展示标题并直达阅读页。
    const home = titleMatch && passages.some((p) => p.article);
    for (const part of home ? [passages[0]] : passages) {
      const relevance =
        measure(part.author, 5) +
        measure(part.body, 2) +
        (part.title ? 2 * measure(part.title, 8) : 0);
      if (relevance > best) {
        preview = part;
        best = relevance;
      }
    }
    const tags: string[] = [];
    for (const label of labels) {
      if (!label || !measure(label, 6)) continue;
      if (!compact(title).includes(compact(label))) tags.push(label);
    }
    if (weights.includes(0)) continue;
    if (tags.length && !best && !titleMatch) {
      preview = { author: preview.author, body: tags.join(' · ') + ' · ' + preview.body };
    }
    // 每个词只取最强字段，避免长文、重复标签和多条回答挤掉标题命中。
    const exactTitle = heading === phrase || (!!preview.title && compact(preview.title) === phrase);
    const score = weights.reduce((sum, value) => sum + value, 0) + whole * terms.length;
    hits.push({ item, score, terms, preview, exactTitle });
  }
  return hits.sort(compareHits);
}

const characters = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// 归一化后的下标不能直接用于原文。按字素映射回原串，避免切断表情、全角字符或组合音标。
export function highlight(text: string, terms: readonly string[], excerpt = false) {
  if (!terms.length) return [{ text, match: false }];
  const offsets: { start: number; end: number }[] = [];
  let normalized = '';
  for (const { segment, index } of characters.segment(text)) {
    const token = compact(segment);
    const span = { start: index, end: index + segment.length };
    for (let i = 0; i < token.length; i++) offsets.push(span);
    normalized += token;
  }
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    let start = normalized.indexOf(term);
    while (start >= 0) {
      const end = start + term.length;
      ranges.push([offsets[start]!.start, offsets[end - 1]!.end]);
      start = normalized.indexOf(term, end);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const parts: { text: string; match: boolean }[] = [];
  const first = ranges[0]?.[0] ?? 0;
  let cursor = excerpt && first > 42 ? characters.segment(text).containing(first - 18)!.index : 0;
  const stop =
    excerpt && text.length > cursor + 180
      ? characters.segment(text).containing(cursor + 180)!.index
      : text.length;
  if (cursor) parts.push({ text: '…', match: false });
  for (const [start, end] of ranges) {
    if (start >= stop) break;
    if (end <= cursor) continue;
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false });
    const value = text.slice(Math.max(cursor, start), end);
    const previous = parts.at(-1);
    if (previous?.match) previous.text += value;
    else parts.push({ text: value, match: true });
    cursor = end;
  }
  if (cursor < stop) parts.push({ text: text.slice(cursor, stop), match: false });
  if (Math.max(cursor, stop) < text.length) parts.push({ text: '…', match: false });
  return parts;
}
