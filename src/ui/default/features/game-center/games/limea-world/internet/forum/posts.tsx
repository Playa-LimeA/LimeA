import { useState } from 'react';
import { Eye, MessageSquare, ThumbsUp } from 'lucide-react';
import { Brand, useWords } from '../../panels';
import { VideoAvatar } from '../blibili/comments/discussion';
import { sites, type Browser } from '../browser';
import type { Entry } from '../feed';
import { boardOf, boards, forumEntries, replyCount } from './catalog';
import type { Seed } from './types';

export const compact = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

// 楼主优先占用头像图集中的独立格子，跟帖账号复用剩余头像，排序不会改变身份。
const portraits = new Map(forumEntries.map(({ author }, i) => [author, (i + 6) % 36]));
for (const { author, thread } of forumEntries) {
  const used = new Set([portraits.get(author)]);
  for (const [name] of thread?.floors ?? []) {
    if (name === '楼主') continue;
    let index = portraits.get(name);
    if (index === undefined) {
      index = portraits.size % 36;
      while (used.size < 36 && used.has(index)) index = (index + 1) % 36;
      portraits.set(name, index);
    }
    used.add(index);
  }
}

export function Person({ name, owner = false }: { name: string; owner?: boolean }) {
  const t = useWords();
  const hash = Array.from(name).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const level = 3 + (hash % 14);
  return (
    <>
      <VideoAvatar index={portraits.get(name) ?? hash % 36} />
      <strong>{name}</strong>
      <span className="tb-level" data-high={level >= 10} aria-label={t('tbLevel', { n: level })}>
        Lv.{level}
      </span>
      {owner && <span className="tb-owner">{t('tbOwner')}</span>}
    </>
  );
}

export function PostAuthor({ item, detail = false }: { item: Entry; detail?: boolean }) {
  const t = useWords();
  const minutes = item.thread?.minutes;
  const age =
    minutes == null
      ? t('day', { n: item.day ?? 1 })
      : minutes < 60
        ? t('bvMinutes', { n: minutes })
        : minutes < 1440
          ? t('bvHours', { n: Math.floor(minutes / 60) })
          : t('bvDays', { n: Math.floor(minutes / 1440) });
  return (
    <span className="tb-person">
      {item.thread ? (
        <Person name={item.author} owner={detail} />
      ) : (
        <>
          {!item.mine && item.author === sites.forum.name ? (
            <span className="tb-official">贴</span>
          ) : (
            <Brand name={item.author} />
          )}
          <strong>{item.author}</strong>
        </>
      )}
      <time>{age}</time>
    </span>
  );
}

export function Stats({ thread }: { thread: Seed }) {
  const t = useWords();
  return (
    <span className="tb-stats">
      <span title={t('tbRead')}>
        <Eye size={16} />
        {compact.format(thread.views)}
      </span>
      <span title={t('tbReply')}>
        <MessageSquare size={15} />
        {replyCount(thread)}
      </span>
      <span title={t('bvLikes')}>
        <ThumbsUp size={15} />
        {compact.format(thread.likes)}
      </span>
    </span>
  );
}

export function Pictures({ item, detail = false }: { item: Entry; detail?: boolean }) {
  const t = useWords();
  const [zoom, setZoom] = useState<string>();
  const [broken, setBroken] = useState<string[]>([]);
  const images = item.post?.image ? [item.post.image] : item.thread?.images;
  const available = images?.filter((src) => !broken.includes(src));
  if (!available?.length) return null;
  return (
    <span className="tb-pictures" data-count={available.length} data-detail={detail}>
      {available.map((src, i) => {
        const picture = (
          <img
            src={src}
            loading="lazy"
            alt={t('tbPicture', { n: i + 1 })}
            onError={() => {
              setBroken((old) => [...old, src]);
              setZoom(undefined);
            }}
          />
        );
        return detail ? (
          <button
            key={src}
            aria-label={zoom === src ? t('tbShrink') : t('tbShow', { n: i + 1 })}
            aria-expanded={zoom === src}
            onClick={() => setZoom(zoom === src ? undefined : src)}
          >
            {picture}
          </button>
        ) : (
          <span key={src}>{picture}</span>
        );
      })}
    </span>
  );
}

export function PostCard({ item, browser }: { item: Entry; browser: Browser }) {
  const t = useWords();
  const board = boardOf(item);
  const { thread } = item;
  const preview = item.body.startsWith(item.title)
    ? item.body.slice(item.title.length).replace(/^[，、。？！\s]+/, '')
    : item.body;
  return (
    <article className="tb-card" data-board={board}>
      <div className="tb-byline">
        <PostAuthor item={item} />
        <button className="tb-source" onClick={() => browser.go({ site: 'forum', filter: board })}>
          {t(boards[board])}
        </button>
      </div>
      <button
        className="tb-open"
        data-entry={item.id}
        onClick={() => browser.go({ site: 'forum', article: item.id })}
      >
        <span className="tb-title">{item.title}</span>
        {preview && <span className="tb-preview">{preview}</span>}
        <Pictures item={item} />
        {thread && <Stats thread={thread} />}
      </button>
    </article>
  );
}
