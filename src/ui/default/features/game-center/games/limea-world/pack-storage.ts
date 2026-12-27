import { createStore, del, get } from 'idb-keyval';

// Existing users can keep playing their old installation without migrating it.
type Installed = { hash: string; data: Blob; icon: string };
type Library = { active: Installed; previous?: Installed };
const store = createStore('limea-world-content', 'packages');
const key = 'world';
export const installedPack = () => get<Library>(key, store);
export const removePack = () => del(key, store);
