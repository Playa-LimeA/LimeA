import '@openpageflip/core/styles.css';
import { type Book, FlipBook, Page } from '@openpageflip/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MysteryFragmentView } from '../../../../../../shared/games/mystery-script/view';
import {
  blockClass,
  paginate,
  sectionBlocks,
  type BookBlock,
  type BookPage,
  type Segment,
} from './book-pages';
import { Modal } from './modal';

const PAGE_RATIO = 1.38;
/** 页内边距（上、下含页眉页脚），和 CSS 里 .msb-page 一致。 */
const PAD_X = 34;
const PAD_TOP = 40;
const PAD_BOTTOM = 44;

function segments(list: readonly Segment[]): ReactNode {
  return list.map((segment, index) => {
    let node: ReactNode = segment.text;
    if (segment.code) node = <code>{node}</code>;
    if (segment.italic) node = <em>{node}</em>;
    if (segment.bold) node = <strong>{node}</strong>;
    return <span key={index}>{node}</span>;
  });
}

function Block({ block, freshLabel }: { block: BookBlock; freshLabel: string }) {
  const className = blockClass(block);
  switch (block.kind) {
    case 'title':
      return (
        <h3 className={className}>
          {block.text}
          {block.fresh ? <span className="msb-fresh">{freshLabel}</span> : null}
        </h3>
      );
    case 'heading':
      return <h3 className={className}>{segments(block.segments)}</h3>;
    case 'paragraph':
    case 'quote':
      return <div className={className}>{segments(block.segments)}</div>;
    case 'item':
      return (
        <div className={className} style={{ '--depth': block.depth } as React.CSSProperties}>
          <span className="msb-marker">{block.continued ? '' : block.marker}</span>
          <span>{segments(block.segments)}</span>
        </div>
      );
    case 'rule':
      return <hr className={className} />;
    case 'callout':
      return (
        <div className={className}>
          <strong>{block.title}</strong>
          {block.items.map((item, index) => (
            <p key={index}>{item}</p>
          ))}
        </div>
      );
  }
}

/** 按窗口算单页尺寸：宽屏摊开两页，窄屏一页。 */
function usePageSize(): { width: number; height: number; spread: boolean } {
  const read = () => {
    const availableWidth = window.innerWidth - 120;
    const availableHeight = window.innerHeight - 190;
    const spread = availableWidth >= 760;
    const height = Math.max(380, Math.min(760, availableHeight));
    const width = Math.min(
      Math.round(height / PAGE_RATIO),
      Math.floor(spread ? availableWidth / 2 : availableWidth),
    );
    return {
      width: Math.max(260, width),
      height: Math.round(Math.max(260, width) * PAGE_RATIO),
      spread,
    };
  };
  const [size, setSize] = useState(read);
  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSize(read()), 150);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.clearTimeout(timer);
    };
  }, []);
  return size;
}

/**
 * 角色本：弹窗里的一本书。Markdown 按真实排版高度分页，翻页用 openpageflip。
 * 打开时翻到 initialSection（通常是最新解锁的片段）。
 */
export function ScriptBook({
  fragments,
  fresh,
  initialSection,
  onClose,
  onSeen,
  footer,
}: {
  fragments: MysteryFragmentView[];
  fresh: ReadonlySet<string>;
  initialSection: number;
  onClose: () => void;
  onSeen: (id: string) => void;
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const size = usePageSize();
  const measureRef = useRef<HTMLDivElement>(null);
  const book = useRef<Book>(null);
  const [pages, setPages] = useState<BookPage[]>();
  const [page, setPage] = useState(0);
  const [section, setSection] = useState(initialSection);

  const sections = useMemo(
    () =>
      fragments.map((fragment) =>
        sectionBlocks(
          {
            title: fragment.title,
            text: fragment.text,
            fresh: fresh.has(fragment.id),
            advice: fragment.advice,
            holds: fragment.holds,
          },
          {
            advice: t('gameCenter.mysteryScript.advice'),
            holds: t('gameCenter.mysteryScript.holds'),
          },
        ),
      ),
    // 新标记只在打开时取一次，读的过程中不重新分页。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fragments, t],
  );

  useLayoutEffect(() => {
    const measure = measureRef.current;
    if (!measure) return;
    const next = paginate(sections, measure, size.height - PAD_TOP - PAD_BOTTOM);
    setPages(next);
    const first = next.findIndex((item) => item.section === section);
    setPage(Math.max(0, first));
    // 重新分页时保持在当前片段的开头；section 变化由翻页事件驱动，不触发重排。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, size.height, size.width]);

  const firstPageOf = (index: number) =>
    Math.max(0, pages?.findIndex((item) => item.section === index) ?? 0);

  useEffect(() => {
    const id = fragments[section]?.id;
    if (id) onSeen(id);
  }, [fragments, onSeen, section]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') void book.current?.flipNext();
      if (event.key === 'ArrowLeft') void book.current?.flipPrev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const freshLabel = t('gameCenter.mysteryScript.newFragment');
  const total = pages?.length ?? 0;
  const perView = size.spread ? 2 : 1;
  const shown = total
    ? `${page + 1}${perView === 2 && page + 1 < total ? `–${page + 2}` : ''} / ${total}`
    : '';

  return (
    <Modal className="msb-modal" label={t('gameCenter.mysteryScript.myBook')} onClose={onClose}>
      <nav className="msb-toc" aria-label={t('gameCenter.mysteryScript.bookContents')}>
        {fragments.map((fragment, index) => (
          <button
            aria-current={index === section || undefined}
            key={fragment.id}
            onClick={() => {
              setSection(index);
              void book.current?.flipTo(firstPageOf(index));
            }}
            type="button"
          >
            {fragment.title}
            {fresh.has(fragment.id) ? <span className="msb-fresh">{freshLabel}</span> : null}
          </button>
        ))}
      </nav>
      <div className="msb-stage">
        <button
          aria-label={t('gameCenter.mysteryScript.prevPage')}
          className="msb-turn"
          disabled={page === 0}
          onClick={() => void book.current?.flipPrev()}
          type="button"
        >
          <ChevronLeft aria-hidden="true" size={22} />
        </button>
        {pages ? (
          <FlipBook
            className="msb-book"
            flipDuration={700}
            height={size.height}
            key={`${size.width}x${size.height}:${total}`}
            layout={size.spread ? 'spread' : 'single'}
            onFlip={(event) => {
              setPage(event.page);
              const at = pages[event.page];
              if (at) setSection(at.section);
            }}
            ref={book}
            shadowOpacity={0.5}
            size="fixed"
            startPage={page}
            width={size.width}
          >
            {pages.map((item, index) => (
              <Page className="msb-page" key={index}>
                <span className="msb-running">{fragments[item.section]?.title}</span>
                <div className="msb-body">
                  {item.blocks.map((block, blockIndex) => (
                    <Block block={block} freshLabel={freshLabel} key={blockIndex} />
                  ))}
                </div>
                <span className="msb-folio">{index + 1}</span>
              </Page>
            ))}
          </FlipBook>
        ) : null}
        <button
          aria-label={t('gameCenter.mysteryScript.nextPage')}
          className="msb-turn"
          disabled={page + perView >= total}
          onClick={() => void book.current?.flipNext()}
          type="button"
        >
          <ChevronRight aria-hidden="true" size={22} />
        </button>
      </div>
      <div className="msb-foot">
        <span className="ms-muted">{shown}</span>
        {footer}
      </div>
      <div aria-hidden="true" className="msb-measure-host">
        <div className="msb-body" ref={measureRef} style={{ width: size.width - PAD_X * 2 }} />
      </div>
    </Modal>
  );
}
