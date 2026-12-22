import {
  platforms,
  sites,
  type Site,
} from '../../../../../../../shared/games/limea-world/web-directory.ts';
import { normalizeDomain } from '../../../../../../../shared/games/limea-world/hosting.ts';
export { sites, type Site };
import { useCallback, useState } from 'react';
import type { WorldView } from '../../../../../../../shared/games/limea-world/world';

const destinations = Object.keys(sites) as Site[];
export const shortcuts = platforms;
export type Page = {
  web?: string;
  site: 'desktop' | Site;
  query?: string;
  article?: string;
  filter?: string;
};
export function hasOriginal(host: string) {
  return host === 'job.world' || host === 'codeharbor.world';
}
export function businessPage(host: string): Page {
  return { site: 'edge', web: host, ...(hasOriginal(host) && { filter: 'business' }) };
}
export function address(page: Page) {
  if (page.site === 'desktop') return '';
  if (page.web && page.filter === 'business' && hasOriginal(page.web))
    return page.web + '/business';
  if (page.web) return page.web + (page.article ? '/#/work/' + page.article : '');
  return (
    sites[page.site].host +
    '.world' +
    (page.filter === 'web' && page.query
      ? '/search?' + new URLSearchParams({ q: page.query, only: 'web' })
      : page.article
        ? '/post/' + page.article
        : page.query
          ? '/search?' + new URLSearchParams({ q: page.query })
          : page.filter && page.filter !== 'all'
            ? '/channel/' + page.filter
            : '')
  );
}
export function navigate(
  raw: string,
  hosts: ReadonlySet<string>,
  commerce?: ReadonlySet<string>,
): Page {
  const input = raw.trim().slice(0, 2048);
  const match =
    /^(?:https?:\/\/)?(?:www\.)?([a-z]+)\.world\/(post|search|channel)(?:\/|\?)(.*)$/i.exec(input);
  if (match) {
    const site = destinations.find((id) => sites[id].host === match[1]?.toLowerCase());
    const value = match[3] ?? '';
    if (site && match[2] === 'post' && /^(?:guide|live)-\d+$/.test(value))
      return { site, article: value };
    if (site && match[2] === 'channel' && /^[a-z]+$/.test(value)) return { site, filter: value };
    if (site && match[2] === 'search') {
      const params = new URLSearchParams(value);
      return {
        site,
        query: params.get('q')?.slice(0, 180) ?? '',
        ...(site === 'edge' && params.get('only') === 'web' ? { filter: 'web' } : {}),
      };
    }
  }
  const key = input
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/$/, '');
  const work = /^([a-z0-9-]+\.world)\/?#\/work\/([a-z0-9-]+)$/.exec(key);
  if (work && hosts.has(work[1]!)) return { site: 'edge', web: work[1]!, article: work[2]! };
  if (hosts.has(key)) return { site: 'edge', web: key };
  if (commerce) {
    // 只解析游戏内地址，不允许任意路径、端口、凭据或跨到外部浏览器。
    const service = key.endsWith('/business') && key.slice(0, -'/business'.length);
    if (service && hasOriginal(service) && commerce.has(service)) return businessPage(service);
    const host = commerce.has(key) ? key : normalizeDomain(key);
    if (host && commerce.has(host)) return businessPage(host);
  }
  const known = destinations.find((id) => {
    const s = sites[id];
    return [s.name, s.host, s.host + '.world', ...s.alias.split(' ')].some(
      (name) => name.toLowerCase() === key,
    );
  });
  return known ? { site: known } : { site: 'edge', query: input.slice(0, 180) };
}
const start = { pages: [{ site: 'desktop' } as Page], index: 0 };
export function useBrowser() {
  const [state, setState] = useState(start);
  const reset = useCallback(
    (first?: Page) => setState(first ? { pages: [start.pages[0]!, first], index: 1 } : start),
    [],
  );
  const go = useCallback(
    (page: Page) =>
      setState(({ pages, index }) => {
        if (JSON.stringify(pages[index]) === JSON.stringify(page)) return { pages, index };
        const next = [...pages.slice(0, index + 1), page];
        if (next.length > 48) next.splice(1, 1);
        return { pages: next, index: next.length - 1 };
      }),
    [],
  );
  const step = useCallback(
    (d: number) =>
      setState(({ pages, index }) => ({
        pages,
        index: Math.max(0, Math.min(pages.length - 1, index + d)),
      })),
    [],
  );
  return {
    page: state.pages[state.index]!,
    canBack: state.index > 0,
    canForward: state.index < state.pages.length - 1,
    step,
    go,
    reset,
  };
}
export type Browser = ReturnType<typeof useBrowser>;
export type PublicWorld = Pick<
  WorldView,
  'company' | 'day' | 'posts' | 'rivals' | 'heat' | 'followers'
> & { pictures?: ReadonlyMap<string, string> };
