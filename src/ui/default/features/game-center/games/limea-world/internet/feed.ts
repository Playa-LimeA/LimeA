import type { Motif } from './art';
import type { PublicWorld, Site } from './browser';
import { sites } from './browser';
import type { useWords } from '../panels';
import { type VideoInfo, videoEntries } from './blibili/catalog';
import { forumEntries } from './forum/catalog';
import type { Seed } from './forum/types';
import { type ShortInfo, shortEntries } from './douying/catalog';
import { type NoteInfo, noteEntries } from './notes/catalog';
import { type QuestionInfo, questionEntries } from './zhihu/catalog';

export type Entry = {
  id: string;
  site: Site;
  title: string;
  body: string;
  author: string;
  day?: number;
  cover: Motif;
  mine?: boolean;
  video?: VideoInfo;
  thread?: Seed;
  short?: ShortInfo;
  note?: NoteInfo;
  question?: QuestionInfo;
};
function motif(text: string): Motif {
  if (/照片|拍|合影|毕业/.test(text)) return 'photo';
  if (/城市|散步|漫步|生活/.test(text)) return 'street';
  if (/音|电台|剪辑/.test(text)) return 'audio';
  if (/模型|显卡|芯片/.test(text)) return 'chip';
  return /桌|办公|工具|软件/.test(text) ? 'studio' : 'paper';
}
export function feed(w: PublicWorld, t: ReturnType<typeof useWords>): Entry[] {
  const live: Entry[] = w.posts.map(({ day, channel, text, author }, i) => {
    const mine = author === 'product' || author === 'studio' || author === 'growth';
    const rival =
      author === 'rivalA' || author === 'rivalB'
        ? w.rivals[author === 'rivalA' ? 0 : 1]?.name
        : undefined;
    const by = mine ? w.company : (rival ?? t(author));
    const clean = (text.startsWith(by + ' · ') ? text.slice(by.length + 3) : text).trim();
    const headline = clean.split(/[。？！\n]/, 1)[0]?.trim() || clean;
    const title = headline.length > 38 ? headline.slice(0, 37) + '…' : headline;
    return {
      id: 'live-' + i,
      site: channel,
      day,
      title,
      author: by,
      mine,
      body: clean,
      cover: motif(clean),
    };
  });
  return [
    ...live.reverse(),
    ...videoEntries,
    ...forumEntries,
    ...shortEntries,
    ...noteEntries,
    ...questionEntries,
  ];
}
export function includesQuery(item: Entry, query: string) {
  const compact = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  const keyword = compact(query);
  if (!keyword) return true;
  const contains = (value?: string) => !!value && compact(value).includes(keyword);
  return (
    [
      item.author,
      item.body,
      item.title,
      sites[item.site].name,
      item.thread?.topic,
      item.video?.series,
      item.question?.prompt,
      item.note?.quote,
    ].some(contains) ||
    !!item.question?.answers.some(({ author, body }) => contains(author) || contains(body)) ||
    !!item.note?.tags.some(contains) ||
    !!item.short?.tags.some(contains)
  );
}
