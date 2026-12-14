import type { CanvasVectorShape } from '@limea/plugin-api/canvas';
import { ROUND_SECONDS } from '../../../shared/games/draw-guess/scoring.ts';
import type { StrokeTiming } from '../../../shared/games/draw-guess/view.ts';
import { randomBetween, type RngState } from '../kernel/rng.ts';

/** 首次作画总时长 25 到 55 秒，补笔 4 到 12 秒；笔间停顿 0.2 到 0.8 秒。 */
export const FIRST_DURATION = { min: 25, max: 55 } as const;
export const EXTRA_DURATION = { min: 4, max: 12 } as const;

/** 短局（< 90 秒）按比例收紧首次作画时长，留出猜题与补笔空间；90 秒及以上保持原区间。 */
export function firstDurationFor(roundSeconds: number): { min: number; max: number } {
  if (roundSeconds >= ROUND_SECONDS) return FIRST_DURATION;
  const scale = roundSeconds / ROUND_SECONDS;
  return {
    min: Math.max(12, Math.round(FIRST_DURATION.min * scale)),
    max: Math.max(24, Math.round(FIRST_DURATION.max * scale)),
  };
}
const PAUSE = { min: 0.2, max: 0.8 } as const;
/** 每秒画多少像素，用来按长度估算自然时长，再压进上面的区间。 */
const NATURAL_SPEED = 260;

export function strokeLength(shape: CanvasVectorShape): number {
  if (shape.kind === 'line') {
    let length = 0;
    for (let i = 2; i + 1 < shape.points.length; i += 2)
      length += Math.hypot(
        shape.points[i]! - shape.points[i - 2]!,
        shape.points[i + 1]! - shape.points[i - 1]!,
      );
    return length;
  }
  if (shape.kind === 'rectangle') return 2 * (shape.width + shape.height);
  const a = shape.width / 2;
  const b = shape.height / 2;
  // Ramanujan 椭圆周长近似。
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

/**
 * 把笔画排成时间线，时间相对于这一段的开始。笔画时长与长度成正比，
 * 停顿由随机数决定，再整体缩放到目标区间里。
 */
export function buildTimeline(
  shapes: readonly CanvasVectorShape[],
  range: { min: number; max: number },
  rng: RngState,
): { timings: StrokeTiming[]; duration: number } {
  const lengths = shapes.map((shape) => Math.max(8, strokeLength(shape)));
  const pauses = shapes.map((_, index) =>
    index === 0 ? 0 : randomBetween(rng, PAUSE.min, PAUSE.max),
  );
  const drawing = lengths.reduce((sum, length) => sum + length / NATURAL_SPEED, 0);
  const resting = pauses.reduce((sum, pause) => sum + pause, 0);
  const natural = drawing + resting;
  const target = Math.min(range.max, Math.max(range.min, natural));
  const scale = natural > 0 ? target / natural : 1;
  let clock = 0;
  const timings = shapes.map((shape, index) => {
    clock += pauses[index]! * scale;
    const start = clock;
    clock += (lengths[index]! / NATURAL_SPEED) * scale;
    return { id: shape.id, start: round(start), end: round(clock) };
  });
  return { timings, duration: round(clock) };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
