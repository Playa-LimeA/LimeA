import type { WorldbookEntry } from './character-library.ts';
const normalize = (value: string): string => value.normalize('NFKC').toLocaleLowerCase('en-US');
export function activateWorldbook(
  entries: WorldbookEntry[],
  text: string,
  previous: string[],
): string[] {
  const input = normalize(text);
  const directly = entries.filter(
    (e) => e.permanent || e.triggers.some((t) => input.includes(normalize(t))),
  );
  const linked = new Set(directly.flatMap((e) => e.linkedTriggers).map(normalize));
  const activated = new Set(previous);
  for (const entry of entries) {
    if (directly.includes(entry) || entry.triggers.some((t) => linked.has(normalize(t))))
      activated.add(entry.id);
  }
  return entries.filter((e) => activated.has(e.id)).map((e) => e.id);
}
