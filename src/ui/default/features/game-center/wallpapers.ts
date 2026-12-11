/**
 * 游戏中心墙纸：内置墙纸每张有浅色和深色两版，随应用主题切换，画面在 wallpapers.css 中绘制；
 * 用户照片保存在本窗口的 IndexedDB（见 custom-wallpapers.ts），选择记作 `custom:<标识>`。
 */

export type WallpaperId = 'lime' | 'dusk' | 'tide' | 'mist' | 'ember' | 'graphite';
export type CustomWallpaperChoice = `custom:${string}`;
export type WallpaperChoice = WallpaperId | CustomWallpaperChoice;

/** 照片上的文字颜色：亮照片用深色字，暗照片用浅色字。 */
export type WallpaperInk = 'light' | 'dark';

export interface Wallpaper {
  id: WallpaperId;
  nameKey: `gameCenter.wallpapers.${WallpaperId}`;
}

export const WALLPAPERS: readonly Wallpaper[] = (
  ['lime', 'dusk', 'tide', 'mist', 'ember', 'graphite'] as const
).map((id) => ({ id, nameKey: `gameCenter.wallpapers.${id}` }));

export const DEFAULT_WALLPAPER: WallpaperId = 'lime';

const STORAGE_KEY = 'limea.gameCenter.wallpaper';
const CUSTOM_PREFIX = 'custom:';

export function isBuiltinWallpaper(value: unknown): value is WallpaperId {
  return WALLPAPERS.some((wallpaper) => wallpaper.id === value);
}

export function customChoice(id: string): CustomWallpaperChoice {
  return `${CUSTOM_PREFIX}${id}`;
}

export function customIdOf(choice: WallpaperChoice): string | undefined {
  return choice.startsWith(CUSTOM_PREFIX) ? choice.slice(CUSTOM_PREFIX.length) : undefined;
}

export function parseWallpaperChoice(value: unknown): WallpaperChoice {
  if (isBuiltinWallpaper(value)) return value;
  if (typeof value === 'string' && value.startsWith(CUSTOM_PREFIX) && value.length > 7)
    return value as CustomWallpaperChoice;
  return DEFAULT_WALLPAPER;
}

export function readWallpaper(): WallpaperChoice {
  try {
    return parseWallpaperChoice(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_WALLPAPER;
  }
}

export function saveWallpaper(choice: WallpaperChoice): void {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // 存储不可用时只影响下次打开，本次仍然生效。
  }
}

/** 按比例缩到给定范围以内，不放大、不裁切；墙纸在窗口里按 cover 铺满。 */
export function fitWithin(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** sRGB 像素的平均相对亮度，取值 0 到 1。 */
export function averageLuminance(pixels: Uint8ClampedArray): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  let total = 0;
  let count = 0;
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const alpha = pixels[index + 3]! / 255;
    if (alpha === 0) continue;
    total +=
      0.2126 * channel(pixels[index]!) +
      0.7152 * channel(pixels[index + 1]!) +
      0.0722 * channel(pixels[index + 2]!);
    count++;
  }
  return count === 0 ? 0 : total / count;
}

/** 平均亮度超过门槛时白字不够清楚，改用深色字。 */
export function inkForLuminance(luminance: number): WallpaperInk {
  return luminance > 0.4 ? 'dark' : 'light';
}
