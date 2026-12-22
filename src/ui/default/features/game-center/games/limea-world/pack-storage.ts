import { createStore, del, get, update } from 'idb-keyval';
import { worldPack } from '../../../../../../shared/games/limea-world/pack-lock';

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
    current?.hash === worldPack.sha256 &&
    typeof current.icon === 'string' &&
    current.icon.startsWith('data:image/svg+xml;base64,')
  )
    return current.icon;
  return undefined;
}

export function installPack(data: Blob, icon: string) {
  return update<Library>(
    key,
    (library) => {
      const active = { hash: worldPack.sha256, data, icon };
      const previous = library?.active?.hash === active.hash ? library.previous : library?.active;
      return previous ? { active, previous } : { active };
    },
    store,
  );
}

export function removePack() {
  return del(key, store);
}
