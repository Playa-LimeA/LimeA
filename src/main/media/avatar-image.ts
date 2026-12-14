import { dialog, type BrowserWindow } from 'electron';
import { open } from 'node:fs/promises';
import type { Sharp } from 'sharp';
import { requireSharp } from '../../infrastructure/images/dsh/sharp';
import {
  AVATAR_IMAGE_MAX_BYTES,
  AVATAR_SOURCE_MAX_BYTES,
  type ChooseAvatarResult,
} from '../../shared/contracts/avatars';

export const toAvatarDataUrl = (png: Buffer): string =>
  `data:image/png;base64,${png.toString('base64')}`;

type AvatarImageResult =
  | Exclude<ChooseAvatarResult, { status: 'selected' }>
  | { status: 'selected'; avatarUrl: string; png: Buffer };

/** 只读取系统对话框返回的路径，且窗口刷新或销毁后丢弃迟到结果。 */
async function chooseImage<T>(
  window: BrowserWindow,
  isCurrent: () => boolean,
  read: (path: string) => Promise<T>,
): Promise<T | { status: 'canceled' }> {
  const selected = await dialog.showOpenDialog(window, {
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (!isCurrent() || selected.canceled || !selected.filePaths[0]) return { status: 'canceled' };
  const image = await read(selected.filePaths[0]);
  return isCurrent() ? image : { status: 'canceled' };
}

export const chooseAvatarImage = (window: BrowserWindow, isCurrent: () => boolean) =>
  chooseImage(window, isCurrent, readAvatarImage);

type ImageRejection = { status: 'too-large' } | { status: 'unsupported' };

/** 路径只能来自主进程原生文件选择器；有界读取并确认是 PNG、JPEG 或 WebP。 */
async function openSourceImage(
  sourcePath: string,
): Promise<{ status: 'ok'; image: Sharp } | ImageRejection> {
  try {
    const file = await open(sourcePath, 'r');
    let source: Buffer;
    try {
      const info = await file.stat();
      if (!info.isFile()) return { status: 'unsupported' };
      if (info.size > AVATAR_SOURCE_MAX_BYTES) return { status: 'too-large' };
      // 有界读取也防止文件在 stat 后变大；不把任意大小的原图读入内存。
      const buffer = Buffer.alloc(AVATAR_SOURCE_MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > AVATAR_SOURCE_MAX_BYTES) return { status: 'too-large' };
      source = buffer.subarray(0, length);
    } finally {
      await file.close();
    }
    const image = requireSharp()(source, { failOn: 'error', limitInputPixels: 32 * 1024 * 1024 });
    const metadata = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(metadata.format)) return { status: 'unsupported' };
    return { status: 'ok', image };
  } catch {
    return { status: 'unsupported' };
  }
}

/** 统一输出有尺寸和体积上限的 PNG 头像。 */
export async function readAvatarImage(sourcePath: string): Promise<AvatarImageResult> {
  try {
    const source = await openSourceImage(sourcePath);
    if (source.status !== 'ok') return source;
    const png = await source.image
      .rotate()
      .toColourspace('srgb')
      .resize({ width: 192, height: 192, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    if (png.length === 0) return { status: 'unsupported' };
    if (png.length > AVATAR_IMAGE_MAX_BYTES) return { status: 'too-large' };
    return { status: 'selected', png, avatarUrl: toAvatarDataUrl(png) };
  } catch {
    return { status: 'unsupported' };
  }
}

export const toCoverDataUrl = (webp: Buffer): string =>
  `data:image/webp;base64,${webp.toString('base64')}`;

type CoverImageResult = ImageRejection | { status: 'selected'; coverUrl: string; webp: Buffer };

/** 立绘封面按 3:4 裁满，输出 360×480 WebP，和角色卡封面同规格。 */
export async function readCoverImage(sourcePath: string): Promise<CoverImageResult> {
  try {
    const source = await openSourceImage(sourcePath);
    if (source.status !== 'ok') return source;
    const webp = await source.image
      .rotate()
      .toColourspace('srgb')
      .resize(360, 480, { fit: 'cover' })
      .webp({ quality: 82 })
      .toBuffer();
    if (webp.length === 0) return { status: 'unsupported' };
    if (webp.length > AVATAR_IMAGE_MAX_BYTES) return { status: 'too-large' };
    return { status: 'selected', webp, coverUrl: toCoverDataUrl(webp) };
  } catch {
    return { status: 'unsupported' };
  }
}

export const chooseCoverImage = (window: BrowserWindow, isCurrent: () => boolean) =>
  chooseImage(window, isCurrent, readCoverImage);
