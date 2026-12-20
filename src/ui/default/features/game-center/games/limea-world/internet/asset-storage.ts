import { createStore, get, update } from 'idb-keyval';
import { z } from 'zod';
import { postAssetIds } from '../../../../../../../shared/games/limea-world/post-assets';
import { sanitizePostSvg } from '../../../../../../../shared/games/limea-world/post-svg';
import { fitWithin } from '../../../wallpapers';
import { imagePreviewUrl } from '../../../../../components/image-preview-url';

// 与壁纸分库，避免已经初始化的 IndexedDB 缺少新对象仓库。只存图片副本或稳定资源编号。
const store = createStore('limea-world-assets', 'library');
const key = 'pictures';
const nameLimit = 48;
const picture = z.union([
  z.object({ assetId: z.enum(postAssetIds) }),
  z.object({ svg: z.string().refine((value) => !!sanitizePostSvg(value)) }),
  z.object({ blob: z.instanceof(Blob).refine((blob) => blob.type === 'image/webp') }),
]);
const entries = z
  .array(
    z.object({
      id: z.string().uuid(),
      name: z.string().min(1).max(nameLimit),
      trash: z.boolean(),
      picture,
    }),
  )
  .default([]);
export type StoredAsset = z.infer<typeof entries>[number];
type NewAsset = Pick<StoredAsset, 'name' | 'picture'>;

export async function readAssets() {
  return entries.parse(await get<unknown>(key, store));
}

type Change =
  | { kind: 'add'; items: NewAsset[] }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'trash' | 'restore'; id: string };

function freeName(list: StoredAsset[], original: string) {
  const base = original.trim() || '图片';
  let suffix = '';
  for (let i = 2; ; i++) {
    const candidate =
      base
        .slice(0, nameLimit - suffix.length)
        .replace(/\p{Cs}$/u, '')
        .trimEnd() + suffix;
    if (!list.some((item) => !item.trash && item.name === candidate)) return candidate;
    suffix = ' (' + i + ')';
  }
}

function apply(list: StoredAsset[], change: Change) {
  if (change.kind === 'add') {
    const added: StoredAsset[] = [];
    for (const { name, picture } of change.items) {
      added.push({
        id: crypto.randomUUID(),
        name: freeName([...list, ...added], name),
        trash: false,
        picture,
      });
    }
    // 保留同批文件的顺序，新图排在最前面。
    list.unshift(...added);
  } else {
    const entry = list.find((x) => x.id === change.id);
    if (!entry || entry.trash !== (change.kind === 'restore')) throw new Error('storage');
    if (change.kind === 'rename') {
      const name = change.name.trim();
      if (!name || name.length > nameLimit || /[\p{Cc}\p{Cs}]/u.test(name)) throw new Error('name');
      if (list.some((item) => !item.trash && item.id !== entry.id && item.name === name))
        throw new Error('duplicate');
      entry.name = name;
    } else {
      if (change.kind === 'restore') entry.name = freeName(list, entry.name);
      entry.trash = change.kind === 'trash';
    }
  }
  if (list.filter((item) => !item.trash).length > 100) throw new Error('limit');
  return list;
}

// 事务内基于最新版本检查重名与容量。整个批次提交后才更新界面，改名、回收不更换编号。
export async function writeAssets(change: Change) {
  let next: StoredAsset[] = [];
  await update<unknown>(
    key,
    (stored) => {
      next = apply(entries.parse(stored), change);
      return next;
    },
    store,
  );
  return next;
}

async function convert(file: File): Promise<NewAsset> {
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('invalid');
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  const valid =
    (file.type === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/jpeg' && header.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/webp' && header.startsWith('RIFF') && header.slice(8) === 'WEBP');
  if (!valid) throw new Error('invalid');
  // 先读取原始尺寸，再解码和绘制。压缩文件很小时也可能包含数亿个像素。
  const image = new Image();
  const url = await imagePreviewUrl(new Uint8Array(await file.arrayBuffer()), file.type);
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('invalid'));
    image.src = url;
  });
  try {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 64_000_000) throw new Error('invalid');
    await image.decode();
    const size = fitWithin(width, height, 1920, 1920);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('invalid');
    context.drawImage(image, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 0.88),
    );
    if (!blob || blob.type !== 'image/webp') throw new Error('invalid');
    return {
      name: file.name.replace(/\.[^.]+$/, '').replace(/[\p{Cc}\p{Cs}]/gu, ''),
      picture: { blob },
    };
  } finally {
    image.removeAttribute('src');
  }
}

export async function prepareUploads(files: File[]) {
  if (!files.length || files.length > 12) throw new Error('limit');
  const items: NewAsset[] = [];
  // 顺序解码，限制同一时刻展开的原图数量。
  try {
    for (const file of files) items.push(await convert(file));
  } catch {
    throw new Error('invalid');
  }
  return items;
}
