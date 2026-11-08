import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useTranslation } from 'react-i18next';
import type { HighlightResult, PreviewResult } from '../../../../../shared/contracts/files';
import type { CSSProperties } from 'react';

export interface FileReadingPosition {
  lineIndex: number;
  offset: number;
}

/** 可见行渲染复用现有虚拟化依赖；高亮在后台完成，源代码始终转义。 */
export function FilePreview({
  preview,
  highlight,
  initialScroll,
  onScroll,
  reveal,
  onRevealHandled,
}: {
  preview: Extract<PreviewResult, { content: string }>;
  highlight: HighlightResult | null;
  initialScroll?: FileReadingPosition | undefined;
  onScroll: (position: FileReadingPosition) => void;
  reveal: {
    navigationId: string;
    line: number;
    endLine?: number | undefined;
    scroll: boolean;
  } | null;
  onRevealHandled: (navigationId: string) => void;
}) {
  const { t } = useTranslation('shell');
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef(initialScroll ?? { lineIndex: 0, offset: 0 });
  const pendingPosition = useRef(initialScroll ?? null);
  const handledReveal = useRef<string | null>(null);
  const pendingReveal = useRef<string | null>(null);
  const [scrollInset, setScrollInset] = useState(initialScroll?.offset ?? 0);
  const lines = useMemo(
    () => preview.content.split(/\r?\n/).slice(0, preview.lineCount),
    [preview.content, preview.lineCount],
  );
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 24,
    overscan: 8,
    initialOffset: Math.max(0, Math.min(position.current.lineIndex, lines.length - 1)) * 24,
    // scrollToIndex 持续跟随异步测高；负向内边距保留逻辑行内的阅读偏移。
    scrollPaddingStart: -scrollInset,
  });
  const rows = virtualizer.getVirtualItems();
  useLayoutEffect(() => {
    if (!reveal?.scroll) {
      if (pendingReveal.current && pendingReveal.current !== reveal?.navigationId) {
        pendingReveal.current = null;
        pendingPosition.current = null;
      }
      return;
    }
    if (handledReveal.current === reveal.navigationId) return;
    const index = reveal.line - preview.startLine;
    if (index < 0 || index >= lines.length) return;
    handledReveal.current = reveal.navigationId;
    pendingReveal.current = reveal.navigationId;
    pendingPosition.current = { lineIndex: index, offset: 0 };
    setScrollInset(0);
  }, [reveal, preview.startLine, lines.length]);
  useLayoutEffect(() => {
    const pending = pendingPosition.current;
    if (!pending || !scroll.current || lines.length === 0) return;
    const index = Math.min(pending.lineIndex, lines.length - 1);
    const element = scroll.current.querySelector<HTMLDivElement>(`[data-index="${index}"]`);
    if (!element) {
      virtualizer.scrollToIndex(index, { align: 'start' });
      return;
    }
    virtualizer.measureElement(element);
    const restored = {
      lineIndex: index,
      offset: Math.min(pending.offset, Math.max(0, element.getBoundingClientRect().height - 1)),
    };
    if (scrollInset !== restored.offset) {
      setScrollInset(restored.offset);
      return;
    }
    pendingPosition.current = null;
    position.current = restored;
    virtualizer.scrollToIndex(index, { align: 'start' });
    onScroll(restored);
    if (pendingReveal.current) {
      const navigationId = pendingReveal.current;
      pendingReveal.current = null;
      onRevealHandled(navigationId);
    }
  }, [lines.length, onScroll, onRevealHandled, rows, scrollInset, virtualizer, reveal]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      // 分栏、窗口和文件树改变宽度后，离屏行的旧换行高度也必须失效。
      if (!pendingReveal.current) pendingPosition.current = position.current;
      virtualizer.measure();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualizer]);
  const highlighted =
    highlight?.kind === 'highlighted' &&
    highlight.previewId === preview.previewId &&
    highlight.fileVersion === preview.fileVersion
      ? highlight
      : null;
  return (
    <div
      className="file-code-scroll"
      ref={scroll}
      tabIndex={0}
      onScroll={(event) => {
        if (pendingPosition.current) return;
        const top = event.currentTarget.scrollTop;
        const row = virtualizer.getVirtualItemForOffset(top);
        if (!row) return;
        position.current = { lineIndex: row.index, offset: Math.max(0, top - row.start) };
        onScroll(position.current);
      }}
    >
      <div className="file-code-lines" style={{ height: virtualizer.getTotalSize() }}>
        {rows.map((row) => (
          <div
            className="file-code-line"
            data-index={row.index}
            data-line={preview.startLine + row.index}
            data-referenced={
              !!reveal &&
              preview.startLine + row.index >= reveal.line &&
              preview.startLine + row.index <= (reveal.endLine ?? reveal.line)
            }
            key={row.key}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${row.start}px)` }}
          >
            <span className="file-code-number" aria-hidden="true">
              {preview.startLine + row.index}
            </span>
            <code>
              {highlighted?.tokens[row.index]?.map((token, index) => (
                <span
                  key={index}
                  className="file-code-token"
                  style={
                    {
                      '--file-token-dark-color': token.color,
                      '--file-token-light-color': token.lightColor,
                    } as CSSProperties
                  }
                >
                  {token.content}
                </span>
              )) ?? lines[row.index]}
            </code>
          </div>
        ))}
      </div>
      {lines.length === 0 && (
        <div className="file-preview-empty">
          <p>{t('files.emptyFile')}</p>
        </div>
      )}
    </div>
  );
}
