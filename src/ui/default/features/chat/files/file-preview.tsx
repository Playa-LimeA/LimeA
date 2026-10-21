import { useMemo, useRef, useLayoutEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { HighlightResult, PreviewResult } from '../../../../../shared/contracts/files';

/** 可见行渲染复用现有虚拟化依赖；高亮在后台完成，源代码始终转义。 */
export function FilePreview({
  preview,
  highlight,
  initialScroll,
  onScroll,
}: {
  preview: PreviewResult & { content: string; startLine: number };
  highlight: HighlightResult | null;
  initialScroll?: { top: number; left: number } | undefined;
  onScroll: (top: number, left: number) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const initial = useRef(initialScroll);
  const lines = useMemo(() => preview.content.split(/\r?\n/), [preview.content]);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 24,
    overscan: 8,
    initialOffset: initial.current?.top ?? 0,
  });
  useLayoutEffect(() => {
    scroll.current?.scrollTo(initial.current?.left ?? 0, initial.current?.top ?? 0);
  }, []);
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
      onScroll={(event) => onScroll(event.currentTarget.scrollTop, event.currentTarget.scrollLeft)}
    >
      <div
        className="file-code-lines"
        style={{
          height: virtualizer.getTotalSize(),
          minWidth: `${Math.max(80, ...lines.map((line) => line.length)) + 8}ch`,
        }}
      >
        {virtualizer.getVirtualItems().map((row) => (
          <div
            className="file-code-line"
            key={row.key}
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
