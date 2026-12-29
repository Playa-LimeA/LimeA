import sharp from 'sharp';
import { observation, pointFor, type Snapshot } from './observation.ts';
import type { ComputerAct, ComputerImage } from '../../shared/contracts/computer-use.ts';
import type { NativeWindow } from './native.ts';
import type { WindowTarget, windowProbe } from './windows.ts';
import { sensitive } from './windows.ts';

export type Probe = ReturnType<typeof windowProbe>;
export type Point = { x: number; y: number };
export type VisualConfirm = (
  description: string,
  point: Point | undefined,
  target: WindowTarget,
  signal: AbortSignal,
  approve?: () => Promise<number>,
) => Promise<number>;
export const visualLifetime = 30000;
export async function visualFrame(
  win: NativeWindow,
  target: WindowTarget,
  probe: Pick<Probe, 'guard' | 'validateFrame'>,
  signal: AbortSignal,
): Promise<Snapshot> {
  probe.guard(target);
  // Inspect known password controls when available. A canvas need not expose any elements.
  const state = await win.read(signal).catch(() => undefined);
  signal.throwIfAborted();
  if ((!state && !target.canvas) || (state && sensitive.test(state.tree)))
    throw Error('无法排除敏感界面');
  probe.guard(target);
  const frame = await win.screenshot(signal);
  probe.validateFrame(target, frame.bounds);
  probe.guard(target);
  const snap = await observation(
    {
      tree: '',
      windowId: String(target.id),
      appHandle: '',
      snapshotId: '',
      windows: [],
      truncated: false,
    },
    frame,
  );
  snap.data.text = 'Visual mode. Window pixels. Use the latest image only. No element references.';
  return snap;
}
export function visualPlan(input: ComputerAct, snap: Pick<Snapshot, 'data' | 'bounds' | 'at'>) {
  const { image } = snap.data,
    b = snap.bounds;
  if (!image || !b || input.observationId !== snap.data.id || Date.now() - snap.at > visualLifetime)
    throw Error('画面已过期');
  if (input.action === 'pressKey' && !input.ref && input.key) {
    return {
      method: input.action,
      args: { key: input.key },
      description: '按键 ' + input.key.toUpperCase(),
      point: undefined,
    };
  }
  if (input.action !== 'click' && input.action !== 'mouseMove')
    throw Error('仅支持前台单次点击、移动或按键');
  const point = pointFor(input.x!, input.y!, image.width, image.height, b.width, b.height);
  return {
    method: input.action,
    args: point,
    description: (input.action === 'mouseMove' ? '移到' : '点击') + '标记位置',
    point: { x: point.x + b.x, y: point.y + b.y },
  };
}
async function pixels(image: ComputerImage, point?: Point) {
  const raw = sharp(Buffer.from(image.data, 'base64'));
  if (point) {
    const left = Math.max(0, point.x - 36),
      top = Math.max(0, point.y - 36);
    raw.extract({
      left,
      top,
      width: Math.min(image.width - left, 73),
      height: Math.min(image.height - top, 73),
    });
  }
  return raw.resize(48, 48, { fit: 'fill' }).removeAlpha().raw().toBuffer();
}
type Frame = Pick<Snapshot, 'data' | 'bounds'>;
export async function stillMatches(before: Frame, after: Frame, point?: Point) {
  if (
    !before.data.image ||
    !after.data.image ||
    JSON.stringify(before.bounds) !== JSON.stringify(after.bounds)
  )
    return false;
  const [a, b] = await Promise.all([
    pixels(before.data.image, point),
    pixels(after.data.image, point),
  ]);
  if (a.length !== b.length) return false;
  let changed = 0,
    total = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    total += d;
    if (d > 36) changed++;
  }
  return total / a.length < 10 && changed / a.length < 0.08;
}
