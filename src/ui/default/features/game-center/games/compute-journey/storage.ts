import { createStore, get, clear } from 'idb-keyval';
export {
  journeyRelease as release,
  journeyEditions as editions,
} from '../../../../../../shared/games/optional-packs.ts';
const store = createStore('limea-compute-journey', 'valley');
export const installed = () => get<Blob>('content', store);
export const removeLegacy = () => clear(store);
