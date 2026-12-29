import type { Point } from './visual.ts';

export type PointerGesture = 'move' | 'click' | 'drag' | 'up' | 'down';
export type PointerMark = {
  point: Point;
  gesture: PointerGesture;
  windowId?: number;
};
export type PointerFeedback = (mark: PointerMark | 'ready', signal: AbortSignal) => void;

// Presentation is downstream of dispatch. It must never change a receipt, or
// turn a failed animation into an uncertain write that might be retried.
export function indicate(
  feedback: PointerFeedback | undefined,
  signal: AbortSignal,
  mark: PointerMark | 'ready',
) {
  if (!feedback || signal.aborted) return;
  try {
    feedback(mark, signal);
  } catch {
    // Input and the independent stop bar remain operational.
  }
}

export function gesture(action: string, lines?: number, dragged = false): PointerGesture {
  if (action === 'scroll') return lines && lines < 0 ? 'up' : 'down';
  if (action === 'click') return 'click';
  return dragged ? 'drag' : 'move';
}

export const pointerSize = { width: 124, height: 96 };

// All arguments are display-independent pixels. Keep the anchor exact even
// when the window must shift at a display edge or the desktop starts below zero.
export function pointerLayout(p: Point, b: Point & typeof pointerSize) {
  const { width, height } = pointerSize;
  const right = b.x + b.width;
  const bottom = b.y + b.height;
  const leftwards = right - p.x < width - 21;
  const below = p.y - b.y < height - 21;
  const x = Math.max(b.x, Math.min(right - width, p.x - (leftwards ? width - 21 : 21)));
  const y = Math.max(b.y, Math.min(bottom - height, p.y - (below ? 21 : height - 21)));
  return {
    x,
    y,
    anchor: { x: p.x - x, y: p.y - y },
    leftwards,
    below,
  };
}
