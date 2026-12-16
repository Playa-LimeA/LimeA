import { marked, type Token, type Tokens } from 'marked';

/**
 * 角色本分页：把 Markdown 拆成块，在隐藏的量尺容器里按真实排版高度装页。
 * 只认识常用的块和行内样式，其余一律当纯文本，所以剧本包里的 HTML 不会进页面。
 * 量尺用的 DOM 和页面上 React 渲染的结构一致（同样的标签和类名），量出来的高度才准。
 */

export interface Segment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export type BookBlock =
  | { kind: 'title'; text: string; fresh: boolean }
  | { kind: 'heading'; level: number; segments: Segment[] }
  | { kind: 'paragraph'; segments: Segment[]; continued?: boolean }
  | { kind: 'item'; marker: string; depth: number; segments: Segment[]; continued?: boolean }
  | { kind: 'quote'; segments: Segment[]; continued?: boolean }
  | { kind: 'rule' }
  | { kind: 'callout'; variant: 'advice' | 'hold'; title: string; items: string[] };

export interface BookPage {
  /** 这一页属于第几个片段。 */
  section: number;
  blocks: BookBlock[];
}

export interface BookSection {
  title: string;
  text: string;
  fresh: boolean;
  advice: string | null;
  holds: string[];
}

function inline(
  tokens: readonly Token[] | undefined,
  style: Omit<Segment, 'text'> = {},
): Segment[] {
  const out: Segment[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'strong':
        out.push(...inline((token as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case 'em':
        out.push(...inline((token as Tokens.Em).tokens, { ...style, italic: true }));
        break;
      case 'del':
        out.push(...inline((token as Tokens.Del).tokens, style));
        break;
      case 'codespan':
        out.push({ ...style, code: true, text: (token as Tokens.Codespan).text });
        break;
      case 'br':
        out.push({ ...style, text: '\n' });
        break;
      case 'link':
        out.push(...inline((token as Tokens.Link).tokens, style));
        break;
      case 'text': {
        const text = token as Tokens.Text;
        if (text.tokens?.length) out.push(...inline(text.tokens, style));
        else out.push({ ...style, text: decode(text.text) });
        break;
      }
      case 'escape':
        out.push({ ...style, text: (token as Tokens.Escape).text });
        break;
      default:
        out.push({ ...style, text: decode('text' in token ? String(token.text) : token.raw) });
    }
  }
  return out;
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|#39);/g, (hit) => ENTITIES[hit]!);

function blocksOf(tokens: readonly Token[], out: BookBlock[], depth = 0): void {
  for (const token of tokens) {
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading;
        out.push({ kind: 'heading', level: heading.depth, segments: inline(heading.tokens) });
        break;
      }
      case 'paragraph':
        out.push({ kind: 'paragraph', segments: inline((token as Tokens.Paragraph).tokens) });
        break;
      case 'list': {
        const list = token as Tokens.List;
        list.items.forEach((item, index) => {
          const marker = list.ordered ? `${Number(list.start || 1) + index}.` : '•';
          const [first, ...rest] = item.tokens;
          const segments =
            first && (first.type === 'text' || first.type === 'paragraph')
              ? inline((first as Tokens.Text).tokens ?? [first])
              : [];
          out.push({ kind: 'item', marker, depth, segments });
          blocksOf(first && segments.length ? rest : item.tokens, out, depth + 1);
        });
        break;
      }
      case 'blockquote':
        for (const inner of (token as Tokens.Blockquote).tokens)
          if (inner.type === 'paragraph')
            out.push({ kind: 'quote', segments: inline((inner as Tokens.Paragraph).tokens) });
          else blocksOf([inner], out, depth);
        break;
      case 'hr':
        out.push({ kind: 'rule' });
        break;
      case 'space':
        break;
      case 'code':
        out.push({ kind: 'paragraph', segments: [{ text: (token as Tokens.Code).text }] });
        break;
      default:
        if (token.raw.trim())
          out.push({ kind: 'paragraph', segments: [{ text: token.raw.trim() }] });
    }
  }
}

/** 一个片段 → 块：标题、正文，最后是本幕建议和暂时不要说的事。 */
export function sectionBlocks(
  section: BookSection,
  labels: { advice: string; holds: string },
): BookBlock[] {
  const out: BookBlock[] = [{ kind: 'title', text: section.title, fresh: section.fresh }];
  blocksOf(marked.lexer(section.text, { gfm: true }), out);
  if (section.advice)
    out.push({ kind: 'callout', variant: 'advice', title: labels.advice, items: [section.advice] });
  if (section.holds.length)
    out.push({ kind: 'callout', variant: 'hold', title: labels.holds, items: section.holds });
  return out;
}

// ---------- 量尺：和 book.tsx 的渲染保持同样的结构 ----------

export function blockClass(block: BookBlock): string {
  switch (block.kind) {
    case 'title':
      return 'msb-title';
    case 'heading':
      return `msb-h msb-h${Math.min(block.level, 4)}`;
    case 'paragraph':
      return block.continued ? 'msb-p msb-cont' : 'msb-p';
    case 'item':
      return block.continued ? 'msb-li msb-cont' : 'msb-li';
    case 'quote':
      return block.continued ? 'msb-quote msb-cont' : 'msb-quote';
    case 'rule':
      return 'msb-rule';
    case 'callout':
      return `msb-callout msb-callout-${block.variant}`;
  }
}

function appendSegments(parent: HTMLElement, segments: readonly Segment[]): void {
  for (const segment of segments) {
    let node: HTMLElement | Text = document.createTextNode(segment.text);
    if (segment.code) node = wrap('code', node);
    if (segment.italic) node = wrap('em', node);
    if (segment.bold) node = wrap('strong', node);
    parent.append(node);
  }
}

function wrap(tag: string, child: Node): HTMLElement {
  const element = document.createElement(tag);
  element.append(child);
  return element;
}

function element(block: BookBlock): HTMLElement {
  const tag =
    block.kind === 'heading' || block.kind === 'title'
      ? 'h3'
      : block.kind === 'rule'
        ? 'hr'
        : 'div';
  const node = document.createElement(tag);
  node.className = blockClass(block);
  switch (block.kind) {
    case 'title':
      node.textContent = block.text;
      break;
    case 'heading':
    case 'paragraph':
    case 'quote':
      appendSegments(node, block.segments);
      break;
    case 'item': {
      node.style.setProperty('--depth', String(block.depth));
      const marker = document.createElement('span');
      marker.className = 'msb-marker';
      marker.textContent = block.continued ? '' : block.marker;
      const body = document.createElement('span');
      appendSegments(body, block.segments);
      node.append(marker, body);
      break;
    }
    case 'callout': {
      const title = document.createElement('strong');
      title.textContent = block.title;
      node.append(title);
      for (const item of block.items) {
        const row = document.createElement('p');
        row.textContent = item;
        node.append(row);
      }
      break;
    }
    case 'rule':
      break;
  }
  return node;
}

const length = (segments: readonly Segment[]) =>
  segments.reduce((sum, segment) => sum + segment.text.length, 0);

function sliceSegments(segments: readonly Segment[], from: number, to: number): Segment[] {
  const out: Segment[] = [];
  let offset = 0;
  for (const segment of segments) {
    const start = Math.max(from - offset, 0);
    const end = Math.min(to - offset, segment.text.length);
    if (end > start) out.push({ ...segment, text: segment.text.slice(start, end) });
    offset += segment.text.length;
  }
  return out;
}

const BREAK = /[。！？；…）」』”\s，、]/;

/** 在 n 个字附近找一个更自然的断点（往前最多退 40 个字）。 */
function softBreak(segments: readonly Segment[], n: number): number {
  const text = segments.map((segment) => segment.text).join('');
  for (let index = n; index > Math.max(0, n - 40); index -= 1)
    if (BREAK.test(text[index - 1] ?? '')) return index;
  return n;
}

function split(block: BookBlock, at: number): [BookBlock, BookBlock] | null {
  if (block.kind !== 'paragraph' && block.kind !== 'item' && block.kind !== 'quote') return null;
  const total = length(block.segments);
  return [
    { ...block, segments: sliceSegments(block.segments, 0, at) },
    { ...block, segments: sliceSegments(block.segments, at, total), continued: true },
  ];
}

/**
 * 装页。measure 是一个和页面正文同宽、高度不限的容器（类名和页面一致）；height 是正文可用高度。
 * 每个片段从新的一页开始；放不下的段落按字数二分切开，续段接到下一页。
 */
export function paginate(
  sections: readonly BookBlock[][],
  measure: HTMLElement,
  height: number,
): BookPage[] {
  const pages: BookPage[] = [];
  const fits = () => measure.scrollHeight <= height + 1;
  sections.forEach((blocks, section) => {
    let current: BookBlock[] = [];
    measure.replaceChildren();
    const flush = () => {
      pages.push({ section, blocks: current });
      current = [];
      measure.replaceChildren();
    };
    const queue = [...blocks];
    while (queue.length) {
      const block = queue.shift()!;
      const node = element(block);
      measure.append(node);
      if (fits()) {
        current.push(block);
        continue;
      }
      node.remove();
      const total = 'segments' in block ? length(block.segments) : 0;
      if (total > 1 && split(block, 1)) {
        // 二分找出这一页还能放下多少字。
        let low = 0;
        let high = total;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          const probe = element(split(block, mid)![0]);
          measure.append(probe);
          const ok = fits();
          probe.remove();
          if (ok) low = mid;
          else high = mid - 1;
        }
        if (low >= 12 || (low > 0 && current.length === 0)) {
          const [head, tail] = split(
            block,
            ('segments' in block ? softBreak(block.segments, low) : low) || low,
          )!;
          current.push(head);
          flush();
          queue.unshift(tail);
          continue;
        }
      }
      if (current.length === 0) {
        // 单独一块就比一页高（比如很长的提示框）：照样放进去，页面里可以滚动。
        current.push(block);
        flush();
        continue;
      }
      flush();
      queue.unshift(block);
    }
    if (current.length) flush();
  });
  measure.replaceChildren();
  return pages;
}
