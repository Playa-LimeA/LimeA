import { createStore, get, update } from 'idb-keyval';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import soda from '../../assets/profile-covers/01-lime-soda.webp';
import train from '../../assets/profile-covers/02-twilight-train.webp';
import letter from '../../assets/profile-covers/03-clover-letter.webp';

const builtinImages = new Map([
  ['soda', soda],
  ['train', train],
  ['letter', letter],
]);
export const fallbackCover = soda;
const store = createStore('limea-profile-covers', 'albums');
const legacyKey = 'limea.profile.cover';
const imageSchema = z
  .string()
  .max(1024 * 1024)
  .startsWith('data:image/webp;base64,');
const entrySchema = z
  .object({
    id: z.string().min(1),
    enabled: z.boolean(),
    name: z.string().optional(),
    image: imageSchema.optional(),
  })
  .refine((entry) => (builtinImages.has(entry.id) ? entry.image === undefined : !!entry.image));
export type CoverEntry = z.infer<typeof entrySchema>;
const entriesSchema = z.array(entrySchema).refine((entries) => {
  const ids = new Set(entries.map((entry) => entry.id));
  return (
    ids.size === entries.length &&
    [...builtinImages.keys()].every((id) => ids.has(id)) &&
    entries.some((entry) => entry.enabled)
  );
});
const albumSchema = z.object({ revision: z.number().int().positive(), entries: entriesSchema });
type CoverAlbum = {
  revision: number;
  entries: CoverEntry[];
  status: 'loading' | 'ready' | 'error';
};

export function defaultCoverEntries(): CoverEntry[] {
  return [...builtinImages.keys()].map((id) => ({ id, enabled: true }));
}

export function coverSrc(entry: CoverEntry): string {
  return builtinImages.get(entry.id) ?? entry.image ?? soda;
}

function initialEntries(): CoverEntry[] {
  const legacy = imageSchema.safeParse(localStorage.getItem(legacyKey));
  const builtins = defaultCoverEntries();
  if (!legacy.success) return builtins;
  return [
    { id: 'legacy', enabled: true, image: legacy.data },
    ...builtins.map((entry) => ({ ...entry, enabled: false })),
  ];
}

let snapshot: CoverAlbum = { revision: 0, entries: defaultCoverEntries(), status: 'loading' };
const listeners = new Set<() => void>();
let latestRead = 0;
let channel: BroadcastChannel | undefined;

function publish(next: CoverAlbum) {
  if (next.revision < snapshot.revision) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export async function refreshCoverAlbum(): Promise<void> {
  const read = ++latestRead;
  const previous = snapshot;
  try {
    const stored = await get<unknown>('profile', store);
    if (read !== latestRead) return;
    const album =
      stored === undefined ? { revision: 0, entries: initialEntries() } : albumSchema.parse(stored);
    publish({ ...album, status: 'ready' });
  } catch (error) {
    if (read === latestRead && previous === snapshot) publish({ ...snapshot, status: 'error' });
    throw error;
  }
}

// Subscribers receive read errors in their snapshot.
function refreshSubscribers() {
  void refreshCoverAlbum().catch(() => {});
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    channel = new BroadcastChannel('limea-profile-covers');
    channel.onmessage = refreshSubscribers;
    refreshSubscribers();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      channel?.close();
      channel = undefined;
    }
  };
}

export function useCoverAlbum(): CoverAlbum {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export async function saveCoverAlbum(
  expectedRevision: number,
  entries: CoverEntry[],
): Promise<void> {
  if (snapshot.status !== 'ready') throw new Error('Album unavailable');
  const next = albumSchema.parse({ revision: expectedRevision + 1, entries });
  try {
    await update<unknown>(
      'profile',
      (stored) => {
        const revision = stored === undefined ? 0 : albumSchema.parse(stored).revision;
        if (revision !== expectedRevision) throw new Error('conflict');
        return next;
      },
      store,
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'conflict') {
      await refreshCoverAlbum().catch(() => {});
    }
    throw error;
  }
  publish({ ...next, status: 'ready' });
  // A pending save can finish after the last cover on this window unmounted.
  const broadcaster = channel ?? new BroadcastChannel('limea-profile-covers');
  broadcaster.postMessage(next.revision);
  if (broadcaster !== channel) broadcaster.close();
}

export async function prepareCoverFile(file: File): Promise<CoverEntry> {
  if (
    file.size > 8 * 1024 * 1024 ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
  ) {
    throw new Error('invalid');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const aspect = 1600 / 450;
    const width = Math.min(bitmap.width, bitmap.height * aspect);
    const height = width / aspect;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(1600, Math.max(1, Math.round(width)));
    canvas.height = Math.max(1, Math.round(canvas.width / aspect));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(
      bitmap,
      (bitmap.width - width) / 2,
      (bitmap.height - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const image = imageSchema.parse(canvas.toDataURL('image/webp', 0.85));
    return { id: crypto.randomUUID(), enabled: true, name: file.name, image };
  } finally {
    bitmap.close();
  }
}
