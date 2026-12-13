import { createStore, get, update } from 'idb-keyval';
import { z } from 'zod';
import { averageLuminance, fitWithin, inkForLuminance } from './wallpapers';

/** 用户照片墙纸：在本窗口压成 WebP 后存入 IndexedDB，不经过主进程，不保留原文件路径。 */

export const CUSTOM_WALLPAPER_LIMIT = 12;
export const CUSTOM_WALLPAPER_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const CUSTOM_WALLPAPER_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

const MAX_WIDTH = 2560;
const MAX_HEIGHT = 1600;
const SAMPLE_SIZE = 24;
const STORE_KEY = 'custom';

const store = createStore('limea-game-center', 'wallpapers');

const entrySchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(120),
  image: z
    .string()
    .max(6 * 1024 * 1024)
    .startsWith('data:image/webp;base64,'),
  ink: z.enum(['light', 'dark']),
});
const listSchema = z.array(entrySchema).max(CUSTOM_WALLPAPER_LIMIT);

export type CustomWallpaper = z.infer<typeof entrySchema>;

export type CustomWallpaperErrorCode = 'invalid' | 'limit' | 'save';

export class CustomWallpaperError extends Error {
  readonly code: CustomWallpaperErrorCode;
  constructor(code: CustomWallpaperErrorCode) {
    super(code);
    this.code = code;
  }
}

export async function readCustomWallpapers(): Promise<CustomWallpaper[]> {
  const stored = await get<unknown>(STORE_KEY, store);
  return stored === undefined ? [] : listSchema.parse(stored);
}

/** 读入本地图片，缩到 2560×1600 以内并按平均亮度决定文字颜色。 */
export async function prepareCustomWallpaper(file: File): Promise<CustomWallpaper> {
  if (
    file.size > CUSTOM_WALLPAPER_MAX_FILE_BYTES ||
    !(CUSTOM_WALLPAPER_TYPES as readonly string[]).includes(file.type)
  )
    throw new CustomWallpaperError('invalid');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new CustomWallpaperError('invalid');
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, MAX_WIDTH, MAX_HEIGHT);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new CustomWallpaperError('invalid');
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const image = canvas.toDataURL('image/webp', 0.86);

    const sample = document.createElement('canvas');
    sample.width = SAMPLE_SIZE;
    sample.height = SAMPLE_SIZE;
    const sampleContext = sample.getContext('2d', { willReadFrequently: true });
    if (!sampleContext) throw new CustomWallpaperError('invalid');
    sampleContext.drawImage(bitmap, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const luminance = averageLuminance(
      sampleContext.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data,
    );

    const parsed = entrySchema.safeParse({
      id: crypto.randomUUID(),
      name: file.name.replace(/\.[^.]+$/, '').slice(0, 120),
      image,
      ink: inkForLuminance(luminance),
    });
    if (!parsed.success) throw new CustomWallpaperError('invalid');
    return parsed.data;
  } finally {
    bitmap.close();
  }
}

export async function addCustomWallpaper(entry: CustomWallpaper): Promise<CustomWallpaper[]> {
  let next: CustomWallpaper[] = [];
  try {
    await update<unknown>(
      STORE_KEY,
      (stored) => {
        const list = stored === undefined ? [] : listSchema.parse(stored);
        if (list.length >= CUSTOM_WALLPAPER_LIMIT) throw new CustomWallpaperError('limit');
        next = [...list, entry];
        return next;
      },
      store,
    );
  } catch (error) {
    throw error instanceof CustomWallpaperError ? error : new CustomWallpaperError('save');
  }
  return next;
}

export async function removeCustomWallpaper(id: string): Promise<CustomWallpaper[]> {
  let next: CustomWallpaper[] = [];
  try {
    await update<unknown>(
      STORE_KEY,
      (stored) => {
        const list = stored === undefined ? [] : listSchema.parse(stored);
        next = list.filter((entry) => entry.id !== id);
        return next;
      },
      store,
    );
  } catch {
    throw new CustomWallpaperError('save');
  }
  return next;
}
