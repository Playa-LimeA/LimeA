import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { ComputerImage } from '../../shared/contracts/computer-use.ts';
import type { DesktopBounds, WindowTarget } from './windows.ts';
import type { Probe } from './visual.ts';

export interface DesktopFrame {
  at: number;
  data: { id: string; text: string; image: ComputerImage };
  bounds: DesktopBounds;
  windows: WindowTarget[];
  masks: DesktopBounds[];
  foreground: number;
  focus: number;
}
export function sameWindow(a: WindowTarget | undefined, b: WindowTarget | undefined) {
  return !!a && !!b && a.id === b.id && a.start === b.start && a.pid === b.pid && a.exe === b.exe;
}
export function scaleDesktop(b: DesktopBounds) {
  if (b.width <= 0 || b.height <= 0) throw Error('桌面未就绪');
  const scale = Math.min(1, 1600 / b.width, 1200 / b.height);
  return {
    width: Math.max(1, Math.round(b.width * scale)),
    height: Math.max(1, Math.round(b.height * scale)),
  };
}
export function isMasked(frame: DesktopFrame, p: { x: number; y: number }) {
  return frame.masks.some(
    (r) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height,
  );
}
export function obscure(pixels: Buffer, b: DesktopBounds, rects: DesktopBounds[]) {
  const covered: DesktopBounds[] = [];
  const { width, height } = scaleDesktop(b);
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(((r.x - b.x) * width) / b.width) - 2);
    const y0 = Math.max(0, Math.floor(((r.y - b.y) * height) / b.height) - 2);
    const x1 = Math.min(width, Math.ceil(((r.x + r.width - b.x) * width) / b.width) + 2);
    const y1 = Math.min(height, Math.ceil(((r.y + r.height - b.y) * height) / b.height) + 2);
    if (x1 <= x0 || y1 <= y0) continue;
    covered.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    for (let y = y0; y < y1; y++) pixels.fill(36, (y * width + x0) * 3, (y * width + x1) * 3);
  }
  return covered;
}
function gdiCapture() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
  const user = koffi.load('user32.dll'),
    gdi = koffi.load('gdi32.dll');
  const get = user.func('uintptr_t GetDC(uintptr_t)'),
    release = user.func('int ReleaseDC(uintptr_t,uintptr_t)'),
    create = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)'),
    remove = gdi.func('int DeleteDC(uintptr_t)'),
    bitmap = gdi.func('uintptr_t CreateCompatibleBitmap(uintptr_t,int,int)'),
    select = gdi.func('uintptr_t SelectObject(uintptr_t,uintptr_t)'),
    free = gdi.func('int DeleteObject(uintptr_t)'),
    stretch = gdi.func(
      'int StretchBlt(uintptr_t,int,int,int,int,uintptr_t,int,int,int,int,uint32_t)',
    ),
    mode = gdi.func('int SetStretchBltMode(uintptr_t,int)'),
    data = gdi.func('int GetDIBits(uintptr_t,uintptr_t,uint32_t,uint32_t,void*,void*,uint32_t)');
  return (b: DesktopBounds) => {
    const { width, height } = scaleDesktop(b);
    const screen = get(0),
      dest = screen && create(screen),
      image = dest && bitmap(screen, width, height);
    try {
      if (!image) throw Error('无法初始化桌面采样');
      const previous = select(dest, image);
      if (!previous) throw Error('无法选择桌面位图');
      try {
        mode(dest, 4);
        if (!stretch(dest, 0, 0, width, height, screen, b.x, b.y, b.width, b.height, 0x40cc0020))
          throw Error('桌面采样失败');
      } finally {
        select(dest, previous);
      }
      const info = Buffer.alloc(40);
      info.writeUInt32LE(40);
      info.writeInt32LE(width, 4);
      info.writeInt32LE(-height, 8);
      info.writeUInt16LE(1, 12);
      info.writeUInt16LE(32, 14);
      const pixels = Buffer.alloc(width * height * 4);
      if (data(dest, image, 0, height, pixels, info, 0) !== height) throw Error('桌面采样不完整');
      // Top-down BGRX to packed RGB. The fourth byte from GetDIBits is undefined.
      for (let p = 0, i = 0; p < pixels.length; p += 4) {
        const blue = pixels[p]!,
          green = pixels[p + 1]!;
        pixels[i++] = pixels[p + 2]!;
        pixels[i++] = green;
        pixels[i++] = blue;
      }
      return pixels.subarray(0, width * height * 3);
    } finally {
      if (image) free(image);
      if (dest) remove(dest);
      if (screen) release(0, screen);
    }
  };
}

export function desktopCapture(probe: Probe) {
  const read = gdiCapture();
  return async (signal: AbortSignal, keyword?: string): Promise<DesktopFrame> => {
    signal.throwIfAborted();
    if (!probe.normalDesktop()) throw Error('系统桌面不可用');
    for (;;) {
      signal.throwIfAborted();
      const bounds = probe.desktopBounds(),
        before = probe.desktopWindows();
      const at = Date.now(),
        foreground = probe.foregroundId(),
        focus = probe.activeInput()?.focused ?? 0;
      const pixels = read(bounds);
      const { windows, masks } = probe.desktopWindows();
      if (
        !probe.normalDesktop() ||
        JSON.stringify(bounds) !== JSON.stringify(probe.desktopBounds())
      )
        throw Error('桌面发生变化');
      const covered = obscure(pixels, bounds, [...before.masks, ...masks]);
      const { width, height } = scaleDesktop(bounds);
      const raw = sharp(pixels, { raw: { width, height, channels: 3 } });
      let png = await raw.png({ compressionLevel: 3 }).toBuffer();
      if (png.length > 3000000)
        png = await raw.png({ palette: true, effort: 1, colours: 256 }).toBuffer();
      signal.throwIfAborted();
      if (!probe.normalDesktop()) throw Error('桌面不可用');
      if (foreground !== probe.foregroundId() || focus !== (probe.activeInput()?.focused ?? 0))
        continue;
      const refs: WindowTarget[] = [];
      const rows = [];
      for (const w of windows) {
        if (keyword && !w.label.toLowerCase().includes(keyword.toLowerCase())) continue;
        const ref = 'w' + refs.push(w);
        rows.push({
          ref,
          label: w.label.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200),
          active: w.id === foreground,
          minimized: !!w.minimized,
          ...(w.game ? { game: true } : {}),
        });
        if (rows.length >= 100) break;
      }
      const text = JSON.stringify({ scope: 'desktop', windows: rows });
      return {
        at,
        bounds,
        windows: refs,
        masks: covered,
        foreground,
        focus,
        data: { id: randomUUID(), text, image: { width, height, data: png.toString('base64') } },
      };
    }
  };
}
