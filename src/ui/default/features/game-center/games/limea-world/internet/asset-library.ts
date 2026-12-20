import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  postAssetIds,
  postAssets,
} from '../../../../../../../shared/games/limea-world/post-assets';
import type { World } from '../../../../../../../shared/games/limea-world/world';
import { imagePreviewUrl } from '../../../../../components/image-preview-url';
import { prepareUploads, readAssets, writeAssets, type StoredAsset } from './asset-storage';
import { postImage, unavailable } from './post-image';

export type AssetItem = {
  id: string;
  name: string;
  image: string | Blob;
  source: 'mine' | 'starter' | 'generated' | 'trash';
  prompt?: string;
};

export type AssetLibrary = {
  items: AssetItem[];
  loading: boolean;
  failed: boolean;
  busy: boolean;
  reload: () => void;
  upload: (files: File[]) => Promise<void>;
  save: (item: AssetItem) => Promise<AssetItem>;
  rename: (id: string, name: string) => Promise<void>;
  trash: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
};

const starter = postAssetIds.map((id): AssetItem => ({
  id,
  source: 'starter',
  name: postAssets[id][0],
  prompt: postAssets[id][1],
  image: postImage({ assetId: id })!,
}));

export async function assetUrl(image: AssetItem['image']): Promise<string> {
  if (typeof image === 'string') return image;
  // 在现有内容安全策略下，游戏中心与虚拟电脑均使用内嵌图片。
  return imagePreviewUrl(new Uint8Array(await image.arrayBuffer()), 'image/webp');
}

function display(entry: StoredAsset): AssetItem {
  const { id, name, picture } = entry;
  return {
    id,
    name,
    image: 'blob' in picture ? picture.blob : postImage(picture)!,
    source: entry.trash ? 'trash' : 'mine',
    ...('assetId' in picture ? { prompt: postAssets[picture.assetId][1] } : {}),
  };
}

export function useAssetLibrary(posts: World['posts'] | undefined) {
  const [personal, setPersonal] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const reload = useCallback(() => {
    const token = ++version.current;
    setLoading(true);
    setFailed(false);
    void readAssets()
      .then((entries) => {
        if (token === version.current) setPersonal(entries.map(display));
      })
      .catch(() => {
        if (token === version.current) setFailed(true);
      })
      .finally(() => {
        if (token === version.current) setLoading(false);
      });
  }, []);
  useEffect(() => {
    const lifecycle = version;
    reload();
    return () => {
      lifecycle.current++;
    };
  }, [reload]);

  const generated = useMemo(() => {
    const images = new Map<string, { item: AssetItem; svg: string }>();
    posts?.forEach((post, index) => {
      if (!post.svg || !post.title) return;
      const url = postImage({ svg: post.svg });
      const id = 'generated-' + index;
      if (url)
        images.set(id, {
          item: { id, name: post.title, source: 'generated', image: url },
          svg: post.svg,
        });
    });
    return images;
  }, [posts]);
  const pictures = usePublishedPictures(posts, personal);

  async function change(operation: () => Promise<StoredAsset[]>) {
    if (loading || failed || busy) throw new Error('storage');
    const token = version.current;
    setBusy(true);
    try {
      const result = await operation();
      if (token !== version.current) throw new Error('storage');
      const updated = result.map(display);
      setPersonal(updated);
      return updated;
    } finally {
      setBusy(false);
    }
  }
  const library: AssetLibrary = {
    items: [
      ...personal,
      ...starter,
      ...Array.from(generated.values(), (value) => value.item).reverse(),
    ],
    loading,
    failed,
    busy,
    reload,
    async upload(files) {
      await change(async () => writeAssets({ kind: 'add', items: await prepareUploads(files) }));
    },
    async save(item) {
      // 根据只读目录中的原始编号另存，不能将预览 URL 作为可写入的图片来源。
      const assetId = postAssetIds.find((id) => item.source === 'starter' && id === item.id);
      const drawing = item.source === 'generated' && generated.get(item.id);
      const copy = assetId
        ? { name: postAssets[assetId][0], picture: { assetId } }
        : drawing
          ? { name: drawing.item.name, picture: { svg: drawing.svg } }
          : undefined;
      if (!copy) throw new Error('invalid');
      const updated = await change(() => writeAssets({ kind: 'add', items: [copy] }));
      return updated[0]!;
    },
    async rename(id, name) {
      await change(() => writeAssets({ kind: 'rename', id, name }));
    },
    async trash(id) {
      await change(() => writeAssets({ kind: 'trash', id }));
    },
    async restore(id) {
      await change(() => writeAssets({ kind: 'restore', id }));
    },
  };
  return { library, pictures };
}

// 只为本局已发布的图片保留预览。未投稿的图片和回收站内容按需读取。
function usePublishedPictures(posts: World['posts'] | undefined, personal: AssetItem[]) {
  const [resolved, setResolved] = useState(new Map<string, string>());
  const published = useMemo(() => {
    const ids = new Set(posts?.map((post) => post.libraryId));
    return personal.filter((item) => ids.has(item.id));
  }, [posts, personal]);
  useEffect(() => {
    let active = true;
    const missing = published.filter((item) => !resolved.has(item.id));
    if (!missing.length && published.length === resolved.size) return;
    void Promise.all(
      published.map(async (item) => {
        const url = resolved.get(item.id) ?? (await assetUrl(item.image).catch(() => unavailable));
        return [item.id, url] as const;
      }),
    ).then((pairs) => {
      if (active) setResolved(new Map(pairs));
    });
    return () => {
      active = false;
    };
  }, [published, resolved]);
  return useMemo(
    () =>
      new Map(
        published.flatMap(({ id }) => {
          const url = resolved.get(id);
          return url ? [[id, url] as const] : [];
        }),
      ),
    [published, resolved],
  );
}
