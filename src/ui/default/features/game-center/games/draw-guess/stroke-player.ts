import type { DemoStroke } from './demo-data';

/** 每秒画多少像素；短笔画最少 0.25 秒，笔画之间停 0.2 秒。 */
const SPEED = 520;
const MIN_STROKE_SECONDS = 0.25;
const GAP_SECONDS = 0.2;

interface Point {
  x: number;
  y: number;
}

interface TimedStroke {
  stroke: DemoStroke;
  points: Point[];
  closed: boolean;
  start: number;
  end: number;
  /** 每个点距离起点的累计长度。 */
  distances: number[];
  length: number;
}

export interface StrokeTimeline {
  strokes: TimedStroke[];
  duration: number;
}

function pairs(flat: readonly number[]): Point[] {
  const points: Point[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2)
    points.push({ x: flat[i] ?? 0, y: flat[i + 1] ?? 0 });
  return points;
}

function outline(stroke: DemoStroke): { points: Point[]; closed: boolean } {
  if (stroke.type === 'path') return { points: pairs(stroke.points), closed: false };
  const { x, y, w, h } = stroke;
  if (stroke.type === 'rect')
    return { points: pairs([x, y, x + w, y, x + w, y + h, x, y + h, x, y]), closed: true };
  const points: Point[] = [];
  for (let i = 0; i <= 48; i += 1) {
    const angle = -Math.PI / 2 + (Math.PI * 2 * i) / 48;
    points.push({
      x: x + w / 2 + (Math.cos(angle) * w) / 2,
      y: y + h / 2 + (Math.sin(angle) * h) / 2,
    });
  }
  return { points, closed: true };
}

export function buildTimeline(strokes: readonly DemoStroke[]): StrokeTimeline {
  let clock = 0;
  const timed = strokes.map((stroke) => {
    const { points, closed } = outline(stroke);
    let length = 0;
    let previous: Point | undefined;
    const distances = points.map((point) => {
      if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y);
      previous = point;
      return length;
    });
    const start = clock;
    const end = start + Math.max(MIN_STROKE_SECONDS, length / SPEED);
    clock = end + GAP_SECONDS;
    return { stroke, points, closed, start, end, distances, length };
  });
  return { strokes: timed, duration: Math.max(0, clock - GAP_SECONDS) };
}

/**
 * 按播放进度画出时间线，返回笔尖位置（坐标基于 800 × 600），已经画完时返回 undefined。
 * 每帧整张重画，笔画数量很少，开销可以忽略。
 */
export function drawTimeline(
  context: CanvasRenderingContext2D,
  timeline: StrokeTimeline,
  seconds: number,
): Point | undefined {
  let pen: Point | undefined;
  for (const item of timeline.strokes) {
    if (seconds <= item.start) break;
    const progress = Math.min(1, (seconds - item.start) / (item.end - item.start));
    const visible = item.length * progress;
    context.beginPath();
    let tip: Point | undefined;
    item.points.forEach((point, i) => {
      const walked = item.distances[i] ?? 0;
      if (!tip) {
        context.moveTo(point.x, point.y);
        tip = point;
        return;
      }
      if (walked > visible && tip && (item.distances[i - 1] ?? 0) >= visible) return;
      if (walked <= visible) {
        context.lineTo(point.x, point.y);
        tip = point;
        return;
      }
      const from = item.distances[i - 1] ?? 0;
      const part = walked > from ? (visible - from) / (walked - from) : 0;
      tip = { x: tip.x + (point.x - tip.x) * part, y: tip.y + (point.y - tip.y) * part };
      context.lineTo(tip.x, tip.y);
    });
    if (progress >= 1 && item.stroke.fill) {
      if (item.closed) context.closePath();
      context.fillStyle = item.stroke.fill;
      context.fill();
    }
    context.strokeStyle = item.stroke.color;
    context.lineWidth = item.stroke.size;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.stroke();
    if (progress < 1) pen = tip;
  }
  return pen;
}

export function clearPaper(context: CanvasRenderingContext2D) {
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 800, 600);
}

/** 结算页画廊用的静态图。 */
export function renderStrokesToDataUrl(strokes: readonly DemoStroke[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  const context = canvas.getContext('2d');
  if (!context) return '';
  clearPaper(context);
  const timeline = buildTimeline(strokes);
  drawTimeline(context, timeline, timeline.duration + 1);
  return canvas.toDataURL('image/png');
}
