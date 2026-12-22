import { createHash } from 'node:crypto';
import {
  channelNames,
  publicAuthors,
  rivalLabels,
} from '../../../shared/games/limea-world/brands.ts';
import type { WebLookup, WebQuery } from '../../../shared/games/limea-world/chat-web.ts';
import { supportedPacks } from '../../../shared/games/limea-world/pack-versions.ts';
import {
  highlight,
  search,
  type SearchDocument,
} from '../../../shared/games/limea-world/search.ts';
import {
  platforms,
  describe,
  platformDomain,
  postDocument,
  sites,
  type WebDocument,
} from '../../../shared/games/limea-world/web-directory.ts';
import { publicPost } from '../../../shared/games/limea-world/live-post.ts';
import { publicCommerce, serviceHosts } from '../../../shared/games/limea-world/commerce.ts';
import type { World, Role } from '../../../shared/games/limea-world/world.ts';
import { GameCenterError } from '../kernel/model-calls.ts';

// 仅信任制包时已审核的投影。不同存档共用不可变的静态资料，本局帖子不进缓存。
const verified = new Map<string, readonly WebDocument[]>();
export function catalogIdentity(text: string) {
  const hash = createHash('sha256').update(text).digest('hex');
  const pack = supportedPacks.find((p) => p.catalogSha256 === hash);
  if (!pack) throw new GameCenterError('game-invalid-request');
  return pack;
}
export function verifiedCatalog(text?: string): readonly WebDocument[] {
  if (text === undefined) return [];
  const hash = catalogIdentity(text).catalogSha256;
  let documents = verified.get(hash);
  if (!documents) {
    documents = JSON.parse(text) as WebDocument[];
    verified.set(hash, documents);
  }
  return documents;
}

function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1).toWellFormed() + '…' : text;
}

type Passage = SearchDocument['passages'][number];
function result({ domain, path, doc }: WebDocument, p: Passage, text: string) {
  const location = p.article ? '/#/work/' + p.article : path;
  return {
    domain,
    path: location || '/',
    url: domain + location,
    title: clip(p.title ?? doc.title, 100),
    author: clip(p.author, 64),
    text,
  };
}

// 全网搜索与 Edge 一样，每站展示最佳命中。站内查询允许多篇作品分别命中，关键词须在同一篇内匹配。
function sitePages(item: WebDocument): WebDocument[] {
  if (item.path) return [item];
  const [summary, body, ...works] = item.doc.passages;
  const landing = { ...summary, body: [summary.body, body?.body].filter(Boolean).join('\n') };
  const home: WebDocument = { ...item, doc: { ...item.doc, passages: [landing] } };
  return [
    home,
    ...works.map((work): WebDocument => ({
      ...item,
      doc: { ...item.doc, labels: [], passages: [work] },
    })),
  ];
}

// 导航和页头常重复正文关键词。合并相邻命中，给后面的票价、公告等实际内容留出空间。
function excerpts(text: string, terms: string[], limit: number) {
  if (text.length <= limit) return text;
  let output = '',
    offset = 0,
    end = 0;
  for (const part of highlight(text, terms)) {
    if (part.match) {
      const start = Math.max(end, offset - 80);
      if (start > end) output += '…';
      end = Math.min(text.length, offset + part.text.length + 450);
      output += text.slice(start, end);
      if (output.length >= limit || end === text.length) break;
    }
    offset += part.text.length;
  }
  if (!output) return clip(text, limit);
  return clip((output + (end < text.length ? '…' : '')).toWellFormed(), limit);
}

function find(items: WebDocument[], query: string, scoped: boolean) {
  const hits = search(scoped ? items.flatMap(sitePages) : items, query, (item) => item.doc).slice(
    0,
    scoped ? 3 : 6,
  );
  return hits.map(({ item, preview, terms }) => {
    const excerpt = scoped
      ? excerpts(preview.body, terms, Math.floor(3300 / hits.length))
      : highlight(preview.body, terms, true)
          .map((part) => part.text)
          .join('');
    return result(item, preview, excerpt);
  });
}

function browse(items: WebDocument[], path?: string) {
  if (path && path !== '/') {
    for (const item of items) {
      const parts =
        item.path === path
          ? item.doc.passages
          : item.doc.passages.filter((p) => p.article && '/#/work/' + p.article === path);
      if (parts.length) {
        // 一页可有多位答主。限定合计文本量，不混入页面其他字段。
        return parts
          .slice(0, 4)
          .map((p) => result(item, p, clip(p.body, Math.floor(3600 / Math.min(parts.length, 4)))));
      }
    }
    return [];
  }
  const home = items.find((item) => !item.path);
  if (home) {
    const [summary, body, ...works] = home.doc.passages;
    return [
      result(home, summary, clip([summary.body, body?.body].filter(Boolean).join('\n'), 2800)),
      ...works.slice(0, 5).map((work) => result(home, work, clip(work.body, 90))),
    ];
  }
  return items
    .slice(0, 5)
    .map((item) => result(item, item.doc.passages[0], clip(item.doc.passages[0].body, 400)));
}

const authors: Partial<Record<Role, string>> = {
  ...channelNames,
  ...publicAuthors,
  ...rivalLabels,
};
function withBusinessDirectory(pack: readonly WebDocument[], w: World): readonly WebDocument[] {
  if (!w.commerce || !w.market) return pack;
  const pages = [...pack];
  for (const web of publicCommerce({ ...w, commerce: w.commerce, market: w.market })) {
    const doc = describe({ site: 'edge', title: web.name, author: web.host, body: web.body, web });
    const i = pages.findIndex((row) => row.domain === web.host && !row.path);
    if (i < 0) pages.push({ domain: web.host, path: '', doc });
    else {
      // 保留原站的分段、别名和正文。不能改写同一资源包的共享缓存。
      const original = pages[i]!;
      const [lead, ...rest] = original.doc.passages;
      pages[i] = {
        ...original,
        doc: {
          ...original.doc,
          labels: [...original.doc.labels, ...web.labels],
          passages: [{ ...lead, body: [web.description, web.body, lead.body].join('\n') }, ...rest],
        },
      };
    }
  }
  return pages;
}
export function createWebLookup(
  pack: readonly WebDocument[],
  world: World,
  canReadAfterSearch: boolean,
): WebLookup<string> {
  const catalog = withBusinessDirectory(pack, world);
  const directory = new Map<string, string>(
    platforms.map((site) => [platformDomain(site), sites[site].name]),
  );
  // 模型的工具说明只列出内置站名。玩家提供的公司名仅出现在查询结果里。
  for (const { domain, path, doc } of catalog)
    if (!path) {
      const builtin =
        serviceHosts.some((h) => h === domain) || pack.some((item) => item.domain === domain);
      directory.set(domain, builtin ? doc.title : '公司官网');
    }
  function lookup(request: WebQuery) {
    const scoped = 'domain' in request;
    if (scoped && !directory.has(request.domain)) throw new Error('game-unknown-world-site');
    const live = world.posts
      .map((post, i) => postDocument(publicPost(world, post, i, (role) => authors[role] ?? role)))
      .reverse();
    const items = [...live, ...catalog].filter((item) => !scoped || item.domain === request.domain);
    const results =
      scoped && ((request.path && request.path !== '/') || !request.query)
        ? browse(items, request.path)
        : find(items, request.query!, scoped);
    return JSON.stringify({ scope: scoped ? request.domain : 'LimeA 世界', results });
  }
  return { directory, canReadAfterSearch, lookup };
}
