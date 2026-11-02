import { marked } from 'marked';
export const LOCAL_IMAGE_PREFIX = '/__limea_local_image__/';

/** Only explicit Markdown images, never prose, code, HTML or remote resources. */
export function isLocalImageSource(source: string): boolean {
  if (!source || source.length > 4096 || [...source].some((char) => char.charCodeAt(0) < 32))
    return false;
  if (/^file:\/\//i.test(source)) return true;
  if (/^[a-z]:[\\/]/i.test(source) || (source.startsWith('/') && !source.startsWith('//')))
    return true;
  return !/^[a-z][a-z\d+.-]*:|^[\\/]|^#/i.test(source);
}

export function localImageSources(text: string): string[] {
  if (!text.includes('![')) return [];
  const sources = new Set<string>();
  void marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === 'image' && isLocalImageSource(token.href) && /\)\s*$/.test(token.raw))
      sources.add(token.href);
  });
  return [...sources].slice(0, 24);
}
