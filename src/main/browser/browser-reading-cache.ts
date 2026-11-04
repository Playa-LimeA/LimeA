import type { ReadingSnapshot } from './browser-reading';

export const READING_CACHE_LIMITS = {
  entries: 3,
  bytes: 3 * 1024 * 1024,
  ttlMs: 5 * 60_000,
} as const;
export interface RetainedReading {
  id: string;
  reading: ReadingSnapshot;
  refs: Set<string>;
  capturedAt: number;
  expiresAt: number;
  bytes: number;
}

/** Bounded, per-page read data only. Live Playwright handles belong to the controller. */
export class BrowserReadingCache {
  private readonly entries = new Map<string, RetainedReading>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  private prune() {
    for (const [id, entry] of this.entries)
      if (entry.expiresAt <= this.now()) this.entries.delete(id);
  }
  values() {
    this.prune();
    return [...this.entries.values()];
  }
  get(id: string) {
    this.prune();
    return this.entries.get(id);
  }
  clear() {
    this.entries.clear();
  }
  put(id: string, reading: ReadingSnapshot) {
    this.prune();
    // Include a worst-case published-ref list, so later read expansion cannot
    // silently grow the retained data beyond the byte budget.
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        reading,
        refs: reading.nodes.flatMap((node) => (node.ref ? [node.ref] : [])),
      }),
    ).byteLength;
    if (bytes > READING_CACHE_LIMITS.bytes) return undefined;
    const capturedAt = this.now();
    const entry: RetainedReading = {
      id,
      reading,
      refs: new Set(),
      capturedAt,
      expiresAt: capturedAt + READING_CACHE_LIMITS.ttlMs,
      bytes,
    };
    this.entries.set(id, entry);
    while (
      this.entries.size > READING_CACHE_LIMITS.entries ||
      [...this.entries.values()].reduce((sum, value) => sum + value.bytes, 0) >
        READING_CACHE_LIMITS.bytes
    ) {
      this.entries.delete(this.entries.keys().next().value!);
    }
    return entry;
  }
}
