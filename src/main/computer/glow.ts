import {
  hexColorSchema,
  resolveAccentColor,
  type AppearanceSettings,
} from '../../shared/contracts/appearance.ts';
import type { DesktopBounds, WindowTarget, windowProbe } from './windows.ts';

export type ControlAppearance = Pick<
  AppearanceSettings,
  'colorScheme' | 'accentColorId' | 'customAccentColor'
>;
export type GlowTarget = 'desktop' | WindowTarget;
export type GlowFeedback = (signal: AbortSignal, target?: GlowTarget) => void;

export function indicateGlow(
  feedback: GlowFeedback | undefined,
  signal: AbortSignal,
  target?: GlowTarget,
) {
  if (!feedback || signal.aborted) return;
  try {
    feedback(signal, target);
  } catch {
    // A decorative overlay cannot affect an authorization or an input receipt.
  }
}

export function glowAccent(settings: ControlAppearance) {
  const { accentColorId, customAccentColor } = settings;
  if (accentColorId === 'custom' && hexColorSchema.safeParse(customAccentColor).success)
    return customAccentColor;
  return resolveAccentColor(accentColorId).primary;
}

export type FrameProbe = Pick<
  ReturnType<typeof windowProbe>,
  'foreground' | 'verify' | 'frameBounds'
>;

export function glowWindowBounds(target: WindowTarget, api: FrameProbe) {
  if (!api.foreground(target)) return;
  // Match the controller's original grant, including geometry, title and DPI.
  // Never outline a window that would fail its next operation.
  try {
    api.verify(target);
    return api.frameBounds(target.id);
  } catch {
    return;
  }
}

// Work in physical pixels until each slice belongs to a single display.
// Suppress internal edges where a window continues on the next display.
export function glowSlice(display: DesktopBounds, window: DesktopBounds) {
  const x = Math.max(window.x, display.x),
    y = Math.max(window.y, display.y);
  const right = Math.min(display.x + display.width, window.x + window.width);
  const bottom = Math.min(display.y + display.height, window.y + window.height);
  if (right <= x || bottom <= y) return;
  const edges = {
    top: y === window.y,
    right: right === window.x + window.width,
    bottom: bottom === window.y + window.height,
    left: x === window.x,
  };
  if (!Object.values(edges).some(Boolean)) return;
  return { rect: { x, y, width: right - x, height: bottom - y }, edges };
}

export type GlowEdges = NonNullable<ReturnType<typeof glowSlice>>['edges'];

// Leave the entire middle outside the native window region as well as transparent.
export function glowShape(bounds: DesktopBounds, edges: GlowEdges) {
  const { width, height } = bounds;
  const depth = Math.min(40, Math.max(1, Math.floor(Math.min(width, height) / 5)));
  const bands: DesktopBounds[] = [];
  if (edges.top) bands.push({ x: 0, y: 0, width, height: depth });
  if (edges.bottom) bands.push({ x: 0, y: height - depth, width, height: depth });
  if (edges.left) bands.push({ x: 0, y: 0, width: depth, height });
  if (edges.right) bands.push({ x: width - depth, y: 0, width: depth, height });
  return { depth, bands };
}
