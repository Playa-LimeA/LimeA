import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  centeredImageScroll,
  fitImage,
  imageFrame,
  type ImageViewportFrame,
} from './image-viewport';

export function useImageViewport(image: { width: number; height: number }) {
  const viewport = useRef<HTMLDivElement>(null);
  const previous = useRef<ImageViewportFrame | null>(null);
  const reset = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const scale = zoom ?? fitImage(image, size.width, size.height);
  const frame = imageFrame(image, size, scale, scroll);
  const syncScroll = useCallback(() => {
    const node = viewport.current;
    if (!node) return;
    const next = { left: node.scrollLeft, top: node.scrollTop };
    if (previous.current) {
      const last = previous.current;
      previous.current = {
        ...last,
        x: last.x + last.scrollLeft - next.left,
        y: last.y + last.scrollTop - next.top,
        scrollLeft: next.left,
        scrollTop: next.top,
      };
    }
    setScroll((old) => (old.left === next.left && old.top === next.top ? old : next));
  }, []);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => {
      if (!node.clientWidth || !node.clientHeight) return;
      setSize((old) =>
        old.width === node.clientWidth && old.height === node.clientHeight
          ? old
          : { width: node.clientWidth, height: node.clientHeight },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !size.width || !size.height) return;
    // 缩放可能立即改变滚动条占用，不能等 ResizeObserver 下一帧才修正中心。
    const actualSize = { width: node.clientWidth, height: node.clientHeight };
    const next = imageFrame(image, actualSize, scale);
    const target =
      previous.current && !reset.current
        ? centeredImageScroll(previous.current, next)
        : { left: 0, top: 0 };
    node.scrollLeft = target.left;
    node.scrollTop = target.top;
    previous.current = imageFrame(image, actualSize, scale, {
      left: node.scrollLeft,
      top: node.scrollTop,
    });
    reset.current = false;
    if (size.width !== actualSize.width || size.height !== actualSize.height) setSize(actualSize);
    syncScroll();
  }, [image, size, scale, syncScroll]);
  const changeZoom = (value: number | null) => {
    reset.current = value === null;
    setZoom(value);
    if (value === null && zoom === null) {
      viewport.current?.scrollTo(0, 0);
      syncScroll();
    }
  };
  return {
    viewport,
    frame,
    scale,
    isFit: zoom === null,
    changeZoom,
    freeze: () => setZoom(scale),
    syncScroll,
  };
}
