import { useCallback, useEffect, useState } from 'react';
import {
  addCustomWallpaper,
  prepareCustomWallpaper,
  readCustomWallpapers,
  removeCustomWallpaper,
  type CustomWallpaper,
} from './custom-wallpapers';
import {
  customChoice,
  customIdOf,
  DEFAULT_WALLPAPER,
  readWallpaper,
  saveWallpaper,
  type WallpaperChoice,
  type WallpaperId,
} from './wallpapers';

export type ActiveWallpaper =
  | { kind: 'builtin'; id: WallpaperId }
  | { kind: 'photo'; photo: CustomWallpaper }
  /** 选中的是照片但照片还在读取，先显示中性底色，避免闪一下内置墙纸。 */
  | { kind: 'pending' };

export interface WallpaperState {
  choice: WallpaperChoice;
  active: ActiveWallpaper;
  photos: CustomWallpaper[];
  photosStatus: 'loading' | 'ready' | 'error';
  select: (choice: WallpaperChoice) => void;
  /** 处理并保存照片后立即选用；失败时抛出 CustomWallpaperError。 */
  addPhoto: (file: File) => Promise<void>;
  removePhoto: (id: string) => Promise<void>;
}

/** 墙纸选择与照片列表；选择存在 localStorage，照片存在 IndexedDB。 */
export function useWallpaper(): WallpaperState {
  const [choice, setChoice] = useState<WallpaperChoice>(readWallpaper);
  const [photos, setPhotos] = useState<CustomWallpaper[]>([]);
  const [photosStatus, setPhotosStatus] = useState<WallpaperState['photosStatus']>('loading');

  const select = useCallback((next: WallpaperChoice) => {
    setChoice(next);
    saveWallpaper(next);
  }, []);

  useEffect(() => {
    let current = true;
    readCustomWallpapers()
      .then((list) => {
        if (!current) return;
        setPhotos(list);
        setPhotosStatus('ready');
      })
      .catch(() => {
        if (current) setPhotosStatus('error');
      });
    return () => {
      current = false;
    };
  }, []);

  // 选中的照片已被删除或读不到时，回到默认墙纸。
  const selectedPhotoId = customIdOf(choice);
  const selectedPhoto = selectedPhotoId
    ? photos.find((photo) => photo.id === selectedPhotoId)
    : undefined;
  useEffect(() => {
    if (!selectedPhotoId || photosStatus === 'loading' || selectedPhoto) return;
    select(DEFAULT_WALLPAPER);
  }, [photosStatus, select, selectedPhoto, selectedPhotoId]);

  const addPhoto = useCallback(
    async (file: File) => {
      const entry = await prepareCustomWallpaper(file);
      setPhotos(await addCustomWallpaper(entry));
      select(customChoice(entry.id));
    },
    [select],
  );

  const removePhoto = useCallback(
    async (id: string) => {
      setPhotos(await removeCustomWallpaper(id));
      if (customIdOf(choice) === id) select(DEFAULT_WALLPAPER);
    },
    [choice, select],
  );

  const active: ActiveWallpaper = !selectedPhotoId
    ? { kind: 'builtin', id: choice as WallpaperId }
    : selectedPhoto
      ? { kind: 'photo', photo: selectedPhoto }
      : photosStatus === 'loading'
        ? { kind: 'pending' }
        : { kind: 'builtin', id: DEFAULT_WALLPAPER };

  return { choice, active, photos, photosStatus, select, addPhoto, removePhoto };
}
