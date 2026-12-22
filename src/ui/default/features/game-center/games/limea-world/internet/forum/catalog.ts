import type { Entry } from '../feed';
import type { Board, Seed } from './types';
import { catalog } from '../../pack';

export const boards = {
  ai: 'tbAI',
  anime: 'tbAnime',
  games: 'tbGames',
  chip: 'tbChip',
  studio: 'tbStudio',
  paper: 'tbPaper',
  photo: 'tbPhoto',
  street: 'tbStreet',
  audio: 'tbAudio',
} as const satisfies Record<Board, string>;

export const forumEntries = catalog<Entry[]>('forum');
export function boardOf(entry: Entry) {
  return entry.thread?.board ?? entry.cover;
}

export function replyCount(thread: Seed) {
  return thread.floors.reduce((total, floor) => total + 1 + (floor[3]?.length ?? 0), 0);
}

export function recommendations(entries: Entry[], offset: number) {
  const picks = entries.filter((entry) => entry.thread);
  const first = offset % (picks.length || 1);
  const mixed = [...picks.slice(first), ...picks.slice(0, first)];
  // 只折叠同一账号重复发出的原文。「本局动态」保留所有原帖和地址。
  const seen = new Set<string>();
  let insert = entries[0]?.post ? 0 : 1;
  for (const item of entries) {
    if (!item.day) continue;
    const key = JSON.stringify([item.author, item.body, item.post && item.title, item.post?.image]);
    if (seen.has(key)) continue;
    seen.add(key);
    mixed.splice(insert, 0, item);
    insert += 5;
  }
  return mixed;
}
