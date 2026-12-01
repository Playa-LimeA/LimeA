import { marked, type Tokens } from 'marked';
import type { StreamdownProps } from 'streamdown';

/**
 * Streamdown 的逐字淡入按“已提交字数”区分新旧字：偏移小于上次字数的字视为旧字，时长归零直接显示。
 * 以下两处让前后两次渲染的字数保持一致，避免新字被误判后抢先出现。
 */

// 行尾未写完的 Markdown 标记：remend 会先把它们当正文计数，下一段变成语法后字数缩水。
const PENDING_SYNTAX = /(?:(?:^|\n)[ \t]*(?:#{1,6}|>|[-*+]|\d{1,9}[.)]?)?[ \t]*|[`*_~[!$\\]+)$/;

/** 流式期间暂扣行尾的语法标记，等下一段到达再一起交给渲染；最多晚一段出现。 */
export function holdBackPendingSyntax(content: string): string {
  const held = content.replace(PENDING_SYNTAX, '');
  if (held === content || content.lastIndexOf('[') <= content.lastIndexOf(']')) return held;
  const tail = content.slice(held.length);
  if (!/^[`*_~]+$/.test(tail)) return held;

  // `[**标签**` 已写完加粗。保留结束标记，避免 `]` 到达时把淡入中的普通字重建成粗体字。
  const { link } = trailingPendingLink(`${content}]${INCOMPLETE_LINK_SUFFIX}`);
  const last = link?.tokens.at(-1);
  return last && /^(?:strong|em|del|codespan)$/.test(last.type) && last.raw.endsWith(tail)
    ? content
    : held;
}

export const INCOMPLETE_LINK = 'streamdown:incomplete-link';
const INCOMPLETE_LINK_SUFFIX = `(${INCOMPLETE_LINK})`;

function trailingPendingLink(candidate: string) {
  const tokens = marked.lexer(candidate);
  let link: Tokens.Link | undefined;
  void marked.walkTokens(tokens, (token) => {
    if (
      token.type === 'link' &&
      token.href === INCOMPLETE_LINK &&
      token.raw.endsWith(INCOMPLETE_LINK_SUFFIX) &&
      candidate.endsWith(token.raw) &&
      candidate[candidate.length - token.raw.length - 1] !== ']' &&
      token.text &&
      !token.raw.startsWith('[^')
    ) {
      link = token as Tokens.Link;
    }
  });
  return { link, hasDefinitions: Object.keys(tokens.links).length > 0 };
}

/** 保持 `[标签`、`[标签]` 和 `[标签](` 的链接节点一致，让地址补齐时接续已经开始的淡入。 */
function keepTrailingLinkPlaceholder(content: string): string {
  if (!content.endsWith(']')) return content;
  const candidate = content + INCOMPLETE_LINK_SUFFIX;
  const { link, hasDefinitions } = trailingPendingLink(candidate);
  if (!link) return content;
  if (!hasDefinitions) return candidate;

  // 已经匹配定义的简写引用有真实地址，可以保留现有节点。
  const label = link.raw.slice(0, -INCOMPLETE_LINK_SUFFIX.length);
  let resolved = false;
  void marked.walkTokens(marked.lexer(content), (token) => {
    if (token.type === 'link' && token.raw === label) resolved = true;
  });
  return resolved ? content : candidate;
}

export const streamingRemendOptions = {
  // 默认优先级在内置语法处理之后，未闭合的行内代码已经补齐反引号。
  handlers: [{ name: 'keepTrailingLinkPlaceholder', handle: keepTrailingLinkPlaceholder }],
} satisfies NonNullable<StreamdownProps['remend']>;

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: HastNode[];
}

const LAYOUT_CONTAINERS = new Set([
  'ul',
  'ol',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'blockquote',
]);
const BLOCK_ELEMENTS = new Set([
  'p',
  'ul',
  'ol',
  'pre',
  'blockquote',
  'table',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
]);

const isBlock = (node: HastNode | undefined) =>
  node?.type === 'element' && BLOCK_ELEMENTS.has(node.tagName ?? '');

/**
 * 删除块级容器里只含换行的排版空白。浏览器本就不显示它们，但动画插件会把它们计入字数：
 * 列表末项和表格末行后的换行让每段新内容的首字被当成旧字。须排在动画插件之前（Streamdown 总把它追加在最后）。
 */
export function stripLayoutWhitespace() {
  return (tree: HastNode) => {
    const visit = (node: HastNode) => {
      if (!node.children) return;
      const container = node.type === 'element' && LAYOUT_CONTAINERS.has(node.tagName ?? '');
      const listItem = node.type === 'element' && node.tagName === 'li';
      node.children = node.children.filter((child, index, siblings) => {
        const value = child.value ?? '';
        if (child.type !== 'text' || value.trim() || !value.includes('\n')) return true;
        if (container) return false;
        if (!listItem) return true;
        // 宽松列表的 li 里，段落之间的换行同样只是排版空白；行内元素之间的空白保留。
        const beforeIsEdge = index === 0 || isBlock(siblings[index - 1]);
        const afterIsEdge = index === siblings.length - 1 || isBlock(siblings[index + 1]);
        return !(beforeIsEdge && afterIsEdge);
      });
      node.children.forEach(visit);
    };
    visit(tree);
  };
}
