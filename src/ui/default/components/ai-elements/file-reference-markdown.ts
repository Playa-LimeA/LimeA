import { defaultRehypePlugins, type StreamdownProps } from 'streamdown';
import { formatFileReferenceHref, parseFileReference } from '../../../../shared/file-reference.ts';
import {
  formatKnowledgeReferenceHref,
  parseKnowledgeReference,
} from '../../../../shared/knowledge-reference.ts';
import {
  generatedImageExecutionId,
  isLocalImageSource,
  LOCAL_IMAGE_PREFIX,
} from '../../../../shared/local-image-reference.ts';
import { stripLayoutWhitespace } from './streaming-markdown.ts';

const INCOMPLETE_LINK = 'streamdown:incomplete-link';
export const GENERATED_IMAGE_PREVIEW_PREFIX = '/__limea_generated_image_preview__/';
export const GENERATED_IMAGE_GALLERY_PREFIX = '/__limea_generated_image_gallery__/';

interface MarkdownElement {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: MarkdownElement[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

function isExplicitImageNode(node: MarkdownElement, markdown: string): boolean {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return (
    start !== undefined &&
    end !== undefined &&
    end > start &&
    markdown.startsWith('![', start) &&
    markdown.charAt(end - 1) === ')'
  );
}

function containsGeneratedImage(node: MarkdownElement): boolean {
  const source = node.properties?.src;
  if (
    node.tagName === 'img' &&
    typeof source === 'string' &&
    (source.startsWith(GENERATED_IMAGE_GALLERY_PREFIX) ||
      source.startsWith(GENERATED_IMAGE_PREVIEW_PREFIX))
  )
    return true;
  return node.children?.some(containsGeneratedImage) ?? false;
}

/** 在 harden 丢失本地路径之前转为内部引用；实际读盘仍由后端核对消息与权限。 */
function fileReferencePlugin(options?: {
  gallerySources?: readonly string[];
  generatedSources?: readonly string[];
}) {
  const gallerySources = options?.gallerySources && new Set(options.gallerySources);
  const generatedSources = options?.generatedSources && new Set(options.generatedSources);
  return (tree: MarkdownElement, file: { value: string | Uint8Array }) => {
    const markdown = typeof file.value === 'string' ? file.value : '';
    const visit = (node: MarkdownElement): MarkdownElement => {
      if (node.type === 'element' && node.tagName === 'img' && node.properties) {
        const source = node.properties.src;
        if (typeof source === 'string') {
          const inGallery = gallerySources?.has(source);
          // rehype-raw 也会生成 img，引用式图片也已展开。以本节点原文区分三者。
          const executionId =
            generatedSources?.has(source) &&
            isExplicitImageNode(node, markdown) &&
            generatedImageExecutionId(source);
          if (executionId)
            node.properties.src =
              (inGallery ? GENERATED_IMAGE_GALLERY_PREFIX : GENERATED_IMAGE_PREVIEW_PREFIX) +
              executionId;
          else if (!generatedSources && inGallery) {
            const alt = node.properties.alt;
            return { type: 'text', value: typeof alt === 'string' ? alt : '' };
          } else if (isLocalImageSource(source))
            node.properties.src = LOCAL_IMAGE_PREFIX + encodeURIComponent(source);
        }
      }
      if (node.type === 'element' && node.tagName === 'a' && node.properties) {
        const href = node.properties.href;
        const citationId = typeof href === 'string' ? parseKnowledgeReference(href) : null;
        if (citationId) node.properties.href = formatKnowledgeReferenceHref(citationId);
        // remend 给未写完的链接的占位地址交给 Streamdown 自己渲染；删掉它会被 harden 追加“[blocked]”，
        // 链接写完后字数缩水，紧随其后的新字被流式动画当成旧字直接显示。
        else if (
          typeof href === 'string' &&
          !/^https?:\/\//i.test(href) &&
          !href.startsWith('#') &&
          !href.startsWith(INCOMPLETE_LINK)
        ) {
          const reference = parseFileReference(href);
          if (reference) node.properties.href = formatFileReferenceHref(reference);
          else delete node.properties.href;
        }
      }
      node.children?.forEach((child, index, children) => {
        children[index] = visit(child);
      });
      // 生图本身是可交互按钮。外层 Markdown 链接会产生嵌套控件并同时触发两个动作。
      if (generatedSources && node.tagName === 'a' && node.children?.some(containsGeneratedImage)) {
        node.tagName = 'span';
        if (node.properties) delete node.properties.href;
      }
      return node;
    };
    visit(tree);
  };
}

export function createFileReferenceMarkdownAdapter(
  defaults: typeof defaultRehypePlugins = defaultRehypePlugins,
  gallerySources?: readonly string[],
  generatedSources?: readonly string[],
): {
  available: boolean;
  rehypePlugins: NonNullable<StreamdownProps['rehypePlugins']>;
} {
  const entries = Object.entries(defaults);
  const raw = entries.findIndex(([name]) => name === 'raw');
  const sanitize = entries.findIndex(([name]) => name === 'sanitize');
  const harden = entries.findIndex(([name]) => name === 'harden');
  if (raw < 0 || sanitize <= raw || harden <= sanitize)
    return { available: false, rehypePlugins: Object.values(defaults) };
  // Streamdown 按插件名与可序列化的选项缓存处理器，图片引用必须随配置一起参与缓存键。
  const references: NonNullable<StreamdownProps['rehypePlugins']>[number] =
    gallerySources?.length || generatedSources
      ? [fileReferencePlugin, { gallerySources, generatedSources }]
      : fileReferencePlugin;
  return {
    available: true,
    rehypePlugins: [
      ...entries.flatMap(([name, plugin]) => (name === 'raw' ? [plugin, references] : [plugin])),
      stripLayoutWhitespace,
    ],
  };
}

export const fileReferenceMarkdownAdapter = createFileReferenceMarkdownAdapter();
