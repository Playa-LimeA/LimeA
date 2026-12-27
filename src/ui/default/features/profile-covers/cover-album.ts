import { createStore, get, update } from 'idb-keyval';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { prepareImagePreview } from '../../components/prepare-image-preview';
import blackout from '../../assets/profile-covers/02-blackout.webp';

// 沿用旧封面 ID，保留本机相册中已有的顺序和开关。
const builtinId = 'train';
export const fallbackCover = blackout;
const store = createStore('limea-profile-covers', 'albums');
const legacyKey = 'limea.profile.cover';
const imageSchema = z
  .string()
  .max(1024 * 1024)
  .startsWith('data:image/webp;base64,');
const entrySchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
  name: z.string().optional(),
  image: imageSchema.optional(),
});
export type CoverEntry = z.infer<typeof entrySchema>;

function albumSchemaFor(builtinIds: string[]) {
  return z.object({
    revision: z.number().int().positive(),
    entries: z.array(entrySchema).refine((entries) => {
      const ids = new Set(entries.map((entry) => entry.id));
      return (
        ids.size === entries.length &&
        builtinIds.every((id) => ids.has(id)) &&
        entries.every((entry) =>
          builtinIds.includes(entry.id) ? entry.image === undefined : !!entry.image,
        ) &&
        entries.some((entry) => entry.enabled)
      );
    }),
  });
}

const albumSchema = albumSchemaFor([builtinId]);
// 旧相册只在读取时过滤已下架的内置图，等用户保存时再写入新列表。
const storedAlbumSchema = z.union([
  albumSchema,
  albumSchemaFor(['soda', builtinId, 'letter']).transform(({ revision, entries }) => {
    const kept = entries.filter((entry) => entry.id === builtinId || entry.image !== undefined);
    if (!kept.some((entry) => entry.enabled)) {
      kept.find((entry) => entry.id === builtinId)!.enabled = true;
    }
    return { revision, entries: kept };
  }),
]);
type CoverAlbum = {
  revision: number;
  entries: CoverEntry[];
  status: 'loading' | 'ready' | 'error';
};

export function defaultCoverEntries(): CoverEntry[] {
  return [{ id: builtinId, enabled: true }];
}

export function coverSrc(entry: CoverEntry): string {
  return entry.image ?? fallbackCover;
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
      stored === undefined
        ? { revision: 0, entries: initialEntries() }
        : storedAlbumSchema.parse(stored);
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
        const revision = stored === undefined ? 0 : storedAlbumSchema.parse(stored).revision;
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
  const image = imageSchema.parse(await prepareImagePreview(file, 1600, 450));
  return { id: crypto.randomUUID(), enabled: true, name: file.name, image };
}
