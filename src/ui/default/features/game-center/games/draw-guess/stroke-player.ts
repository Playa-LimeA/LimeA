import type { CanvasShape } from '@limea/plugin-api/canvas';
import type { DrawingSegment } from '../../../../../../shared/games/draw-guess/view';

/**
 * 按后台给的时间线把画作画到 800 × 600 的画布上。每帧整张重画：
 * 画面只依赖已保存的笔画和当前秒数，关窗重开或卡顿后都能回到同一画面。
 */

interface Point {
  x: number;
  y: number;
}

interface Outline {
  points: Point[];
  distances: number[];
  length: number;
  closed: boolean;
}

const FILL_FADE_SECONDS = 0.3;
const outlines = new WeakMap<CanvasShape, Outline>();

function outlineOf(shape: Exclude<CanvasShape, { kind: 'fill' }>): Outline {
  const cached = outlines.get(shape);
  if (cached) return cached;
  const points: Point[] = [];
  let closed = true;
  if (shape.kind === 'line') {
    closed = false;
    for (let i = 0; i + 1 < shape.points.length; i += 2)
      points.push({ x: shape.points[i]!, y: shape.points[i + 1]! });
  } else if (shape.kind === 'rectangle') {
    const { x, y, width: w, height: h } = shape;
    points.push({ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y });
  } else {
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    for (let i = 0; i <= 48; i += 1) {
      const angle = -Math.PI / 2 + (Math.PI * 2 * i) / 48;
      points.push({
        x: cx + (Math.cos(angle) * shape.width) / 2,
        y: cy + (Math.sin(angle) * shape.height) / 2,
      });
    }
  }
  let length = 0;
  const distances = points.map((point, index) => {
    const previous = points[index - 1];
    if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y);
    return length;
  });
  const outline = { points, distances, length, closed };
  outlines.set(shape, outline);
  return outline;
}

function drawFill(
  context: CanvasRenderingContext2D,
  shape: Extract<CanvasShape, { kind: 'fill' }>,
) {
  context.fillStyle = shape.color;
  for (let i = 0; i + 2 < shape.spans.length; i += 3)
    context.fillRect(
      shape.spans[i + 1]!,
      shape.spans[i]!,
      shape.spans[i + 2]! - shape.spans[i + 1]! + 1,
      1,
    );
}

/** 画出一笔的前 progress 部分，返回笔尖位置。 */
function drawVector(
  context: CanvasRenderingContext2D,
  shape: Exclude<CanvasShape, { kind: 'fill' }>,
  progress: number,
  fillAlpha: number,
): Point | undefined {
  const outline = outlineOf(shape);
  const visible = outline.length * progress;
  const first = outline.points[0];
  if (!first) return undefined;
  context.beginPath();
  context.moveTo(first.x, first.y);
  let tip: Point = first;
  for (let i = 1; i < outline.points.length; i += 1) {
    const point = outline.points[i]!;
    const walked = outline.distances[i]!;
    if (walked <= visible) {
      context.lineTo(point.x, point.y);
      tip = point;
      continue;
    }
    const from = outline.distances[i - 1]!;
    const part = walked > from ? (visible - from) / (walked - from) : 0;
    tip = { x: tip.x + (point.x - tip.x) * part, y: tip.y + (point.y - tip.y) * part };
    context.lineTo(tip.x, tip.y);
    break;
  }
  if (progress >= 1 && fillAlpha > 0 && shape.fill !== 'transparent') {
    if (outline.closed) context.closePath();
    context.globalAlpha = fillAlpha;
    context.fillStyle = shape.fill;
    context.fill();
    context.globalAlpha = 1;
  }
  context.strokeStyle = shape.color;
  context.lineWidth = shape.strokeWidth;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke();
  return progress < 1 ? tip : undefined;
}

export function clearPaper(context: CanvasRenderingContext2D) {
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 800, 600);
}

/**
 * 把各段画到 seconds（相对于作画开始）这一刻。seconds 为 Infinity 时画完整幅。
 * 返回正在画的那一笔的笔尖位置。
 */
export function drawSegments(
  context: CanvasRenderingContext2D,
  segments: readonly DrawingSegment[],
  seconds: number,
): Point | undefined {
  clearPaper(context);
  let pen: Point | undefined;
  for (const segment of segments) {
    const local = seconds - segment.startAt;
    if (local <= 0) continue;
    segment.shapes.forEach((shape, index) => {
      const timing = segment.timings[index] ?? { start: 0, end: 0 };
      if (local <= timing.start && timing.end > 0) return;
      const span = timing.end - timing.start;
      const progress = span > 0 ? Math.min(1, (local - timing.start) / span) : 1;
      if (shape.kind === 'fill') {
        drawFill(context, shape);
        return;
      }
      const fillAlpha = Math.min(1, Math.max(0, (local - timing.end) / FILL_FADE_SECONDS));
      const tip = drawVector(context, shape, progress, span > 0 ? fillAlpha : 1);
      if (tip) pen = tip;
    });
  }
  return pen;
}

export function renderSegmentsToDataUrl(segments: readonly DrawingSegment[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  const context = canvas.getContext('2d');
  if (!context) return '';
  drawSegments(context, segments, Infinity);
  return canvas.toDataURL('image/png');
}

/** 把 800 × 600 的画面缩成看图用的 512 × 384 PNG。 */
export async function toSnapshot(source: HTMLCanvasElement | string): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 384;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas-unavailable');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 512, 384);
  if (typeof source === 'string') {
    const image = new Image();
    image.src = source;
    await image.decode();
    context.drawImage(image, 0, 0, 512, 384);
  } else context.drawImage(source, 0, 0, 512, 384);
  return canvas.toDataURL('image/png');
}
