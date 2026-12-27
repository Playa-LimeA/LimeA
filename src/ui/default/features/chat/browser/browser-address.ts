import {
  BROWSER_ADDRESS_LIMIT,
  BROWSER_HOME_URL,
  browserOrigin,
} from '../../../../../shared/contracts/browser.ts';

/** 仅处理用户在地址栏提交的文字。工具导航和网页链接不经过搜索。 */
export function resolveBrowserAddress(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > BROWSER_ADDRESS_LIMIT || /[\r\n\t\\]/.test(text)) return null;
  if (text === 'about:blank') return text;

  const explicit = /^https?:\/\//i.test(text);
  const authority = text.split(/[/?#]/, 1)[0]!;
  const host = authority.replace(/:\d+$/, '').toLowerCase();
  const local = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/.test(host);
  const looksLikeHost =
    local ||
    host.startsWith('[') ||
    /[.。．][\p{L}][\p{L}\d-]*\.?$/u.test(host) ||
    /^(?:\d+\.){3}\d+$/.test(host);
  const searchOperator = /^(?:site|filetype|intitle|inurl|ext|contains):/i.test(text);

  // 不把其他协议、带凭证的地址、文件路径或错误网址当成关键词发给搜索引擎。
  if (!explicit && !searchOperator) {
    if (/^(?:\/|\.\.?\/|~\/)/.test(text) || (!/\s/.test(authority) && authority.includes('@')))
      return null;
    if (/^[a-z][\w+.-]*:/i.test(text) && !(looksLikeHost && /:\d+$/.test(authority))) return null;
  }
  if (explicit || (!searchOperator && !/\s/.test(authority) && looksLikeHost)) {
    try {
      const url = new URL(explicit ? text : (local ? 'http://' : 'https://') + text);
      browserOrigin(url.href);
      return url.href.length <= BROWSER_ADDRESS_LIMIT ? url.href : null;
    } catch {
      return null;
    }
  }
  const search = new URL('search', BROWSER_HOME_URL);
  search.searchParams.set('q', text);
  return search.href.length <= BROWSER_ADDRESS_LIMIT ? search.href : null;
}
