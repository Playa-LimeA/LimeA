import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { HighlightResult, PreviewResult } from '../../../../../shared/contracts/files';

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
}: {
  preview: PreviewResult & { content: string; startLine: number };
  highlight: HighlightResult | null;
  initialScroll?: FileReadingPosition | undefined;
  onScroll: (position: FileReadingPosition) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef(initialScroll ?? { lineIndex: 0, offset: 0 });
  const pendingPosition = useRef(initialScroll ?? null);
  const [scrollInset, setScrollInset] = useState(initialScroll?.offset ?? 0);
  const lines = useMemo(() => preview.content.split(/\r?\n/), [preview.content]);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 24,
    overscan: 8,
    initialOffset: Math.min(position.current.lineIndex, lines.length - 1) * 24,
    // scrollToIndex 持续跟随异步测高；负向内边距保留逻辑行内的阅读偏移。
    scrollPaddingStart: -scrollInset,
  });
  const rows = virtualizer.getVirtualItems();
  useLayoutEffect(() => {
    const pending = pendingPosition.current;
    if (!pending || !scroll.current) return;
    const index = Math.min(pending.lineIndex, lines.length - 1);
    const element = scroll.current.querySelector<HTMLDivElement>(`[data-index="${index}"]`);
    if (!element) {
      virtualizer.scrollToIndex(index, { align: 'start' });
      return;
    }
    virtualizer.measureElement(element);
    const restored = {
      lineIndex: index,
      offset: Math.min(pending.offset, Math.max(0, element.getBoundingClientRect().height - 24)),
    };
    if (scrollInset !== restored.offset) {
      setScrollInset(restored.offset);
      return;
    }
    pendingPosition.current = null;
    position.current = restored;
    virtualizer.scrollToIndex(index, { align: 'start' });
    onScroll(restored);
  }, [lines.length, onScroll, rows, scrollInset, virtualizer]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      // 分栏、窗口和文件树改变宽度后，离屏行的旧换行高度也必须失效。
      pendingPosition.current = position.current;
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
            key={row.key}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${row.start}px)` }}
          >
            <span className="file-code-number" aria-hidden="true">
              {preview.startLine + row.index}
            </span>
            <code>
              {highlighted?.tokens[row.index]?.map((token, index) => (
                <span key={index} style={token.color ? { color: token.color } : undefined}>
                  {token.content}
                </span>
              )) ?? lines[row.index]}
            </code>
          </div>
        ))}
      </div>
    </div>
  );
}
