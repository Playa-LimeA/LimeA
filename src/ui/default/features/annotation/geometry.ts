import type { AnnotationBox } from '../../../../shared/contracts/image-annotation';

export interface RatioPoint {
  x: number;
  y: number;
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

export const clampRatio = (value: number) =>
  Number.isNaN(value) ? 0 : Math.min(1, Math.max(0, value));

/** 指针位置换算成相对图片宽高的比例；图片按 fit 缩放后仍然按显示尺寸归一。 */
export function pointToRatio(
  point: { x: number; y: number },
  frame: { width: number; height: number },
): RatioPoint {
  const width = frame.width > 0 ? frame.width : 1;
  const height = frame.height > 0 ? frame.height : 1;
  return { x: round(clampRatio(point.x / width)), y: round(clampRatio(point.y / height)) };
}

/** 拖拽的两个角点归一成左上角 + 宽高；先后顺序无关，越界由 clamp 收口。 */
export function boxFromPoints(start: RatioPoint, end: RatioPoint): AnnotationBox {
  const x = Math.min(clampRatio(start.x), clampRatio(end.x));
  const y = Math.min(clampRatio(start.y), clampRatio(end.y));
  const right = Math.max(clampRatio(start.x), clampRatio(end.x));
  const bottom = Math.max(clampRatio(start.y), clampRatio(end.y));
  return { x, y, width: round(right - x), height: round(bottom - y) };
}

/** 编号取最大值 +1，删除后不回收、不重排。 */
export function nextAnnotationIndex(items: readonly { index: number }[]): number {
  return items.reduce((next, item) => Math.max(next, item.index + 1), 1);
}

/** 选中命中用：比例坐标落进框内即命中，后加的框优先。 */
export function hitTest(
  point: RatioPoint,
  items: readonly { id: string; box: AnnotationBox }[],
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    const box = item.box;
    if (
      point.x >= box.x &&
      point.x <= box.x + box.width &&
      point.y >= box.y &&
      point.y <= box.y + box.height
    )
      return item.id;
  }
  return null;
}
