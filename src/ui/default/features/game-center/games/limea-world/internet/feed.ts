import type { Motif } from './art';
import type { PublicWorld, Site } from './browser';
import { sites } from './browser';
import type { SearchDocument } from './search';
import type { WorldSite } from '../pack';
import { postImage } from './post-image';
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
  /** 团队投稿与旧版市场动态共用 live 编号。纯文字投稿不补占位图。 */
  post?: { image: string | undefined };
  video?: VideoInfo;
  thread?: Seed;
  short?: ShortInfo;
  note?: NoteInfo;
  question?: QuestionInfo;
  web?: WorldSite;
};
function motif(text: string): Motif {
  if (/照片|拍|合影|毕业/.test(text)) return 'photo';
  if (/城市|散步|漫步|生活/.test(text)) return 'street';
  if (/音|电台|剪辑/.test(text)) return 'audio';
  if (/模型|显卡|芯片/.test(text)) return 'chip';
  return /桌|办公|工具|软件/.test(text) ? 'studio' : 'paper';
}
export function feed(w: PublicWorld, t: ReturnType<typeof useWords>): Entry[] {
  const live: Entry[] = w.posts.map((post, i) => {
    const { day, channel, text, author } = post;
    const common = { id: 'live-' + i, site: channel, day };
    if (post.title)
      return {
        ...common,
        title: post.title,
        author: w.company,
        mine: true,
        body: text,
        cover: motif(post.title + text),
        post: { image: postImage(post, w.pictures) },
      };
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
      ...common,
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

// 与公开列表共用条目，显式选择可检索的字段，图片、广告和私有数据都不参与匹配。
export function describe(item: Entry): SearchDocument {
  const { web } = item;
  if (web)
    return {
      title: web.name,
      siteName: web.host,
      aliases: [web.host.split('.')[0]!],
      labels: [web.category, ...web.labels, ...(web.residents ?? [])],
      passages: [
        { author: web.host, body: web.description },
        { author: web.host, body: web.title + ' ' + web.body },
        ...(web.works ?? []).map(({ id, title, body, author }) => ({
          article: id,
          title,
          author,
          body,
        })),
      ],
    };
  const site = sites[item.site];
  const question = item.question;
  return {
    title: item.title,
    siteName: site.name,
    aliases: [site.host, ...site.alias.split(' ')],
    labels: [
      item.thread?.topic,
      item.video?.series,
      item.note?.quote,
      ...(item.note?.tags ?? []),
      ...(item.short?.tags ?? []),
    ],
    passages: question
      ? [...question.answers, { author: '', body: question.prompt }]
      : [{ author: item.author, body: item.body }],
  };
}
