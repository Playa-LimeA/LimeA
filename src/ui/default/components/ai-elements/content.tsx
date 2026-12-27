import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from 'cn';
import { ScrapbookIcon } from '../scrapbook-icon';
import { useScrapbookTheme } from '../../theme/appearance-settings-context';
import { Check, Copy, FileText, WrapText } from 'lucide-react';
import { cjk } from '@streamdown/cjk';
import { marked } from 'marked';
import 'katex/dist/katex.min.css';
import {
  CodeBlock as StreamdownCodeBlock,
  Block as StreamdownBlock,
  type BlockProps,
  CodeBlockCopyButton,
  Streamdown,
  defaultComponents,
  defaultRehypePlugins,
  parseMarkdownIntoBlocks,
  useIsCodeFenceIncomplete,
  type AnimateOptions,
  type CodeHighlighterPlugin,
  type Components,
  type ControlsConfig,
} from 'streamdown';
import { FileIcon } from '../file-icon';
import { ExternalFileIcon } from '../external-file-icon';
import {
  holdBackPendingSyntax,
  streamingRemendOptions,
  stripLayoutWhitespace,
} from './streaming-markdown';
import { SiteIcon } from '../site-icon';
import { siteOrigin } from '../site-icon-cache';
import {
  formatFileReferenceLabel,
  formatFileReferencePath,
  parseRenderedFileReference,
} from '../../../../shared/file-reference';
import { FileReferenceContext, type FileReferenceActions } from './file-reference-context';
import { KnowledgeReferenceContext } from './knowledge-reference-context';
import { parseRenderedKnowledgeReference } from '../../../../shared/knowledge-reference';
import {
  createFileReferenceMarkdownAdapter,
  fileReferenceMarkdownAdapter,
  GENERATED_IMAGE_GALLERY_PREFIX,
  GENERATED_IMAGE_PREVIEW_PREFIX,
} from './file-reference-markdown';
import { LocalImage, LocalImageHostContext, LocalImageMessageContext } from './local-image';
import { GeneratedImageReference } from './generated-image-reference';
import {
  generatedImageSources,
  LOCAL_IMAGE_PREFIX,
} from '../../../../shared/local-image-reference';
import { math } from './markdown-math';
import { readOutputViewBlock } from '../../../../shared/output-view-markdown';
import { parseOutputView } from '../../../../shared/contracts/output-view';
import { OutputViewContent } from '../output-views/output-view';
import './output-view-status.css';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../ui/context-menu';
import { isStreamingTimelineEnabled } from './streaming-timeline/flags';
import { annotateStreamingPresentation } from './streaming-timeline/rehype-streaming-presentation';
import { StreamingMarkdownTimeline } from './streaming-timeline/streaming-markdown-timeline';
import type {
  StreamingBoundaryStore,
  StreamingTimelineIdentity,
} from './streaming-timeline/boundary-store';

// 正文和工具代码共享一个延迟入口，复用 Streamdown，避免分包把共同依赖拉进主入口。
export { CodeBlock } from 'streamdown';
const ExternalMediaContext = createContext(true);
const OutputStreamingContext = createContext(false);
const CustomTimelineContext = createContext(false);
const OutputViewFallbackContext = createContext(false);

type BlockRehypePlugins = NonNullable<BlockProps['rehypePlugins']>;
const EMPTY_REHYPE_PLUGINS: BlockRehypePlugins = [];
const presentationRehypeCache = new WeakMap<BlockRehypePlugins, BlockRehypePlugins>();

function withStreamingPresentationPlugin(plugins: BlockProps['rehypePlugins']): BlockRehypePlugins {
  const base = plugins ?? EMPTY_REHYPE_PLUGINS;
  const cached = presentationRehypeCache.get(base);
  if (cached) return cached;
  const next: BlockRehypePlugins = [...base, annotateStreamingPresentation];
  presentationRehypeCache.set(base, next);
  return next;
}

const codeIconExtensions: Record<string, string> = {
  bash: 'sh',
  javascript: 'js',
  jsonc: 'json',
  markdown: 'md',
  plaintext: 'txt',
  python: 'py',
  rust: 'rs',
  shell: 'sh',
  text: 'txt',
  typescript: 'ts',
  yaml: 'yml',
};

function extractCodeText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(extractCodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(children))
    return extractCodeText(children.props.children);
  return '';
}

