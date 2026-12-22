import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, ChevronRight, Heart, Images, MessageCircle } from 'lucide-react';
import { Brand, useWords } from '../../panels';
import { sites, type Browser, type PublicWorld } from '../browser';
import type { Entry } from '../feed';
import { SiteMatches } from '../use-world-search';
import { VideoAvatar } from '../blibili/comments/discussion';
import { useReaction } from '../reactions';
import { categories } from './catalog';
import './notes.css';
import { picture } from '../../pack';

const discover = picture('icons/home.svg');
const hotIcon = picture('icons/hot.svg');
const fresh = picture('icons/fresh.svg');
const album = picture('icons/asset-library.svg');
const quotes = picture('icons/mail.svg');
const person = picture('icons/person.svg');
const camera = picture('internet/notes/photos/camera.webp');

type Props = { browser: Browser; entries: Entry[]; world: PublicWorld; search: ReactNode };
type ListProps = { browser: Browser; notes: Entry[] };
const count = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const menu = [
  ['all', 'xhsDiscover', discover],
  ['hot', 'xhsTrendy', hotIcon],
  ['new', 'xhsFresh', fresh],
  ['album', 'xhsPictures', album],
  ['quotes', 'xhsPostcards', quotes],
  ['own', 'netUser', person],
] as const;
const scroll = new WeakMap<Browser['page'], number>();

function Photo({ item, index = 0 }: { item: Entry; index?: number }) {
  const url = index ? item.note?.second : (item.post?.image ?? item.note?.image);
  const [broken, setBroken] = useState(false);
  if (!url || broken)
    return (
      <span className="xs-quote" data-tone={Number(item.id.slice(-2)) % 5}>
        {item.note?.quote ?? item.title}
      </span>
    );
  return <img src={url} alt="" draggable={false} onError={() => setBroken(true)} />;
}

function Card({ item, browser }: { item: Entry; browser: Browser }) {
  const t = useWords();
  const { note } = item;
  const { liked } = useReaction(note);
  return (
    <button
      className="xs-card"
      data-entry={item.id}
      data-category={note?.category ?? 'live'}
      onClick={() => browser.go({ site: 'notes', article: item.id })}
    >
      <span className="xs-cover" style={{ aspectRatio: note?.ratio }}>
        <Photo item={item} />
        {note?.second && <Images className="xs-stack" size={18} />}
      </span>
      <span className="xs-heading">{item.title}</span>
      <span className="xs-by">
        {note ? <VideoAvatar index={note.avatar} /> : <Brand name={item.author} />}
        <span>{item.author}</span>
        {note ? (
          <>
            <Heart size={15} fill={liked ? '#ff4664' : 'none'} />
            {count.format(note.likes + Number(liked))}
          </>
        ) : (
          <time>{t('day', { n: item.day })}</time>
        )}
      </span>
    </button>
  );
}

function Sponsor() {
  const t = useWords();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="xs-card xs-promo" data-ad-slot="notes-feed" data-product="sea-salt-camera">
      <div className="xs-cover">
        <img src={camera} alt="" onError={() => setHidden(true)} />
        <b>{t('xhsCamera')}</b>
        <small>{t('bvAd')}</small>
      </div>
      <div className="xs-heading">{t('xhsAd')}</div>
      <div className="xs-by">
        <Camera size={16} />
        {t('xhsCamera')}
      </div>
    </div>
  );
}

// 每张卡片按实际高度占据多行，保持键盘顺序与推荐顺序一致。
function Masonry({ browser, notes, showAd }: ListProps & { showAd: boolean }) {
  const grid = useRef<HTMLDivElement>(null);
  const page = browser.page;
  useLayoutEffect(() => {
    const container = grid.current;
    const surface = container?.closest('.wn-surface');
    if (!container || !surface) return;
    const size = (items: HTMLElement[]) => {
      const heights = items.map((card) => card.offsetHeight);
      items.forEach((card, i) => {
        card.style.gridRowEnd = 'span ' + (Math.ceil(heights[i]! / 4) + 6);
      });
    };
    const observer = new ResizeObserver((items) =>
      size(items.map((item) => item.target as HTMLElement)),
    );
    const cards = [...container.querySelectorAll<HTMLElement>('.xs-card')];
    size(cards);
    cards.forEach((card) => observer.observe(card));
    surface.scrollTop = scroll.get(page) ?? 0;
    return () => {
      scroll.set(page, surface.scrollTop);
      observer.disconnect();
    };
  }, [page, notes.length]);
  const cards = notes.map((item) => <Card key={item.id} browser={browser} item={item} />);
  if (showAd && cards.length > 2) cards.splice(2, 0, <Sponsor key="ad" />);
  return (
    <div className="xs-grid" ref={grid}>
      {cards}
    </div>
  );
}

