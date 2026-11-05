/** 只承载不透明引用身份；引用是否存在及可访问由后台核验。 */
const citationIdPattern = /^[A-Za-z0-9_-]{1,160}$/;
const renderedPrefix = '#limea-knowledge-';

export function parseKnowledgeReference(href: string): string | null {
  if (!href.startsWith('knowledge:')) return null;
  const id = href.slice('knowledge:'.length);
  return citationIdPattern.test(id) ? id : null;
}

export function formatKnowledgeReferenceHref(id: string): string {
  if (!citationIdPattern.test(id)) throw new Error('invalid-citation');
  return renderedPrefix + id;
}

export function parseRenderedKnowledgeReference(href: string): string | null {
  if (!href.startsWith(renderedPrefix)) return null;
  const id = href.slice(renderedPrefix.length);
  return citationIdPattern.test(id) ? id : null;
}