function resolveCodeLanguage(className?: string) {
  const languageClass = className?.split(/\s+/).find((name) => name.startsWith('language-'));
  return languageClass?.slice('language-'.length).toLowerCase() || 'text';
}

const ANIMATION_VARIABLES = ['--sd-duration', '--sd-easing', '--sd-delay'] as const;
type TextAnimationStyle = CSSProperties &
  Partial<Record<(typeof ANIMATION_VARIABLES)[number], string>>;

function animationVariables(style: unknown): TextAnimationStyle | undefined {
  const entries =
    typeof style === 'string'
      ? style.split(';').map((rule) => rule.split(':').map((part) => part.trim()))
      : style && typeof style === 'object'
        ? Object.entries(style)
        : [];
  const picked = entries.filter(
    (entry): entry is [string, string] =>
      ANIMATION_VARIABLES.includes(entry[0] as (typeof ANIMATION_VARIABLES)[number]) &&
      typeof entry[1] === 'string',
  );
  return picked.length ? (Object.fromEntries(picked) as TextAnimationStyle) : undefined;
}

/** 用库安排的文字时序淡入额外内容。新识别出的链接可跟随首个还在排队的字。 */
function firstWordAnimation(
  children: ReactNode,
  pendingOnly = false,
): TextAnimationStyle | undefined {
  for (const child of Children.toArray(children)) {
    if (
      !isValidElement<{ 'data-sd-animate'?: unknown; style?: unknown; children?: ReactNode }>(child)
    )
      continue;
    if (child.props['data-sd-animate']) {
      const animation = animationVariables(child.props.style);
      if (!pendingOnly || (animation?.['--sd-duration'] && animation['--sd-duration'] !== '0ms'))
        return animation;
    }
    const nested = firstWordAnimation(child.props.children, pendingOnly);
    if (nested) return nested;
  }
  return undefined;
}

