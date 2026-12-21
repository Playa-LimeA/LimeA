import { randomUUID } from 'node:crypto';
import type { SearchRequest, SearchResponse } from '../shared/games/limea-world/computer.ts';
import { loadNative } from './load.ts';

interface WorldIndex {
  search(ids: number[], texts: string[], terms: string[]): Promise<number[]>;
}
function openIndex() {
  const { WorldIndex } = loadNative('world-search') as { WorldIndex: new () => WorldIndex };
  return new WorldIndex();
}

const maxRows = 50_000;
const maxLength = 16 * 1024 * 1024;
function valid(data: unknown): data is SearchRequest {
  if (!data || typeof data !== 'object') return false;
  const { version, terms, ids, texts } = data as SearchRequest;
  return (
    typeof version === 'string' &&
    version.length <= 36 &&
    Array.isArray(terms) &&
    terms.length <= 180 &&
    terms.every((term) => typeof term === 'string' && term.length > 0 && term.length <= 512) &&
    terms.join('').length <= 512 &&
    Array.isArray(ids) &&
    ids.length <= maxRows &&
    Array.isArray(texts) &&
    texts.length === ids.length &&
    ids.every((id) => Number.isInteger(id) && id >= 0 && id < maxRows) &&
    new Set(ids).size === ids.length &&
    texts.every((text) => typeof text === 'string' && text.length <= 256 * 1024)
  );
}

// One writer per computer. A stale or failed batch can only be followed by a fresh snapshot.
export function createWorldSearch() {
  let index: WorldIndex | undefined;
  let version = '';
  let sizes = new Map<number, number>();
  let length = 0;
  let busy = false;
  return async (data: unknown): Promise<SearchResponse | null> => {
    if (busy || !valid(data) || (data.version && version !== data.version)) return null;
    busy = true;
    try {
      if (!data.version) {
        sizes = new Map();
        length = 0;
        index = openIndex();
      }
      if (!index) return null;
      for (const [i, id] of data.ids.entries()) {
        const size = data.texts[i]!.length;
        length += size - (sizes.get(id) ?? 0);
        if (length > maxLength) throw new Error('World index is full');
        if (size) sizes.set(id, size);
        else sizes.delete(id);
      }
      const rows = await index.search(data.ids, data.texts, data.terms);
      version = randomUUID();
      return { version, rows };
    } catch {
      index = undefined;
      version = '';
      return null;
    } finally {
      busy = false;
    }
  };
}
