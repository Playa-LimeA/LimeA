import { useCallback, useState } from 'react';
import { channelNames } from '../../../../../../../shared/games/limea-world/brands';
import type { WorldView } from '../../../../../../../shared/games/limea-world/world';

export const sites = {
  edge: { name: 'Edge', host: 'edge', color: '#1483bd', letter: 'E', alias: '首页' },
  video: {
    name: channelNames.video,
    host: 'blibili',
    color: '#ee78a1',
    letter: 'B',
    alias: 'b站 哔哩哔哩 bilibili',
  },
  forum: {
    name: channelNames.forum,
    host: 'baidu',
    color: '#4275db',
    letter: '贴',
    alias: '百度论坛 百度贴吧',
  },
  shorts: { name: '抖映', host: 'douying', color: '#22242d', letter: '♪', alias: '抖音 douyin' },
  notes: {
    name: '小红薯',
    host: 'xiaohongshu',
    color: '#ff2742',
    letter: '薯',
    alias: '小红书 xhs',
  },
  question: { name: '知呼', host: 'zhihu', color: '#1676ef', letter: '知', alias: '知乎' },
  open: { name: 'OpenAY', host: 'openay', color: '#176956', letter: 'O', alias: 'OpenAI' },
  anthropic: {
    name: 'AnthroPeak',
    host: 'anthropeak',
    color: '#be654b',
    letter: 'A',
    alias: 'Anthropic',
  },
  gpu: { name: '英维达', host: 'nvidya', color: '#51851d', letter: 'N', alias: '英伟达 nvidia' },
} as const;
export type Site = keyof typeof sites;
const destinations = Object.keys(sites) as Site[];
export const shortcuts = destinations.filter((id) => id !== 'edge');
export type Page = { site: 'desktop' | Site; query?: string; article?: string; filter?: string };
export function address(page: Page) {
  if (page.site === 'desktop') return '';
  return (
    sites[page.site].host +
    '.world' +
    (page.article
      ? '/post/' + page.article
      : page.query
        ? '/search?' + new URLSearchParams({ q: page.query })
        : page.filter && page.filter !== 'all'
          ? '/channel/' + page.filter
          : '')
  );
}
export function navigate(raw: string): Page {
  const input = raw.trim().slice(0, 2048);
  const match =
    /^(?:https?:\/\/)?(?:www\.)?([a-z]+)\.world\/(post|search|channel)(?:\/|\?)(.*)$/i.exec(input);
  if (match) {
    const site = destinations.find((id) => sites[id].host === match[1]?.toLowerCase());
    const value = match[3] ?? '';
    if (site && match[2] === 'post' && /^(?:guide|live)-\d+$/.test(value))
      return { site, article: value };
    if (site && match[2] === 'channel' && /^[a-z]+$/.test(value)) return { site, filter: value };
    if (site && match[2] === 'search')
      return { site, query: new URLSearchParams(value).get('q')?.slice(0, 180) ?? '' };
  }
  const key = input
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/$/, '');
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
>;
