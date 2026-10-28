import { createHash } from 'node:crypto';
import { parseWorldbookEntries } from '../../shared/worldbook-format.ts';
import type { WorldbookEntry } from '../../shared/contracts/character-library.ts';

export function parseWorldbook(source: string, path: string): WorldbookEntry[] {
  return parseWorldbookEntries(source, path, (name) =>
    createHash('sha256').update(`${path}\0${name}`).digest('hex').slice(0, 32),
  );
}
