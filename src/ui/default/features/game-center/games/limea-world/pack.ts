import {
  packWebCatalog,
  type PublicSite,
} from '../../../../../../shared/games/limea-world/web-directory';
import type { CSSProperties } from 'react';
import { openPack } from '../../../../../../shared/games/limea-world/pack-format';
import { supportedPacks } from '../../../../../../shared/games/limea-world/pack-versions';

export type Work = { id: string; title: string; author: string; body: string; issue?: number };

export interface WorldSite extends PublicSite {
  works?: Work[];
  media?: () => Record<string, Blob>;
  preview?: (id: string) => Promise<string>;
  icon: string;
  load(): Promise<string>;
}

function image(data: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(data);
  });
}

export async function preparePack(source: Blob) {
  const identity = supportedPacks.find((pack) => pack.bytes === source.size);
  if (!identity) throw new Error('Unsupported pack');
  const { data, files } = await openPack(source, identity);
  function file(path: string) {
    const part = files.get(path);
    if (!part) throw new Error('Missing content: ' + path);
    return part;
  }
  const art = new Map<string, string>();
  await Promise.all(
    Array.from(files, async ([key, value]) => {
      if (key.startsWith('art/')) art.set(key.slice(4), await image(value));
    }),
  );
  function picture(path: string) {
    const url = art.get(path);
    if (!url) throw new Error('Missing image: ' + path);
    return url;
  }
  const catalogs = new Map<string, unknown>();
  for (const [key, value] of files) {
    if (!key.startsWith('platforms/')) continue;
    catalogs.set(
      key,
      JSON.parse(await value.text(), (_key, v: unknown) =>
        typeof v === 'string' && v.startsWith('art:') ? picture(v.slice(4)) : v,
      ),
    );
  }
  const directory: (Omit<WorldSite, 'load' | 'media' | 'preview'> & {
    id: string;
    assets?: Record<string, string>;
  })[] = JSON.parse(await file('directory.json').text());
  const sites: WorldSite[] = directory.map(({ id, assets, ...info }) => {
    const part = (name: string) => file('sites/' + id + '/' + name);
    return {
      ...info,
      load: () => loadPage(id),
      ...(assets && {
        media: () =>
          Object.fromEntries(Object.entries(assets).map(([key, path]) => [key, part(path)])),
        preview: (key: string) => image(part(assets[key]!)),
      }),
    };
  });
  async function loadPage(id: string) {
    // 只在打开该站时把图片写入隔离页。站点拿不到包、文件路径或其他站点的数据。
    const page = await file('sites/' + id + '/index.html').text();
    const urls = new Map<string, string>();
    const names = new Set(page.match(/@@world:images\/[\w/-]+\.(?:png|jpg)@@/g));
    await Promise.all(
      Array.from(names, async (token) => {
        urls.set(token, await image(file('sites/' + id + '/' + token.slice(8, -2))));
      }),
    );
    return page.replace(/@@world:images\/[\w/-]+\.(?:png|jpg)@@/g, (token) => urls.get(token)!);
  }
  return { data, picture, catalogs, sites, identity, webCatalog: await packWebCatalog(files) };
}

// 可用的资源版本由应用决定。游戏模块只在资源就绪后加载。
type Content = Awaited<ReturnType<typeof preparePack>>;
let current: Content | undefined;

export function activatePack(next: Content) {
  current = next;
}

export function releasePack(pending?: Promise<unknown>) {
  const previous = current;
  const release = () => {
    if (current === previous) current = undefined;
  };
  if (pending) void pending.then(release, release);
  else release();
}

function content() {
  if (!current) throw new Error('World content unavailable');
  return current;
}

export const picture = (path: string) => content().picture(path);
export const worldCatalog = () => content().webCatalog;
export const worldPackVersion = () => content().identity.version;
export const worldSites = () => content().sites;
export function catalog<T>(name: string): T {
  const data = content().catalogs.get('platforms/' + name + '.json');
  if (!data) throw new Error('Missing catalog: ' + name);
  return data as T;
}

export function artStyles(paths: string[]): CSSProperties {
  return Object.fromEntries(
    paths.map((path) => ['--lw-art-' + path.replace(/[/.]/g, '-'), 'url("' + picture(path) + '")']),
  );
}
