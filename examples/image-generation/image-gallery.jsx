import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import useEmblaCarousel from 'embla-carousel-react';
import { ImageGeneration } from 'devignerui';

export { ImageGeneration };

const defaultLabels = {
  gallery: '本轮生成的图片',
  carousel: '轮播图库',
  preview: '大图预览',
  previous: '上一张',
  next: '下一张',
  select: '切换图片',
  generating: '生成中',
  refining: '正在显图',
  complete: '已完成',
  error: '图片无法读取',
};

function hasImage(item) {
  return item.status === 'complete' || item.status === 'refining';
}

function Carousel({ items, initialIndex, labels, onSelect, selection }) {
  const [startIndex] = useState(() => Math.min(initialIndex, items.length - 1));
  const [viewport, api] = useEmblaCarousel({
    startIndex,
    align: 'start',
    loop: false,
    watchFocus: false,
    breakpoints: { '(prefers-reduced-motion: reduce)': { duration: 0 } },
  });
  const subscribe = useCallback(
    (notify) => {
      api?.on('select', notify).on('reInit', notify);
      return () => {
        api?.off('select', notify).off('reInit', notify);
      };
    },
    [api],
  );
  const index = useSyncExternalStore(subscribe, () => api?.selectedScrollSnap() ?? startIndex);
  useEffect(() => {
    onSelect?.(index);
  }, [index, onSelect]);
  const current = items[index] ?? items[0];
  const selectedId = selection?.id;
  const requestedIndex =
    selectedId === undefined ? -1 : items.findIndex((item) => item.id === selectedId);
  const section = useRef(null);
  const rail = useRef(null);
  const id = useId();

  useEffect(() => {
    if (!api || requestedIndex < 0) return;
    api.scrollTo(requestedIndex, true);
    section.current?.scrollIntoView({ block: 'nearest' });
    rail.current?.children[requestedIndex]?.focus({ preventScroll: true });
  }, [api, requestedIndex, selection]);

  useEffect(() => {
    const list = rail.current;
    const tab = list.children[index];
    if (!tab) return;
    function revealTab() {
      const left = tab.offsetLeft;
      const right = left + tab.offsetWidth;
      if (left < list.scrollLeft) list.scrollLeft = left;
      else if (right > list.scrollLeft + list.clientWidth)
        list.scrollLeft = right - list.clientWidth;
    }
    const observer = new ResizeObserver(revealTab);
    observer.observe(list);
    return () => observer.disconnect();
  }, [index]);

  function handleKeys(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const onRail = rail.current.contains(event.target);
    let target;
    switch (event.key) {
      case 'ArrowLeft':
        target = index - 1;
        break;
      case 'ArrowRight':
        target = index + 1;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    target = Math.max(0, Math.min(items.length - 1, target));
    api?.scrollTo(target);
    if (onRail) rail.current.children[target].focus({ preventScroll: true });
  }

  return (
    <section
      ref={section}
      className="generation-gallery"
      aria-label={labels.gallery}
      aria-roledescription={labels.carousel}
      onKeyDown={handleKeys}
    >
      <div className="large-preview">
        <div
          className="gallery-viewport"
          ref={viewport}
          style={{ aspectRatio: current.ratio }}
          role="group"
          aria-label={labels.preview}
          tabIndex={0}
        >
          <div className="gallery-track">
            {items.map((item, i) => (
              <div
                key={item.id}
                id={`${id}-slide-${item.id}`}
                role="tabpanel"
                aria-labelledby={`${id}-thumb-${item.id}`}
                inert={i !== index}
                aria-hidden={i !== index}
                className="gallery-slide"
                style={{ '--ratio': item.ratio }}
              >
                {i === index && item.status === 'error' ? (
                  <span className="adjacent-placeholder" role="status">
                    {item.notice ?? labels.error}
                  </span>
                ) : i === index ? (
                  <ImageGeneration
                    status={item.status}
                    src={hasImage(item) ? item.source : undefined}
                    aspectRatio={item.ratio}
                    label={item.name}
                    statusText={labels}
                    showStatus={false}
                    className="original-image"
                    classNames={{ frame: 'preview-frame', media: 'preview-media' }}
                  />
                ) : hasImage(item) ? (
                  <img className="adjacent-image" src={item.source} alt="" draggable={false} />
                ) : (
                  <span className="adjacent-placeholder">{item.notice ?? labels[item.status]}</span>
                )}
              </div>
            ))}
          </div>
        </div>
        {items.length > 1 && (
          <div className="gallery-navigation">
            <button
              type="button"
              aria-label={labels.previous}
              disabled={index === 0}
              onClick={() => api?.scrollPrev()}
            >
              ‹
            </button>
            <button
              type="button"
              aria-label={labels.next}
              disabled={index === items.length - 1}
              onClick={() => api?.scrollNext()}
            >
              ›
            </button>
          </div>
        )}
        {current.status !== 'complete' && current.status !== 'error' && (
          <span className="gallery-status">{current.notice ?? labels[current.status]}</span>
        )}
      </div>
      <div
        ref={rail}
        className="thumbnails"
        role="tablist"
        aria-label={labels.select}
        aria-orientation="horizontal"
      >
        {items.map((item, i) => (
          <button
            key={item.id}
            id={`${id}-thumb-${item.id}`}
            role="tab"
            aria-controls={`${id}-slide-${item.id}`}
            aria-selected={index === i}
            aria-label={`${i + 1} · ${item.name} · ${item.notice ?? labels[item.status]}`}
            tabIndex={index === i ? 0 : -1}
            type="button"
            className="thumbnail"
            onClick={() => api?.scrollTo(i)}
          >
            {hasImage(item) ? (
              <img src={item.source} alt="" draggable={false} />
            ) : (
              <span>{item.notice ?? labels[item.status]}</span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

export function ImageGallery({
  items,
  initialIndex = 0,
  labels = defaultLabels,
  onSelect,
  selection,
}) {
  return items.length > 0 ? (
    <Carousel
      items={items}
      initialIndex={initialIndex}
      labels={labels}
      onSelect={onSelect}
      selection={selection}
    />
  ) : null;
}