function Browse({ browser, notes }: ListProps) {
  const t = useWords();
  const { filter = 'all', query } = browser.page;
  const matches = useContext(SiteMatches);
  const visible = query
    ? matches
    : notes.filter((item) => {
        if (filter === 'album') return !!item.note?.second;
        if (filter === 'quotes') return !!item.note?.quote;
        if (filter === 'own') return item.mine;
        if (filter === 'hot') return !!item.note;
        return filter === 'all' || filter === 'new' || item.note?.category === filter;
      });
  if (filter === 'hot') visible.sort((a, b) => (b.note?.likes ?? 0) - (a.note?.likes ?? 0));
  if (filter === 'new') visible.sort((a, b) => (a.note?.minutes ?? 0) - (b.note?.minutes ?? 0));
  const discover = filter === 'all' || Object.hasOwn(categories, filter);
  return (
    <>
      <div className="xs-tags">
        <button
          data-topic="recommend"
          aria-pressed={!query && filter === 'all'}
          onClick={() => browser.go({ site: 'notes' })}
        >
          {t('netPopular')}
        </button>
        {Object.entries(categories).map(([key, label]) => (
          <button
            key={key}
            data-topic={key}
            aria-pressed={!query && filter === key}
            onClick={() => browser.go({ site: 'notes', filter: key })}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {(query || !discover) && (
        <h3 className="xs-group">
          {query
            ? t('netFind') + ' · ' + query
            : t(menu.find(([key]) => key === filter)?.[1] ?? 'xhsDiscover')}
        </h3>
      )}
      {visible.length ? (
        <Masonry browser={browser} notes={visible} showAd={!query && filter === 'all'} />
      ) : (
        <p className="xs-empty">{t(filter === 'own' ? 'netNoPosts' : 'netNone')}</p>
      )}
    </>
  );
}

function Detail({ browser, item, notes }: ListProps & { item: Entry }) {
  const t = useWords();
  const { liked, mark } = useReaction(item.note);
  const [index, setIndex] = useState(0);
  const { note } = item;
  const others = notes
    .filter((entry) => entry.id !== item.id && (!note || entry.note?.category === note.category))
    .slice(0, 5);
  const minutes = note?.minutes;
  const ago =
    minutes == null
      ? t('day', { n: item.day })
      : minutes < 60
        ? t('bvMinutes', { n: minutes })
        : minutes < 1440
          ? t('bvHours', { n: Math.floor(minutes / 60) })
          : t('bvDays', { n: Math.floor(minutes / 1440) });
  return (
    <div className="xs-detail" data-article={item.id}>
      <button
        className="xs-back"
        onClick={() => (browser.canBack ? browser.step(-1) : browser.go({ site: 'notes' }))}
      >
        <ArrowLeft size={17} />
        {t('netBack')}
      </button>
      <article>
        <div className="xs-album">
          <Photo key={index} item={item} index={index} />
          {note?.second && (
            <button data-note-next aria-label={t('xhsNext')} onClick={() => setIndex(1 - index)}>
              <span>{index + 1} / 2</span>
              <ChevronRight size={18} />
            </button>
          )}
        </div>
        <div className="xs-copy">
          <div className="xs-author">
            {note ? <VideoAvatar index={note.avatar} /> : <Brand name={item.author} />}
            {item.author}
            <small>{ago}</small>
          </div>
          <h2>{item.title}</h2>
          {item.body !== item.title && <p>{item.body}</p>}
          {note && (
            <>
              <div className="xs-links">
                {note.tags.map((tag) => (
                  <button key={tag} onClick={() => browser.go({ site: 'notes', query: tag })}>
                    #{tag}
                  </button>
                ))}
              </div>
              <div className="xs-actions">
                <button
                  data-note-like
                  aria-pressed={liked}
                  aria-label={t('bvLikes')}
                  onClick={() => mark(1)}
                >
                  <Heart size={22} fill={liked ? 'currentColor' : 'none'} />
                  {(note.likes + Number(liked)).toLocaleString()}
                </button>
                <MessageCircle size={20} />
                {t('bvComments')} {note.comments.length}
              </div>
              {note.comments.map(([name, body], i) => (
                <div key={name} className="xs-comment" data-note-comment>
                  <VideoAvatar
                    index={name === item.author ? note.avatar : (note.avatar + (i + 1) * 7) % 36}
                  />
                  <div>
                    <small>
                      {name}
                      {name === item.author && <b>{t('xhsAuthor')}</b>}
                    </small>
                    <p>{body}</p>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </article>
      <h3 className="xs-group">{t('netRelated')}</h3>
      <div className="xs-others">
        {others.map((entry) => (
          <Card key={entry.id} item={entry} browser={browser} />
        ))}
      </div>
    </div>
  );
}

export function Notes({ browser, entries, world, search }: Props) {
  const t = useWords();
  const { page, go } = browser;
  const item = entries.find((entry) => entry.id === page.article);
  const active = page.query || item ? null : (page.filter ?? 'all');
  return (
    <div className="xs-site" data-website="notes">
      <header className="xs-top">
        <div className="xs-limit">
          <button className="xs-logo" onClick={() => go({ site: 'notes' })}>
            <span className="wn-mark" data-mark="notes" aria-hidden="true" />
            {sites.notes.name}
          </button>
          {search}
          <div className="xs-user">
            <Brand name={world.company} />
            <span>{world.company}</span>
          </div>
        </div>
      </header>
      <div className="xs-limit xs-layout">
        <nav className="xs-nav">
          {menu.map(([id, label, icon]) => (
            <button
              key={id}
              title={t(label)}
              data-topic={id}
              aria-label={t(label)}
              aria-pressed={active === id}
              onClick={() => go(id === 'all' ? { site: 'notes' } : { site: 'notes', filter: id })}
            >
              <img className="wn-sticker" src={icon} alt="" width="22" />
              <span>{t(label)}</span>
            </button>
          ))}
        </nav>
        <div>
          {item ? (
            <Detail browser={browser} notes={entries} item={item} />
          ) : (
            <Browse browser={browser} notes={entries} />
          )}
        </div>
      </div>
    </div>
  );
}
