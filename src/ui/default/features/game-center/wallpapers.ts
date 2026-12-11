/** 游戏中心壁纸：每张都有浅色和深色两版，随应用主题切换；画面在 wallpapers.css 中绘制。 */

export type WallpaperId = 'lime' | 'dusk' | 'tide' | 'mist' | 'ember' | 'graphite';

export interface Wallpaper {
  id: WallpaperId;
  nameKey: `gameCenter.wallpapers.${WallpaperId}`;
}

export const WALLPAPERS: readonly Wallpaper[] = (
  ['lime', 'dusk', 'tide', 'mist', 'ember', 'graphite'] as const
).map((id) => ({ id, nameKey: `gameCenter.wallpapers.${id}` }));

export const DEFAULT_WALLPAPER: WallpaperId = 'lime';

const STORAGE_KEY = 'limea.gameCenter.wallpaper';

function isWallpaperId(value: unknown): value is WallpaperId {
  return WALLPAPERS.some((wallpaper) => wallpaper.id === value);
}

export function readWallpaper(): WallpaperId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isWallpaperId(stored) ? stored : DEFAULT_WALLPAPER;
  } catch {
    return DEFAULT_WALLPAPER;
  }
}

export function saveWallpaper(id: WallpaperId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // 存储不可用时只影响下次打开，本次仍然生效。
  }
}