function MarkdownInlineCode({
  children,
  className,
  node: _node,
  style,
  ...rest
}: ComponentProps<'code'> & { node?: unknown }) {
  const useCustomTimeline = useContext(CustomTimelineContext);
  const animation = useCustomTimeline ? undefined : firstWordAnimation(children);
  const props = useCustomTimeline
    ? { ...rest, style, 'data-limea-deco': 'inline-code' }
    : animation
      ? { ...rest, style: { ...style, ...animation }, 'data-sd-animate-box': true }
      : { ...rest, style };
  const path = extractCodeText(children).trim();
  const looksLikeFile =
    path.length > 0 &&
    path.length < 180 &&
    !/[\s`]/.test(path) &&
    (path.includes('/') || path.includes('\\') || /\.[a-z0-9]{1,12}$/i.test(path));

  // 两种形态保持同一结构：流式输出到“content.t”时才认出是文件，换结构会让 React 重建文字节点，
  // 重建的字被淡入动画当成旧字直接显示，抢在前面仍在淡入的字之前。
  return (
    <code
      {...props}
      className={`${className ?? ''} chat-inline-code${looksLikeFile ? ' chat-file-token' : ''}`}
    >
      {looksLikeFile ? <FileIcon path={path} size="var(--ui-icon-sm)" /> : null}
      <span>{children}</span>
    </code>
  );
}

function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const { t } = useTranslation('shell');
  const isIncomplete = useIsCodeFenceIncomplete();
  const useCustomTimeline = useContext(CustomTimelineContext);
  const inOutputViewFallback = useContext(OutputViewFallbackContext);
  const atomicCodeBlock = useCustomTimeline && !inOutputViewFallback;
  const [wrapLongLines, setWrapLongLines] = useState(false);
  const iconExtension = codeIconExtensions[language] ?? language;

  return (
    <div
      className="chat-code-block"
      data-wrapped={wrapLongLines}
      data-not-typeset
      data-u={atomicCodeBlock ? 'o' : undefined}
      data-ok={atomicCodeBlock ? 'code-block' : undefined}
    >
      <div className="chat-code-block-header">
        <div className="chat-code-block-language">
          <FileIcon path={`code.${iconExtension}`} size="var(--ui-icon-sm)" />
          <span>{language}</span>
        </div>
        <div className="chat-code-block-actions">
          <button
            aria-label={t('chat.wrapCode')}
            aria-pressed={wrapLongLines}
            className="chat-code-block-button"
            onClick={() => setWrapLongLines((current) => !current)}
            title={t('chat.wrapCode')}
            type="button"
          >
            <ScrapbookIcon name="wrap-code" fallback={WrapText} size={16} strokeWidth={1.7} />
          </button>
          <CodeBlockCopyButton
            aria-label={t('chat.copyCode')}
            className="chat-code-block-button"
            code={code}
            title={t('chat.copyCode')}
          />
        </div>
      </div>
      <StreamdownCodeBlock
        code={code}
        isIncomplete={isIncomplete}
        language={language}
        lineNumbers={false}
      />
    </div>
  );
}

function MarkdownLink({
  children,
  className,
  href,
  node: _node,
  ...props
}: ComponentProps<'a'> & { node?: unknown }) {
  const { t } = useTranslation('shell');
  const [copied, setCopied] = useState(false);
  const CopyIcon = copied ? Check : Copy;
  const streaming = useContext(OutputStreamingContext);
  const useCustomTimeline = useContext(CustomTimelineContext);
  const [decorationAnimation, setDecorationAnimation] = useState<TextAnimationStyle>();
  const fileReferences = useContext(FileReferenceContext);
  const knowledgeReferences = useContext(KnowledgeReferenceContext);
  const externalMedia = useContext(ExternalMediaContext);
  const url = typeof href === 'string' ? href : '';
  const citationId = parseRenderedKnowledgeReference(url);
  const isExternal = siteOrigin(url) !== null;
  const reference = fileReferences ? parseRenderedFileReference(url) : null;
  const referencePath = reference ? formatFileReferencePath(reference) : '';
  const label = reference ? formatFileReferenceLabel(reference) : '';
  const sourceLabel = extractCodeText(children);
  const referenceTitle =
    referencePath + (sourceLabel && sourceLabel !== label ? ` (${sourceLabel})` : '');

  // 占位链接补齐后，库会把原标签视为旧字。保留占位开始时的过渡，供后来填入的图标和文件名使用。
  if (streaming && !useCustomTimeline && !decorationAnimation) {
    const animation = firstWordAnimation(children, true);
    if (animation) setDecorationAnimation(animation);
  }

  function openReference() {
    if (citationId) {
      knowledgeReferences?.onOpen(citationId);
      return;
    }
    if (reference) fileReferences?.onOpen(reference);
  }

  function openInBrowser() {
    if (!isExternal) return;
    window.open(url, '_blank', 'noreferrer');
  }

  async function copyLink() {
    const target = reference?.relativePath ?? url;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* 剪贴板不可用时保持菜单打开，不额外提示。 */
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <a
          {...props}
          aria-label={reference ? t('files.openReference', { path: referencePath }) : undefined}
          className={`${className ?? ''} chat-inline-link${reference ? ' chat-file-token' : ''}`}
          data-u={useCustomTimeline && reference ? 'o' : undefined}
          data-ok={useCustomTimeline && reference ? 'file-ref' : undefined}
          href={url}
          rel="noreferrer"
          target={reference || citationId ? undefined : '_blank'}
          title={reference ? referenceTitle : isExternal ? url : undefined}
          onClick={(event) => {
            event.preventDefault();
            if (reference || citationId) openReference();
            else openInBrowser();
          }}
          onAuxClick={(event) => {
            // 本地地址只走应用导航；中键不得把内部 /path 当成应用页面打开。
            if (!isExternal) {
              event.preventDefault();
              if (event.button === 1) openReference();
            }
          }}
        >
          <span
            className="chat-link-decoration"
            data-limea-deco={
              useCustomTimeline && !reference && externalMedia && isExternal ? 'link' : undefined
            }
            data-sd-animate-box={
              !useCustomTimeline && streaming && decorationAnimation ? true : undefined
            }
            data-sd-pending-link={
              !useCustomTimeline && streaming && !decorationAnimation ? true : undefined
            }
            style={!useCustomTimeline && streaming ? decorationAnimation : undefined}
          >
            {reference ? (
              <>
                <FileIcon path={reference.relativePath} size="var(--ui-icon-sm)" />
                <span>{label}</span>
              </>
            ) : externalMedia && isExternal ? (
              <SiteIcon url={url} />
            ) : null}
          </span>
          {reference ? null : children}
        </a>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void copyLink();
          }}
        >
          {reference && (
            <ScrapbookIcon
              name={copied ? 'copy-done' : 'copy-message'}
              fallback={CopyIcon}
              className="size-icon-sm"
            />
          )}
          {copied ? t('chat.messageCopied') : t(reference ? 'files.copyPath' : 'chat.copyLink')}
        </ContextMenuItem>
        {reference && fileReferences ? (
          <>
            <ContextMenuItem onSelect={openReference}>
              <FileText aria-hidden="true" className="size-icon-sm" />
              {t('files.openFile')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => fileReferences.onOpen(reference, 'file-manager')}>
              <ExternalFileIcon application="file-manager" />
              {t('files.externalOpen.showInManager')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => fileReferences.onOpen(reference, 'vscode')}>
              <ExternalFileIcon application="vscode" />
              {t('files.externalOpen.openInVSCode')}
            </ContextMenuItem>
          </>
        ) : (
          <ContextMenuItem
            disabled={citationId ? !knowledgeReferences : !isExternal}
            onSelect={citationId ? openReference : openInBrowser}
          >
            {t(citationId ? 'knowledge.viewCitation' : 'chat.openInBrowser')}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const MarkdownImage: NonNullable<Components['img']> = (props) => {
  const externalMedia = useContext(ExternalMediaContext);
  const useCustomTimeline = useContext(CustomTimelineContext);
  const { t } = useTranslation('shell');
  const source = typeof props.src === 'string' ? props.src : '';
  let rendered: ReactNode;
  if (!externalMedia) {
    rendered = <span>{props.alt || t('knowledge.imageOmitted')}</span>;
  } else {
    const generatedPrefix = source.startsWith(GENERATED_IMAGE_GALLERY_PREFIX)
      ? GENERATED_IMAGE_GALLERY_PREFIX
      : source.startsWith(GENERATED_IMAGE_PREVIEW_PREFIX)
        ? GENERATED_IMAGE_PREVIEW_PREFIX
        : null;
    if (generatedPrefix) {
      rendered = (
        <GeneratedImageReference
          executionId={source.slice(generatedPrefix.length)}
          alt={props.alt ?? ''}
          inGallery={generatedPrefix === GENERATED_IMAGE_GALLERY_PREFIX}
        />
      );
    } else if (source.startsWith(LOCAL_IMAGE_PREFIX)) {
      try {
        rendered = (
          <LocalImage
            source={decodeURIComponent(source.slice(LOCAL_IMAGE_PREFIX.length))}
            alt={props.alt ?? ''}
          />
        );
      } catch {
        rendered = <span>{props.alt}</span>;
      }
    } else {
      rendered = <defaultComponents.img {...props} />;
    }
  }
  if (useCustomTimeline) {
    return (
      <span className="chat-stream-image-slot" data-u="o" data-ok="image">
        {rendered}
      </span>
    );
  }
  return rendered;
};

const markdownComponents: Components = {
  img: MarkdownImage,
  a: MarkdownLink,
  code: ({ children, className, ...props }) => {
    if ('data-block' in props) {
      return (
        <MarkdownCodeBlock
          code={extractCodeText(Children.toArray(children))}
          language={resolveCodeLanguage(className)}
        />
      );
    }
    return (
      <MarkdownInlineCode className={className} {...props}>
        {children}
      </MarkdownInlineCode>
    );
  },
  inlineCode: ({ children, className, ...props }) => (
    <MarkdownInlineCode className={className} {...props}>
      {children}
    </MarkdownInlineCode>
  ),
};

const scrapbookMarkdownIcons = {
  CopyIcon: () => <ScrapbookIcon name="copy-message" size={16} />,
  CheckIcon: () => <ScrapbookIcon name="copy-done" size={16} />,
  DownloadIcon: () => <ScrapbookIcon name="download-file" size={16} />,
};

const markdownControls: ControlsConfig = {
  code: true,
  image: true,
  mermaid: true,
  table: { copy: true, download: true, fullscreen: false },
};

let loadedHighlighter: CodeHighlighterPlugin | null = null;
let loadingHighlighter: Promise<CodeHighlighterPlugin> | undefined;
const plainMarkdownPlugins = { cjk, math };
// 时长拉长并改为缓出，字从模糊的浅色柔和落定；积压上限略放宽，快速输出时少一些成批跳出。
const streamingTextFade: AnimateOptions = {
  animation: 'fadeIn',
  sep: 'char',
  duration: 300,
  stagger: 24,
  easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)',
  maxBacklogMs: 480,
};
const markdownRehypePlugins = [...Object.values(defaultRehypePlugins), stripLayoutWhitespace];

/** 库按块解析时缺少整篇的引用定义；前置定义保持引用式链接可用，也不会补写未闭合代码。 */
function parseOutputMarkdownIntoBlocks(content: string): string[] {
  const blocks = parseMarkdownIntoBlocks(content);
  const definitions = marked
    .lexer(content)
    .filter((token) => token.type === 'def')
    .map((token) => token.raw)
    .join('\n');
  return definitions ? blocks.map((block) => `${definitions}\n\n${block}`) : blocks;
}

/** 复用库的块解析；检查真实围栏，不以 isIncomplete（静态模式恒为 false）判断数据完成。 */
function AssistantContentBlock(props: BlockProps) {
  const streaming = useContext(OutputStreamingContext);
  const useCustomTimeline = useContext(CustomTimelineContext);
  const externalMedia = useContext(ExternalMediaContext);
  const localImageHost = useContext(LocalImageHostContext);
  const localImageMessage = useContext(LocalImageMessageContext);
  const { t } = useTranslation('shell');
  const block = useMemo(() => readOutputViewBlock(props.content), [props.content]);
  const view = useMemo(() => (block?.closed ? parseOutputView(block.code) : null), [block]);
  if (!block) {
    return useCustomTimeline ? (
      <StreamdownBlock
        {...props}
        rehypePlugins={withStreamingPresentationPlugin(props.rehypePlugins)}
      />
    ) : (
      <StreamdownBlock {...props} />
    );
  }
  if (!block.closed && streaming)
    return (
      <div
        className="chat-output-status chat-output-pending"
        data-limea-view="pending"
        role="status"
      >
        {t('chat.outputView.pending')}
      </div>
    );
  if (view)
    return (
      <OutputViewContent
        view={view}
        code={block.code}
        renderLocalThumbnail={
          externalMedia && localImageHost && localImageMessage
            ? (path, alt) => <LocalImage source={path} alt={alt} compact />
            : undefined
        }
      />
    );
  return (
    <OutputViewFallbackContext.Provider value={true}>
      <div className="chat-output-fallback" data-limea-view="fallback" data-not-typeset>
        <p className="chat-output-status">
          {t(block.closed ? 'chat.outputView.invalid' : 'chat.outputView.incomplete')}
        </p>
        <MarkdownCodeBlock code={block.code} language="json" />
      </div>
    </OutputViewFallbackContext.Provider>
  );
}

function loadHighlighter(): Promise<CodeHighlighterPlugin> {
  return (loadingHighlighter ??= import('@streamdown/code')
    .then(({ code }) => {
      loadedHighlighter = code;
      return code;
    })
    .catch((error: unknown) => {
      loadingHighlighter = undefined;
      throw error;
    }));
}

export function AssistantMarkdown({
  content,
  streaming,
  className,
  fileReferences,
  gallerySources = '',
  outputViews = false,
  externalMedia = true,
  streamingTimeline,
  streamingBoundaryStore,
}: {
  content: string;
  streaming: boolean;
  className?: string;
  fileReferences?: FileReferenceActions | undefined;
  gallerySources?: string;
  /** 仅助手正文启用，文件预览、角色说明和工具问题保持普通 Markdown。 */
  outputViews?: boolean;
  /** 受管知识页预览关闭远程图片与站点图标的自动获取。 */
  externalMedia?: boolean;
  /** 仅主聊天流式正文分块传入，启用统一显示顺序时间表。 */
  streamingTimeline?: StreamingTimelineIdentity | undefined;
  /** 视图层快照与重挂边界存储，随主会话生命周期清理。 */
  streamingBoundaryStore?: StreamingBoundaryStore | undefined;
}) {
  const { t } = useTranslation('shell');
  const scrapbook = useScrapbookTheme();
  const [highlighter, setHighlighter] = useState(() => loadedHighlighter);
  const needsCodeHighlighter = /```/.test(content);
  useEffect(() => {
    if (!needsCodeHighlighter || highlighter) return;
    let active = true;
    void loadHighlighter()
      .then((code) => {
        if (active) setHighlighter(code);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [highlighter, needsCodeHighlighter]);
  const plugins = useMemo(
    () => (highlighter ? { code: highlighter, cjk, math } : plainMarkdownPlugins),
    [highlighter],
  );
  const localImages = useContext(LocalImageMessageContext);
  const imageHost = useContext(LocalImageHostContext);
  const generatedReferences = Boolean(localImages && imageHost?.generatedMessageReferences);
  const generatedReferencesKey = useMemo(
    () => (generatedReferences ? generatedImageSources(content).join(' ') : undefined),
    [content, generatedReferences],
  );
  const adapter = useMemo(
    () =>
      gallerySources || generatedReferencesKey !== undefined
        ? createFileReferenceMarkdownAdapter(
            undefined,
            gallerySources.split(' '),
            generatedReferencesKey?.split(' ').filter(Boolean),
          )
        : fileReferenceMarkdownAdapter,
    [gallerySources, generatedReferencesKey],
  );
  const knowledgeReferences = useContext(KnowledgeReferenceContext);
  const referencesAvailable =
    Boolean(fileReferences || localImages || knowledgeReferences) &&
    fileReferenceMarkdownAdapter.available;
  const useOutputBlocks = outputViews && content.includes('limea-view');
  const useCustomTimeline = Boolean(isStreamingTimelineEnabled() && streaming && streamingTimeline);
  useEffect(() => {
    if (fileReferences && !fileReferenceMarkdownAdapter.available)
      console.warn('File references disabled: incompatible Markdown cleanup plugin order');
  }, [fileReferences]);

  const renderStreamdown = (presentationEnabled: boolean) => {
    const timelineActive = useCustomTimeline && presentationEnabled;
    const needsCustomBlock = useOutputBlocks || timelineActive;
    return (
      <CustomTimelineContext.Provider value={timelineActive}>
        <Streamdown
          // Streamdown 的 memo 不比较 rehypePlugins；上下文启停必须重建清理配置。
          key={
            referencesAvailable
              ? `file-references:${gallerySources}:${generatedReferencesKey ?? '-'}`
              : 'markdown'
          }
          className={cn('chat-markdown', className)}
          codeBlockMaxHeight="min(80vh, 720px)"
          components={markdownComponents}
          {...(scrapbook ? { icons: scrapbookMarkdownIcons } : {})}
          controls={markdownControls}
          linkSafety={{ enabled: false }}
          // 自定义 BlockComponent 仅在 streaming 模式被库调用；静态回放关闭未完成文本补全。
          mode={streaming || useOutputBlocks ? 'streaming' : 'static'}
          parseIncompleteMarkdown={streaming}
          remend={streamingRemendOptions}
          isAnimating={streaming}
          animated={streaming && !useCustomTimeline && streamingTextFade}
          {...(needsCustomBlock
            ? {
                BlockComponent: AssistantContentBlock,
                ...(useOutputBlocks
                  ? { parseMarkdownIntoBlocksFn: parseOutputMarkdownIntoBlocks }
                  : {}),
              }
            : {})}
          plugins={plugins}
          rehypePlugins={referencesAvailable ? adapter.rehypePlugins : markdownRehypePlugins}
          tableMaxHeight="65vh"
        >
          {streaming ? holdBackPendingSyntax(content) : content}
        </Streamdown>
      </CustomTimelineContext.Provider>
    );
  };

  return (
    <ExternalMediaContext.Provider value={externalMedia}>
      <FileReferenceContext.Provider value={referencesAvailable ? (fileReferences ?? null) : null}>
        {fileReferences && !fileReferenceMarkdownAdapter.available && (
          <p className="chat-markdown-loading" role="status">
            {t('files.referenceUnavailable')}
          </p>
        )}
        <OutputStreamingContext.Provider value={streaming}>
          {useCustomTimeline && streamingTimeline ? (
            <StreamingMarkdownTimeline
              identity={streamingTimeline}
              boundaryStore={streamingBoundaryStore}
              streaming={streaming}
              content={content}
            >
              {(presentationEnabled) => renderStreamdown(presentationEnabled)}
            </StreamingMarkdownTimeline>
          ) : (
            renderStreamdown(false)
          )}
        </OutputStreamingContext.Provider>
      </FileReferenceContext.Provider>
    </ExternalMediaContext.Provider>
  );
}
