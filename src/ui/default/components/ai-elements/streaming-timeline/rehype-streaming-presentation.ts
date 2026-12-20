export interface PresentationHastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: PresentationHastNode[];
}

const SKIP_DESCEND_TAGS = new Set([
  'pre',
  'svg',
  'math',
  'script',
  'style',
  'textarea',
  'select',
  'option',
  'button',
  'img',
  'hr',
]);

const DECORATED_CONTAINERS = new Map<string, string>([
  ['li', 'li'],
  ['blockquote', 'blockquote'],
  ['table', 'table'],
]);

const WHITESPACE_ONLY = /^\s+$/;

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** 按用户可见字素切分文本，保留代理对、变体选择符和 ZWJ 组合表情。 */
export function segmentGraphemes(text: string): string[] {
  if (!text) return [];
  if (graphemeSegmenter) {
    const segments: string[] = [];
    for (const { segment } of graphemeSegmenter.segment(text)) {
      segments.push(segment);
    }
    return segments;
  }
  return Array.from(text);
}

function hasClass(node: PresentationHastNode, target: string): boolean {
  const className = node.properties?.['className'];
  if (Array.isArray(className)) {
    return className.some((item) => typeof item === 'string' && item === target);
  }
  if (typeof className === 'string') {
    return className.split(/\s+/).includes(target);
  }
  return false;
}

function splitTextToPresentationNodes(value: string): PresentationHastNode[] {
  if (!value || WHITESPACE_ONLY.test(value)) {
    return [{ type: 'text', value }];
  }
  const graphemes = segmentGraphemes(value);
  const result: PresentationHastNode[] = [];
  let pendingWhitespace = '';

  for (const grapheme of graphemes) {
    if (WHITESPACE_ONLY.test(grapheme)) {
      pendingWhitespace += grapheme;
      continue;
    }
    if (pendingWhitespace) {
      result.push({ type: 'text', value: pendingWhitespace });
      pendingWhitespace = '';
    }
    result.push({
      type: 'element',
      tagName: 'span',
      properties: { 'data-u': 'c' },
      children: [{ type: 'text', value: grapheme }],
    });
  }

  if (pendingWhitespace) {
    result.push({ type: 'text', value: pendingWhitespace });
  }
  return result;
}

function visitNode(node: PresentationHastNode): void {
  if (node.type === 'element') {
    const tag = node.tagName ?? '';
    if (hasClass(node, 'katex-display')) {
      node.properties = { ...node.properties, 'data-u': 'o', 'data-ok': 'math-block' };
      return;
    }
    if (hasClass(node, 'katex')) {
      node.properties = { ...node.properties, 'data-u': 'o', 'data-ok': 'math-inline' };
      return;
    }
    if (tag === 'hr') {
      node.properties = { ...node.properties, 'data-u': 'o', 'data-ok': 'hr' };
      return;
    }
    if (SKIP_DESCEND_TAGS.has(tag)) {
      return;
    }
    const deco = DECORATED_CONTAINERS.get(tag);
    if (deco) {
      node.properties = { ...node.properties, 'data-limea-deco': deco };
    }
  }

  const children = node.children;
  if (!children || children.length === 0) return;

  const nextChildren: PresentationHastNode[] = [];
  for (const child of children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      if (child.value.length === 0 || WHITESPACE_ONLY.test(child.value)) {
        nextChildren.push(child);
      } else {
        const split = splitTextToPresentationNodes(child.value);
        for (const item of split) nextChildren.push(item);
      }
      continue;
    }
    visitNode(child);
    nextChildren.push(child);
  }
  node.children = nextChildren;
}

/**
 * 纯展示 rehype 插件：仅按阅读顺序标注可见字素、独立展示对象与装饰容器。
 * 不持有会话或时钟状态，不读文件，不改写链接或清理规则，可安全被 Streamdown LRU 缓存复用。
 */
export function annotateStreamingPresentation() {
  return function transformStreamingPresentation(tree: PresentationHastNode): void {
    try {
      visitNode(tree);
    } catch {
      // 展示标注异常时静默保留原 HAST，不丢字也不中断正文渲染。
    }
  };
}
