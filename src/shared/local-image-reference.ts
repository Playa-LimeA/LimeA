import { marked } from 'marked';
import { imageReferenceIdSchema } from './contracts/tools/image-read.ts';

export const LOCAL_IMAGE_PREFIX = '/__limea_local_image__/';
const GENERATED_IMAGE_SOURCE_PREFIX = 'generated:';

export function generatedImageExecutionId(source: string): string | undefined {
  if (!source.startsWith(GENERATED_IMAGE_SOURCE_PREFIX)) return undefined;
  const executionId = imageReferenceIdSchema.safeParse(
    source.slice(GENERATED_IMAGE_SOURCE_PREFIX.length),
  );
  return executionId.success ? executionId.data : undefined;
}

/** Only explicit Markdown images, never prose, code, HTML or remote resources. */
export function isLocalImageSource(source: string): boolean {
  if (!source || source.length > 4096 || [...source].some((char) => char.charCodeAt(0) < 32))
    return false;
  if (/^file:\/\//i.test(source)) return true;
  if (/^[a-z]:[\\/]/i.test(source) || (source.startsWith('/') && !source.startsWith('//')))
    return true;
  return !/^[a-z][a-z\d+.-]*:|^[\\/]|^#/i.test(source);
}

function explicitImageSources(text: string, accepts: (source: string) => boolean): string[] {
  if (!text.includes('![')) return [];
  const sources = new Set<string>();
  void marked.walkTokens(marked.lexer(text), (token) => {
    if (
      sources.size < 24 &&
      token.type === 'image' &&
      /\)\s*$/.test(token.raw) &&
      accepts(token.href)
    )
      sources.add(token.href);
  });
  return [...sources];
}

export function localImageSources(text: string): string[] {
  return explicitImageSources(text, isLocalImageSource);
}

export function generatedImageSources(text: string): string[] {
  if (!text.includes(GENERATED_IMAGE_SOURCE_PREFIX)) return [];
  return explicitImageSources(text, (source) => Boolean(generatedImageExecutionId(source)));
}
