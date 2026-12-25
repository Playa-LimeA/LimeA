import { createStore, get } from 'idb-keyval';

import { journeyRelease as release } from '../../../../../../shared/games/optional-packs.ts';
export { release };

const companionRelease = {
  label: 'V14',
  mode: 'match',
  bytes: 10421928,
  expanded: 42920863,
  sha256: 'd6b701de2a569454629aa1f317b2e70319a462ba9ae01899d58c44a68a12ee5b',
  media: 216,
} as const;
const journalRelease = {
  label: 'V13',
  mode: 'match',
  bytes: 10421140,
  expanded: 42917575,
  sha256: '0f20ef8ce14593d711970603a08e84511e673ccb5e3322ef4df303cac2fa6558',
  media: 212,
} as const;
const matchRelease = {
  label: 'V12',
  mode: 'match',
  bytes: 10418523,
  expanded: 42899463,
  sha256: 'c34d2248ff32e1ae66ebbff69b7e856eba8aeef5669e91c5a88dc627102c20d8',
  media: 204,
} as const;
const cardRelease = {
  label: 'V11',
  mode: 'cards',
  bytes: 10418176,
  expanded: 42896640,
  sha256: '661ee3636b49927f29cfd5799481d9dff92cee349a4c576783c620197d1ef631',
  media: 203,
} as const;
const scrapbook = {
  label: 'V10.1',
  mode: 'summary',
  bytes: 10407583,
  expanded: 42854106,
  sha256: '38f41d9325495790ba4469ef06f959a11c44759713fc559f364e514a58a4ce03',
  media: 174,
} as const;
const classic = {
  label: 'V10',
  mode: 'summary',
  media: 162,
  bytes: 10364443,
  expanded: 42786079,
  sha256: '21bcf202759d6611c398cffec3b5196f15a57b7ad65a4a5e9e8603e6443ea279',
} as const;

export const editions = [
  release,
  companionRelease,
  journalRelease,
  matchRelease,
  cardRelease,
  scrapbook,
  classic,
] as const;
const store = createStore('limea-compute-journey', 'valley');
export function installed() {
  return get<Blob>('content', store);
}

// The icon and data are committed together, even if the game window exits mid-import.
export function replaceInstalled(
  signal: AbortSignal,
  pack?: { data: Blob; icon: string; hash: string },
) {
  return store(
    'readwrite',
    (db) =>
      new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const tx = db.transaction;
        const abort = () => {
          try {
            tx.abort();
          } catch {
            /* Already committed. */
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        function done() {
          signal.removeEventListener('abort', abort);
        }
        tx.oncomplete = () => {
          done();
          resolve();
        };
        tx.onabort = () => {
          done();
          reject(tx.error ?? new Error('Installation interrupted'));
        };
        try {
          if (pack) {
            db.put(pack.data, 'content');
            db.put({ hash: pack.hash, src: pack.icon }, 'icon');
          } else db.clear();
        } catch (error) {
          abort();
          reject(error);
        }
      }),
  );
}
