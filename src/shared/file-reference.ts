import { normalizeRelativePath, relativePathSchema } from './contracts/files.ts';

export interface FileReference {
  relativePath: string;
  location?: { line: number; endLine?: number };
}

export interface FileNavigationRequest {
  navigationId: string;
  sessionId: string;
  workspaceId: string;
  reference: FileReference;
}

/** 只解析工作区相对引用；不查询文件，不接受 URL 或平台绝对路径。 */
export function parseFileReference(href: string): FileReference | null {
  if (!href || href.length > 100_000 || /^[\\/]|^[a-z][a-z\d+.-]*:/i.test(href)) return null;
  const hash = href.indexOf('#');
  const encodedPath = hash < 0 ? href : href.slice(0, hash);
  const fragment = hash < 0 ? '' : href.slice(hash);
  if (!encodedPath || encodedPath.includes('?') || encodedPath.includes('\\')) return null;
  let location: FileReference['location'];
  if (hash >= 0) {
    const match = /^#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(fragment);
    if (!match) return null;
    const line = Number(match[1]);
    const endLine = match[2] === undefined ? undefined : Number(match[2]);
    if (
      !Number.isSafeInteger(line) ||
      (endLine !== undefined && (!Number.isSafeInteger(endLine) || endLine < line))
    )
      return null;
    location = { line, ...(endLine === undefined ? {} : { endLine }) };
  }
  try {
    // 每个输入边界仅解码一次：%252e%252e 是字面 %2e%2e，而 %2e%2e 必须拒绝。
    const decoded = decodeURIComponent(encodedPath);
    if (
      decoded.includes('\\') ||
      [...decoded].some((character) => {
        const point = character.codePointAt(0)!;
        return point < 32 || point === 127 || (point >= 0xd800 && point <= 0xdfff);
      })
    )
      return null;
    const relativePath = normalizeRelativePath(decoded);
    if (relativePath === '.' || !relativePathSchema.safeParse(relativePath).success) return null;
    return { relativePath, ...(location ? { location } : {}) };
  } catch {
    return null;
  }
}

function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 只用于配套 Markdown 适配器内部传递，不交给浏览器进行页面导航。 */
export function formatFileReferenceHref(reference: FileReference): string {
  const path = reference.relativePath.split('/').map(encodePathSegment).join('/');
  const { location } = reference;
  return `/${path}${location ? `#L${location.line}${location.endLine === undefined ? '' : `-L${location.endLine}`}` : ''}`;
}

/** 仅接收已通过清理前适配器产生的受控地址。 */
export function parseRenderedFileReference(href: string): FileReference | null {
  return href.startsWith('/') && !href.startsWith('//') ? parseFileReference(href.slice(1)) : null;
}

export function formatFileReferencePath(reference: FileReference): string {
  const { location } = reference;
  return `${reference.relativePath}${location ? `:${location.line}${location.endLine === undefined ? '' : `–${location.endLine}`}` : ''}`;
}

export function formatFileReferenceLabel(reference: FileReference): string {
  const path = formatFileReferencePath(reference);
  return path.slice(path.lastIndexOf('/') + 1);
}
