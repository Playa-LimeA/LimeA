import { createStore, del, get, update } from 'idb-keyval';

type Installed = { hash: string; data: Blob; icon: string };
type Library = { active: Installed; previous?: Installed };
const store = createStore('limea-world-content', 'packages');
const key = 'world';

export function installedPack() {
  return get<Library>(key, store);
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
