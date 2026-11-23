import { defaultRehypePlugins, type StreamdownProps } from 'streamdown';
import { formatFileReferenceHref, parseFileReference } from '../../../../shared/file-reference.ts';
import {
  formatKnowledgeReferenceHref,
  parseKnowledgeReference,
} from '../../../../shared/knowledge-reference.ts';
import {
  isLocalImageSource,
  LOCAL_IMAGE_PREFIX,
} from '../../../../shared/local-image-reference.ts';

interface MarkdownElement {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: MarkdownElement[];
}

/** 在 harden 丢失本地路径之前转为内部引用；实际读盘仍由后端核对消息与权限。 */
function fileReferencePlugin(options?: { gallerySources: readonly string[] }) {
  const gallerySources = options && new Set(options.gallerySources);
  return (tree: MarkdownElement) => {
    const visit = (node: MarkdownElement): MarkdownElement => {
      if (node.type === 'element' && node.tagName === 'img' && node.properties) {
        const source = node.properties.src;
        if (typeof source === 'string' && gallerySources?.has(source)) {
          const alt = node.properties.alt;
          return { type: 'text', value: typeof alt === 'string' ? alt : '' };
        }
        if (typeof source === 'string' && isLocalImageSource(source))
          node.properties.src = LOCAL_IMAGE_PREFIX + encodeURIComponent(source);
      }
      if (node.type === 'element' && node.tagName === 'a' && node.properties) {
        const href = node.properties.href;
        const citationId = typeof href === 'string' ? parseKnowledgeReference(href) : null;
        if (citationId) {
          node.properties.href = formatKnowledgeReferenceHref(citationId);
          return node;
        }
        if (typeof href === 'string' && !/^https?:\/\//i.test(href) && !href.startsWith('#')) {
          const reference = parseFileReference(href);
          if (reference) node.properties.href = formatFileReferenceHref(reference);
          else delete node.properties.href;
        }
      }
      node.children?.forEach((child, index, children) => {
        children[index] = visit(child);
      });
      return node;
    };
    visit(tree);
  };
}

export function createFileReferenceMarkdownAdapter(
  defaults: typeof defaultRehypePlugins = defaultRehypePlugins,
  gallerySources?: readonly string[],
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
  const references: NonNullable<StreamdownProps['rehypePlugins']>[number] = gallerySources?.length
    ? [fileReferencePlugin, { gallerySources }]
    : fileReferencePlugin;
  return {
    available: true,
    rehypePlugins: entries.flatMap(([name, plugin]) =>
      name === 'raw' ? [plugin, references] : [plugin],
    ),
  };
}

export const fileReferenceMarkdownAdapter = createFileReferenceMarkdownAdapter();
