import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

export interface Offset {
  x: number;
  y: number;
}

const STEP = 16;

function readOffset(key: string): Offset {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Offset> | null;
    if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y))
      return { x: parsed.x!, y: parsed.y! };
  } catch {
    // 读不到就用默认位置。
  }
  return { x: 0, y: 0 };
}

/**
 * 让一个绝对定位的元素在父元素里拖动。位置是相对父元素左上角的偏移，
 * 始终限制在父元素内，窗口缩放后也会收回来；松手后记到本机。
 */
export function useDraggable(storageKey: string) {
  const node = useRef<HTMLElement>(null);
  const [offset, setOffset] = useState(() => readOffset(storageKey));
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ pointer: Offset; offset: Offset } | undefined>(undefined);

  const clamp = useCallback((next: Offset): Offset => {
    const element = node.current;
    const parent = element?.offsetParent as HTMLElement | null | undefined;
    if (!element || !parent) return next;
    const maxX = Math.max(0, parent.clientWidth - element.offsetWidth);
    const maxY = Math.max(0, parent.clientHeight - element.offsetHeight);
    return {
      x: Math.round(Math.min(maxX, Math.max(0, next.x))),
      y: Math.round(Math.min(maxY, Math.max(0, next.y))),
    };
  }, []);

  const save = useCallback(
    (value: Offset) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(value));
      } catch {
        // 存储不可用时只在本次生效。
      }
    },
    [storageKey],
  );

  // 首次挂载和父元素尺寸变化时把卡片收回可见范围内。
  useLayoutEffect(() => {
    const parent = node.current?.offsetParent;
    setOffset((current) => clamp(current));
    if (!parent) return;
    const observer = new ResizeObserver(() => setOffset((current) => clamp(current)));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [clamp]);

  useEffect(() => {
    if (!dragging) save(offset);
  }, [dragging, offset, save]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { pointer: { x: event.clientX, y: event.clientY }, offset };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const from = start.current;
    if (!from) return;
    setOffset(
      clamp({
        x: from.offset.x + event.clientX - from.pointer.x,
        y: from.offset.y + event.clientY - from.pointer.y,
      }),
    );
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    if (!start.current) return;
    start.current = undefined;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };
  /** 键盘也能挪：方向键每次 16 像素，Home 回到左上角。 */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const moves: Record<string, Offset> = {
      ArrowLeft: { x: -STEP, y: 0 },
      ArrowRight: { x: STEP, y: 0 },
      ArrowUp: { x: 0, y: -STEP },
      ArrowDown: { x: 0, y: STEP },
    };
    if (event.key === 'Home') {
      event.preventDefault();
      setOffset({ x: 0, y: 0 });
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setOffset((current) => clamp({ x: current.x + move.x, y: current.y + move.y }));
  };

  return {
    ref: node,
    dragging,
    style: { transform: `translate(${offset.x}px, ${offset.y}px)` },
    handle: {
      onKeyDown,
      onLostPointerCapture: onPointerUp,
      onPointerCancel: onPointerUp,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onDoubleClick: () => setOffset({ x: 0, y: 0 }),
    },
  };
}
