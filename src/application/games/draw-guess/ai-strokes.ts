import { z } from 'zod';
import type { CanvasDocument, CanvasVectorShape } from '@limea/plugin-api/canvas';
import { canvasDocumentSchema } from '../../../shared/canvas.ts';

/** 模型输出的精简笔画结构（设计文档 5.1），与画布文档分开定义，转换后再按画布结构校验。 */
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const size = z.number().finite().min(1).max(24);
const x = z.number().finite().min(0).max(800);
const y = z.number().finite().min(0).max(600);
const side = z.number().finite().min(4);

const pathStroke = z.object({
  type: z.literal('path'),
  points: z
    .array(z.number().finite())
    .min(4)
    .max(400)
    .refine((points) => points.length % 2 === 0, '点的坐标必须成对')
    .refine(
      (points) =>
        points.every((value, index) => value >= 0 && value <= (index % 2 === 0 ? 800 : 600)),
      '坐标超出 800 × 600 画布',
    ),
  color,
  size,
});

const boxStroke = z
  .object({
    type: z.enum(['ellipse', 'rect']),
    x,
    y,
    w: side,
    h: side,
    color,
    size,
    fill: color.optional(),
  })
  .refine((box) => box.x + box.w <= 800 && box.y + box.h <= 600, '形状超出 800 × 600 画布');

export const aiStrokeSchema = z.union([pathStroke, boxStroke]);
export type AiStroke = z.infer<typeof aiStrokeSchema>;

export const MAX_FIRST_STROKES = 60;
export const MAX_EXTRA_STROKES = 15;

export function aiStrokesSchema(max: number) {
  return z.array(aiStrokeSchema).min(1).max(max);
}

/**
 * 把模型给的笔画转换成画布形状。idPrefix 让补笔的 id 与首次作画不冲突。
 * 返回值已按画布文档结构校验；不合格时抛出错误。
 */
export function toCanvasShapes(
  strokes: readonly AiStroke[],
  idPrefix: string,
): CanvasVectorShape[] {
  const shapes = strokes.map((stroke, index): CanvasVectorShape => {
    const id = `${idPrefix}-${index}`;
    if (stroke.type === 'path') {
      const xs = stroke.points.filter((_, i) => i % 2 === 0);
      const ys = stroke.points.filter((_, i) => i % 2 === 1);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      return {
        id,
        kind: 'line',
        x: left,
        y: top,
        width: Math.max(...xs) - left,
        height: Math.max(...ys) - top,
        points: [...stroke.points],
        color: stroke.color.toLowerCase(),
        fill: 'transparent',
        strokeWidth: stroke.size,
      };
    }
    return {
      id,
      kind: stroke.type === 'rect' ? 'rectangle' : 'ellipse',
      x: stroke.x,
      y: stroke.y,
      width: stroke.w,
      height: stroke.h,
      points: [],
      color: stroke.color.toLowerCase(),
      fill: stroke.fill?.toLowerCase() ?? 'transparent',
      strokeWidth: stroke.size,
    };
  });
  canvasDocumentSchema.parse({ version: 1, shapes } satisfies CanvasDocument);
  return shapes;
}

const DEFAULT_INK = '#2b2722';
const MAX_PATH_POINTS = 200;

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined;
}

function clamp(value: number, max: number): number {
  return Math.round(Math.min(max, Math.max(0, value)) * 10) / 10;
}

function colorOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) return `#${[...text.slice(1)].map((c) => c + c).join('')}`;
  return undefined;
}

/** 折线点可能是平铺数组、[[x,y]] 或 [{x,y}]，统一成平铺并限制点数。 */
function flatPoints(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const flat: number[] = [];
  for (const item of value) {
    if (Array.isArray(item)) {
      const x = num(item[0]);
      const y = num(item[1]);
      if (x !== undefined && y !== undefined) flat.push(x, y);
    } else if (item && typeof item === 'object') {
      const x = num((item as { x?: unknown }).x);
      const y = num((item as { y?: unknown }).y);
      if (x !== undefined && y !== undefined) flat.push(x, y);
    } else {
      const n = num(item);
      if (n !== undefined) flat.push(n);
    }
  }
  if (flat.length % 2 === 1) flat.pop();
  const pairs = flat.length / 2;
  if (pairs <= MAX_PATH_POINTS) return flat.map((v, i) => clamp(v, i % 2 === 0 ? 800 : 600));
  // 点太多时均匀抽样，保留首尾。
  const result: number[] = [];
  for (let k = 0; k < MAX_PATH_POINTS; k += 1) {
    const index = Math.round((k * (pairs - 1)) / (MAX_PATH_POINTS - 1));
    result.push(clamp(flat[index * 2]!, 800), clamp(flat[index * 2 + 1]!, 600));
  }
  return result;
}

const TYPE_ALIASES: Record<string, AiStroke['type']> = {
  path: 'path',
  line: 'path',
  polyline: 'path',
  stroke: 'path',
  curve: 'path',
  ellipse: 'ellipse',
  circle: 'ellipse',
  oval: 'ellipse',
  rect: 'rect',
  rectangle: 'rect',
  box: 'rect',
};

/**
 * 宽松清洗模型给的笔画：坐标裁进画布，颜色和线宽给默认值，点过多时抽样，
 * 救不回来的单笔丢弃，超出上限的笔画截断。只有一笔都不剩时才算失败。
 */
export function sanitizeStrokes(value: unknown, max: number): AiStroke[] {
  if (!Array.isArray(value)) return [];
  const strokes: AiStroke[] = [];
  for (const raw of value) {
    if (strokes.length >= max) break;
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const type = TYPE_ALIASES[String(item.type ?? '').toLowerCase()];
    const color = colorOf(item.color) ?? DEFAULT_INK;
    const size = Math.min(24, Math.max(1, num(item.size ?? item.width ?? item.strokeWidth) ?? 4));
    if (type === 'path') {
      const points = flatPoints(item.points);
      if (points.length < 4) continue;
      strokes.push({ type, points, color, size });
      continue;
    }
    if (type === 'ellipse' || type === 'rect') {
      let x = num(item.x);
      let y = num(item.y);
      let w = num(item.w ?? item.width);
      let h = num(item.h ?? item.height);
      const r = num(item.r ?? item.radius);
      // 圆可能以圆心和半径给出。
      if (
        (w === undefined || h === undefined) &&
        r !== undefined &&
        x !== undefined &&
        y !== undefined
      ) {
        x -= r;
        y -= r;
        w = h = r * 2;
      }
      if (x === undefined || y === undefined || w === undefined || h === undefined) continue;
      const left = clamp(Math.min(x, x + w), 796);
      const top = clamp(Math.min(y, y + h), 596);
      const width = Math.max(4, Math.min(800 - left, Math.abs(w)));
      const height = Math.max(4, Math.min(600 - top, Math.abs(h)));
      const fill = colorOf(item.fill);
      strokes.push({
        type,
        x: left,
        y: top,
        w: Math.round(width * 10) / 10,
        h: Math.round(height * 10) / 10,
        color,
        size,
        ...(fill ? { fill } : {}),
      });
    }
  }
  return strokes.filter((stroke) => aiStrokeSchema.safeParse(stroke).success);
}
