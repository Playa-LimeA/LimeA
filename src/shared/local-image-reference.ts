import { marked } from 'marked';
import { isLocalImageSource, MESSAGE_IMAGE_SOURCE_LIMIT } from './contracts/local-images.ts';
import { parseOutputView } from './contracts/output-view.ts';
import { imageReferenceIdSchema } from './contracts/tools/image-read.ts';
import { outputViewCode } from './output-view-markdown.ts';

export { isLocalImageSource };

export const LOCAL_IMAGE_PREFIX = '/__limea_local_image__/';
const GENERATED_IMAGE_SOURCE_PREFIX = 'generated:';

export function generatedImageExecutionId(source: string): string | undefined {
  if (!source.startsWith(GENERATED_IMAGE_SOURCE_PREFIX)) return undefined;
  const executionId = imageReferenceIdSchema.safeParse(
    source.slice(GENERATED_IMAGE_SOURCE_PREFIX.length),
  );
  return executionId.success ? executionId.data : undefined;
}

function explicitImageSources(
  text: string,
  accepts: (source: string) => boolean,
  includeOutputViews = false,
): string[] {
  const hasMarkdownImages = text.includes('![');
  const hasOutputViews = includeOutputViews && text.includes('limea-view');
  if (!hasMarkdownImages && !hasOutputViews) return [];
  const sources = new Set<string>();
  const addSource = (source: string) => {
    if (sources.size < MESSAGE_IMAGE_SOURCE_LIMIT) sources.add(source);
  };
  for (const token of marked.lexer(text)) {
    if (sources.size >= MESSAGE_IMAGE_SOURCE_LIMIT) break;
    if (hasMarkdownImages)
      void marked.walkTokens([token], (nested) => {
        if (nested.type === 'image' && /\)\s*$/.test(nested.raw) && accepts(nested.href))
          addSource(nested.href);
      });
    if (!hasOutputViews) continue;
    // 与正文渲染共享围栏判断和类型校验。只识别顶层块，遇到代码示例和引用不深入。
    const block = outputViewCode(token);
    const view = block?.closed ? parseOutputView(block.code) : null;
    if (view?.type !== 'image-list') continue;
    for (const { image } of view.items) if (image && 'path' in image) addSource(image.path);
  }
  return [...sources];
}

export function localImageSources(text: string, includeOutputViews = true): string[] {
  return explicitImageSources(text, isLocalImageSource, includeOutputViews);
}

export function generatedImageSources(text: string): string[] {
  if (!text.includes(GENERATED_IMAGE_SOURCE_PREFIX)) return [];
  return explicitImageSources(text, (source) => Boolean(generatedImageExecutionId(source)));
}
