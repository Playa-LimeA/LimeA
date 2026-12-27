import type { Build, Spec } from './types.ts';
import type { Fighter, Hero } from './engine.ts';
import { cards as neutral } from './neutral.ts';
import { cards as moon, builds as a } from './moon.ts';
import { cards as element, builds as b } from './element.ts';
import { cards as partners, builds as c } from './partners.ts';
import { cards as extraNeutral } from './addNeutral.ts';
import { cards as extraMoon, builds as m } from './addMoon.ts';
import { cards as extraSun, builds as s } from './addSun.ts';
import { cards as shared } from './moreNeutral.ts';
import { cards as moon234, builds as dm } from './moreMoon.ts';
import { cards as sun234, builds as gg } from './moreSun.ts';
import { cards as team234, builds as cq } from './moreTeam.ts';
export const previous: Spec[] = [...extraNeutral, ...extraMoon, ...extraSun];
export const additions: Spec[] = [...moon234, ...sun234, ...team234, ...shared];
export const isNew = (id: string) => additions.some((s) => s.id === id);
export const extensions = [...neutral, ...moon, ...element, ...partners, ...previous, ...additions];
export const specs: Record<string, Spec> = Object.fromEntries(extensions.map((r) => [r.id, r]));
export const builds: Build[] = [...a, ...b, ...c, ...m, ...s, ...dm, ...gg, ...cq];
export const buildsFor = (h: Hero) => builds.filter((b) => b.hero === h);
export const key = (h: Hero | 'Neutral', n: number) => h + '-' + String(n).padStart(2, '0');
export function ids(b: Build) {
  return [...b.own.map((n) => key(b.hero, n)), ...b.neutral.map((n) => key('Neutral', n))];
}
export function estimate(s: Spec['damage'], p: Fighter, q: Fighter) {
  return typeof s === 'function' ? s(p, q) : s;
}
export function validateList(
  h: Hero,
  list: readonly string[],
  catalog: Record<string, { owner: string }>,
  draft = false,
) {
  if (list.length > 30) return '牌组最多 30 张';
  if (!draft && list.length < 30) return '需要正好 30 张牌';
  if (
    list.some(
      (id) => id === 'Bonus-01' || !catalog[id] || ![h, 'Neutral'].includes(catalog[id].owner),
    )
  )
    return '存在不能加入这套牌的卡';
  if (list.some((id) => list.filter((x) => x === id).length > 2)) return '同名牌最多两张';
  return '';
}
