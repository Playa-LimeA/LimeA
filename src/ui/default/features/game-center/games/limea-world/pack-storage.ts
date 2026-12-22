import { createStore, del, get, update } from 'idb-keyval';
import { supportedPacks } from '../../../../../../shared/games/limea-world/pack-versions';

type Installed = { hash: string; data: Blob; icon: string };
type Library = { active: Installed; previous?: Installed };
const store = createStore('limea-world-content', 'packages');
const key = 'world';

export function installedPack() {
  return get<Library>(key, store);
}

// 不读取整包就能绘制游戏中心图标。实际进入时重新验证完整字节。
export async function installedIcon() {
  const current = (await installedPack())?.active;
  if (
    current &&
    supportedPacks.some((pack) => pack.sha256 === current.hash) &&
    typeof current.icon === 'string' &&
    current.icon.startsWith('data:image/svg+xml;base64,')
  )
    return current.icon;
  return undefined;
}

export function installPack(data: Blob, icon: string, hash: string) {
  return update<Library>(
    key,
    (library) => {
      const active = { hash, data, icon };
      const previous = library?.active?.hash === active.hash ? library.previous : library?.active;
      return previous ? { active, previous } : { active };
    },
    store,
  );
}

export function removePack() {
  return del(key, store);
}
