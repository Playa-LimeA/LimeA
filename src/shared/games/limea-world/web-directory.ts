import { channelNames } from './brands.ts';
import type { SearchDocument } from './search.ts';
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
} as const;
export type Site = keyof typeof sites;

export const platforms = (Object.keys(sites) as Site[]).filter((id) => id !== 'edge');
export const platformDomain = (site: Site) => sites[site].host + '.world';
export type PublicSite = {
  host: string;
  name: string;
  category: string;
  description: string;
  title: string;
  labels: string[];
  body: string;
  residents?: string[];
  works?: { id: string; title: string; author: string; body: string }[];
};
type PublicEntry = {
  site: Site;
  title: string;
  author: string;
  body: string;
  web?: PublicSite;
  thread?: { topic: string };
  video?: { series?: string };
  note?: { quote?: string; tags: string[] };
  short?: { tags: string[] };
  question?: { answers: { author: string; body: string }[]; prompt: string };
};

// 与公开列表共用条目，显式选择可检索的字段，图片、广告和私有数据都不参与匹配。
export function describe(item: PublicEntry): SearchDocument {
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
  const [first, ...others] = question?.answers.map(({ author, body }) => ({ author, body })) ?? [];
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
    ].filter((label): label is string => !!label),
    passages:
      question && first
        ? [first, ...others, { author: '', body: question.prompt }]
        : [{ author: item.author, body: item.body }],
  };
}

export interface WebDocument {
  domain: string;
  path: string;
  doc: SearchDocument;
}
export const catalogLimit = 1_500_000;
export function postDocument(item: PublicEntry & { id: string }): WebDocument {
  return { domain: platformDomain(item.site), path: '/post/' + item.id, doc: describe(item) };
}

// 构建和载入使用同一份白名单投影。仅在 openPack 校验后调用，目录不含脚本、图片或评论。
export async function packWebCatalog(files: ReadonlyMap<string, Blob>) {
  const directory: PublicSite[] = JSON.parse(await files.get('directory.json')!.text());
  const hosts = new Set(Object.values(sites).map((s) => s.host + '.world'));
  const documents: WebDocument[] = directory.map((web) => {
    if (hosts.has(web.host)) throw new Error('Duplicate domain: ' + web.host);
    hosts.add(web.host);
    return {
      domain: web.host,
      path: '',
      doc: describe({
        site: 'edge',
        title: web.name,
        body: web.description,
        author: web.host,
        web,
      }),
    };
  });
  const folders = {
    video: 'blibili',
    forum: 'forum',
    shorts: 'douying',
    notes: 'notes',
    question: 'zhihu',
  };
  for (const platform of platforms) {
    const entries: (PublicEntry & { id: string })[] = JSON.parse(
      await files.get('platforms/' + folders[platform] + '.json')!.text(),
    );
    for (const item of entries) {
      if (item.site !== platform) throw new Error('Invalid post channel');
      documents.push(postDocument(item));
    }
  }
  const catalog = JSON.stringify(documents);
  if (catalog.length > catalogLimit) throw new Error('World catalog too large');
  return catalog;
}
