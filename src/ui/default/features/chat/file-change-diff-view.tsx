import {
  Component,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  FileDiff,
  WorkerPoolContextProvider,
  type FileDiffMetadata,
  type FileDiffOptions,
  type WorkerInitializationRenderOptions,
  type WorkerPoolOptions,
} from '@pierre/diffs/react';
import { useTranslation } from 'react-i18next';
import type { FileChangeDiff } from '../../../../shared/contracts/file-change-diff';
import { planFileChangeDiff } from './file-change-diff-adapter';

const ThemeContext = createContext<'light' | 'dark'>('dark');
const THEMES = { light: 'github-light', dark: 'github-dark' } as const;
const HIGHLIGHTER_OPTIONS: WorkerInitializationRenderOptions = {
  theme: THEMES,
  preferredHighlighter: 'shiki-wasm',
  lineDiffType: 'word-alt',
  maxLineDiffLength: 1000,
  tokenizeMaxLineLength: 1000,
  useTokenTransformer: false,
};
const VIEW_STYLE = {
  '--diffs-bg': 'var(--background)',
  '--diffs-light-bg': 'var(--background)',
  '--diffs-dark-bg': 'var(--background)',
  '--diffs-font-family': 'var(--font-code)',
  '--diffs-font-size': 'var(--code-font-size)',
  display: 'block',
  width: '100%',
  minWidth: 0,
} as CSSProperties;

function currentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'dark';
  const root = document.documentElement;
  if (root.classList.contains('dark')) return 'dark';
  if (root.classList.contains('light')) return 'light';
  const scheme = getComputedStyle(root).colorScheme;
  if (scheme === 'light' || scheme === 'dark') return scheme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 一个审阅面板共享一个后台高亮池；切换轮次卸载后由库回收工作线程。 */
export function FileChangeDiffProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState(currentTheme);
  const poolOptions = useMemo<WorkerPoolOptions>(
    () => ({
      workerFactory: () =>
        new Worker(new URL('./file-change-diff.worker.ts', import.meta.url), {
          type: 'module',
          name: 'limea-file-change-diff',
        }),
      poolSize: Math.max(1, Math.min(2, Math.floor((navigator.hardwareConcurrency || 2) / 2))),
      mainThreadMaxCharacters: 0,
    }),
    [],
  );
  useEffect(() => {
    const syncTheme = () => setTheme(currentTheme());
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', syncTheme);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', syncTheme);
    };
  }, []);
  return (
    <ThemeContext.Provider value={theme}>
      <WorkerPoolContextProvider poolOptions={poolOptions} highlighterOptions={HIGHLIGHTER_OPTIONS}>
        {children}
      </WorkerPoolContextProvider>
    </ThemeContext.Provider>
  );
}

interface RenderBoundaryProps {
  fileDiff: FileDiffMetadata;
  children: ReactNode;
  fallback: ReactNode;
}

class DiffRenderBoundary extends Component<
  RenderBoundaryProps,
  { source: FileDiffMetadata | null; failed: boolean }
> {
  state = { source: null as FileDiffMetadata | null, failed: false };
  static getDerivedStateFromProps(
    props: RenderBoundaryProps,
    state: { source: FileDiffMetadata | null },
  ) {
    return state.source === props.fileDiff ? null : { source: props.fileDiff, failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface FileChangeDiffViewProps {
  diff: FileChangeDiff;
  layout: 'split' | 'unified';
  wrap: boolean;
}

export function FileChangeDiffView({ diff, layout, wrap }: FileChangeDiffViewProps) {
  const { t } = useTranslation('shell');
  const theme = useContext(ThemeContext);
  const plan = useMemo(() => planFileChangeDiff(diff), [diff]);
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      theme: THEMES,
      themeType: theme,
      preferredHighlighter: 'shiki-wasm',
      diffStyle: layout,
      overflow: wrap ? 'wrap' : 'scroll',
      disableFileHeader: true,
      disableLineNumbers: false,
      diffIndicators: 'bars',
      hunkSeparators: 'simple',
      lineDiffType: 'word-alt',
      maxLineDiffLength: 1000,
      tokenizeMaxLineLength: 1000,
    }),
    [layout, theme, wrap],
  );
  if (diff.status === 'unavailable')
    return (
      <p className="file-change-empty" role="status">
        {t(`chat.fileChanges.diffReason.${diff.reason ?? 'diff-failed'}`)}
      </p>
    );
  if (plan.kind === 'empty')
    return <p className="file-change-empty">{t('chat.fileChanges.noDiff')}</p>;
  return (
    <div
      className="file-change-diff-view"
      data-layout={layout}
      data-wrap={wrap || undefined}
      data-fallback={plan.kind === 'plain' ? plan.reason : undefined}
    >
      {plan.kind === 'rich' ? (
        <DiffRenderBoundary
          fileDiff={plan.fileDiff}
          fallback={<PlainSnapshotDiff diff={diff} wrap={wrap} reason="parse" />}
        >
          <FileDiff
            fileDiff={plan.fileDiff}
            options={options}
            style={VIEW_STYLE}
            className="file-change-diff-rich"
          />
        </DiffRenderBoundary>
      ) : (
        <PlainSnapshotDiff diff={diff} wrap={wrap} reason={plan.reason} />
      )}
    </div>
  );
}

function PlainSnapshotDiff({
  diff,
  wrap,
  reason,
}: {
  diff: FileChangeDiff;
  wrap: boolean;
  reason: 'truncated' | 'incomplete' | 'parse';
}) {
  const { t } = useTranslation('shell');
  return (
    <div className="file-change-diff-plain chat-file-diff" tabIndex={0}>
      <div
        className="chat-file-diff-lines"
        style={{
          fontFamily: 'var(--font-code)',
          fontSize: 'var(--code-font-size)',
          ...(wrap ? { width: '100%' } : {}),
        }}
      >
        {diff.hunks.map((hunk, hunkIndex) => {
          let before = hunk.oldStart;
          let after = hunk.newStart;
          return (
            <div key={hunkIndex}>
              <div className="file-change-diff-hunk">
                {`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`}
              </div>
              {hunk.lines.map((line, lineIndex) => {
                const prefix = line.charAt(0);
                const kind =
                  prefix === '+'
                    ? 'added'
                    : prefix === '-'
                      ? 'removed'
                      : prefix === ' '
                        ? 'context'
                        : 'meta';
                return (
                  <div
                    className="chat-file-diff-line"
                    key={lineIndex}
                    data-kind={kind}
                    style={{
                      gridTemplateColumns: '3rem 3rem 1.5rem minmax(0, 1fr)',
                      ...(wrap ? { width: '100%' } : {}),
                    }}
                  >
                    <span className="chat-file-diff-number" aria-hidden="true">
                      {kind === 'removed' || kind === 'context' ? before++ : ''}
                    </span>
                    <span className="chat-file-diff-number" aria-hidden="true">
                      {kind === 'added' || kind === 'context' ? after++ : ''}
                    </span>
                    <span className="chat-file-diff-marker" aria-hidden="true">
                      {kind === 'added' || kind === 'removed' ? prefix : ''}
                    </span>
                    <code
                      style={
                        wrap ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } : undefined
                      }
                    >
                      {(kind === 'meta' ? line : line.slice(1)) || ' '}
                    </code>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="chat-file-diff-truncated" role="note">
        {t(
          reason === 'truncated'
            ? 'chat.fileChanges.diffTruncated'
            : reason === 'incomplete'
              ? 'chat.fileChanges.snapshotUnavailable'
              : 'chat.fileChanges.diffLoadFailed',
        )}
      </p>
    </div>
  );
}
