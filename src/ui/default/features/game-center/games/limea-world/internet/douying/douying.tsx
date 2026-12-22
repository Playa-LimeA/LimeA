import {
  Fragment,
  type ReactNode,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Heart,
  MessageCircle,
} from 'lucide-react';
import { Brand, useWords } from '../../panels';
import type { Browser, PublicWorld } from '../browser';
import type { Entry } from '../feed';
import { SiteMatches } from '../use-world-search';
import { videoImage } from '../blibili/catalog';
import { useReaction } from '../reactions';
import { VideoAvatar } from '../blibili/comments/discussion';
import { topics } from './catalog';
import './douying.css';
import { picture } from '../../pack';

const featured = picture('icons/studio.svg');
const hotIcon = picture('icons/hot.svg');
const aiIcon = picture('icons/assistant.svg');
const live = picture('icons/news.svg');
const person = picture('icons/person.svg');
const coast = picture('internet/forum/photos/coast.webp');
const render = picture('internet/blibili/covers/cloud-render.webp');

type Props = { browser: Browser; entries: Entry[]; world: PublicWorld; search: ReactNode };
type Listing = Pick<Props, 'browser' | 'entries'>;
type CardProps = { item: Entry; browser: Browser };
const count = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const nav = [
  ['featured', 'dyFeatured', featured],
  ['hot', 'dyHot', hotIcon],
  ['ai', 'dyAI', aiIcon],
  ['live', 'dyActive', live],
  ['own', 'dyOwn', person],
] as const;

function openEntry(browser: Browser, item: Entry) {
  browser.go({ site: item.site, article: item.id });
}

function Promo({ slot }: { slot: 'douying-feed' | 'douying-side' }) {
  const t = useWords();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const side = slot === 'douying-side';
  return (
    <div className="dy-ad" data-ad-slot={slot} data-product={side ? 'baidu-maps' : 'cloud-render'}>
      <div className="dy-art">
        <img alt="" src={side ? coast : render} onError={() => setHidden(true)} />
        <small>{t('bvAd')}</small>
      </div>
      <span>{t(side ? 'dyPromo' : 'dyOffer')}</span>
    </div>
  );
}

function Author({ item }: { item: Entry }) {
  const t = useWords();
  const n = item.short?.minutes;
  const age =
    n == null
      ? t('day', { n: item.day ?? 1 })
      : n < 60
        ? t('bvMinutes', { n })
        : n < 1440
          ? t('bvHours', { n: Math.floor(n / 60) })
          : t('bvDays', { n: Math.floor(n / 1440) });
  return (
    <span className="dy-author">
      @ {item.author} · {age}
    </span>
  );
}

function Card({ item, browser }: CardProps) {
  const t = useWords();
  const clip = item.short;
  const { liked } = useReaction(clip);
  return (
    <button
      className="dy-card"
      data-entry={item.id}
      data-category={clip?.topic ?? 'live'}
      onClick={() => openEntry(browser, item)}
    >
      <span className="dy-art">
        <img src={clip?.image ?? videoImage(item)} alt="" draggable={false} />
        <span className="dy-stats">
          {clip ? (
            <>
              <Heart size={14} fill={liked ? '#ff3658' : 'none'} />
              {count.format(clip.likes + Number(liked))}
              <time>{clip.duration}</time>
            </>
          ) : item.post ? (
            t('netUser')
          ) : (
            t('dyViewSource')
          )}
        </span>
      </span>
      <span className="dy-title" title={item.title}>
        {item.title}
        {clip?.tags.map((tag) => ' #' + tag)}
      </span>
      <Author item={item} />
    </button>
  );
}

function Lead({ item, browser, move }: { move: (delta: number) => void } & CardProps) {
  const t = useWords();
  return (
    <div className="dy-hero">
      <button className="dy-lead" data-entry={item.id} onClick={() => openEntry(browser, item)}>
        <img src={item.short?.image} alt="" draggable={false} />
        <span className="dy-label">
          <Author item={item} />
          <strong>{item.title}</strong>
          <span>
            {t('dyPreview')} · {item.short?.duration}
          </span>
        </span>
      </button>
      <div className="dy-arrows">
        <button aria-label={t('dyPrev')} data-short-slide="prev" onClick={() => move(-1)}>
          <ChevronLeft size={18} />
        </button>
        <button aria-label={t('dyNext')} data-short-slide="next" onClick={() => move(1)}>
          <ChevronRight size={18} />
        </button>
      </div>
    </div>
  );
}

const positions = new WeakMap<Browser['page'], { top: number; slide: number }>();

function Browse({ entries, browser }: Listing) {
  const t = useWords();
  const { page, go } = browser;
  const { query, filter = 'all' } = page;
  const matches = useContext(SiteMatches);
  const home = !query && (filter === 'all' || filter === 'featured');
  const list = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => positions.get(page));
  const [slide, setSlide] = useState(saved?.slide ?? 0);
  const remember = useEffectEvent((top: number) => {
    positions.set(page, { top, slide });
  });
  useLayoutEffect(() => {
    const surface = list.current?.closest('.wn-surface');
    if (!surface) return;
    if (saved) surface.scrollTop = saved.top;
    return () => remember(surface.scrollTop);
  }, [page, saved]);
  const visible = query
    ? matches
    : entries.filter((item) => {
        if (home) return !!item.short;
        if (filter === 'hot') return !!item.short;
        if (filter === 'ai') return item.short?.tags.some((tag) => tag.startsWith('AI'));
        if (filter === 'live') return !!item.day;
        if (filter === 'own') return item.mine;
        return item.short?.topic === filter;
      });
  if (filter === 'hot') visible.sort((a, b) => (b.short?.likes ?? 0) - (a.short?.likes ?? 0));
  const slideCount = Math.min(5, visible.length);
  const lead = home ? visible[slide] : undefined;
  if (lead) {
    visible.splice(slide, 1);
    const recent = entries.filter((e) => e.day).slice(0, 2);
    visible.splice(recent[0]?.post ? 0 : 7, 0, ...recent);
  }
  const empty = filter === 'own' ? 'netNoPosts' : filter === 'live' ? 'dyNoUpdates' : 'netNone';
  return (
    <div ref={list}>
      <nav className="dy-tabs">
        {Object.entries({ all: 'dyAll', ...topics } as const).map(([topic, label]) => (
          <button
            key={topic}
            data-topic={topic}
            aria-pressed={!query && (home ? topic === 'all' : filter === topic)}
            onClick={() => go({ site: 'shorts', filter: topic })}
          >
            {t(label)}
          </button>
        ))}
      </nav>
      {query && (
        <h3 className="dy-find">
          {t('netFind')} · {query}
        </h3>
      )}
      <div className="dy-grid">
        {lead && (
          <Lead
            item={lead}
            browser={browser}
            move={(delta) => setSlide((n) => (n + delta + slideCount) % slideCount)}
          />
        )}
        {visible.map((item, i) => (
          <Fragment key={item.id}>
            <Card item={item} browser={browser} />
            {home && i === 5 && <Promo slot="douying-feed" />}
          </Fragment>
        ))}
      </div>
      {!visible.length && !lead && <p className="dy-empty">{t(empty)}</p>}
    </div>
  );
}

function Detail({ browser, entries, item }: Listing & { item: Entry }) {
  const t = useWords();
  const { liked, mark } = useReaction(item.short);
  const clip = item.short;
  const clips = entries.filter((e) => e.site === 'shorts');
  const index = clips.indexOf(item);
  const step = (delta: number) => {
    const next = clips[(index + delta + clips.length) % clips.length];
    if (next) openEntry(browser, next);
  };
  const related = clips
    .filter((other) => item.id !== other.id)
    .sort((a, b) => Number(b.short?.topic === clip?.topic) - Number(a.short?.topic === clip?.topic))
    .slice(0, 4);
  const back = () => (browser.canBack ? browser.step(-1) : browser.go({ site: 'shorts' }));
  return (
    <div className="dy-detail" data-article={item.id}>
      <article>
        <div className="dy-tools">
          <button onClick={back}>
            <ArrowLeft size={16} />
            {t('dyBack')}
          </button>
          {item.site === 'shorts' && (
            <>
              <button data-short-step="prev" onClick={() => step(-1)}>
                <ChevronLeft size={16} />
                {t('dyPrev')}
              </button>
              <button data-short-step="next" onClick={() => step(1)}>
                {t('dyNext')}
                <ChevronRight size={16} />
              </button>
            </>
          )}
        </div>
        <div className="dy-art">
          <img src={clip?.image ?? videoImage(item)} alt={item.title} />
          <span className="dy-stats">
            {item.site === 'shorts' ? t('dyPreview') : t('netBrief')}
            <time>{clip?.duration}</time>
          </span>
        </div>
        <div className="dy-meta">
          <Author item={item} />
          {clip ? (
            <button
              data-short-like
              aria-label={t(liked ? 'dyUnlike' : 'dyLike')}
              aria-pressed={liked}
              onClick={() => mark(1)}
            >
              <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
              {(clip.likes + Number(liked)).toLocaleString()}
            </button>
          ) : item.site === 'video' ? (
            <button onClick={() => openEntry(browser, item)}>{t('dyViewSource')}</button>
          ) : null}
        </div>
        <h2>{item.title}</h2>
        {item.body !== item.title && <p>{item.body}</p>}
        {clip && (
          <>
            <div className="dy-tags">
              {clip.tags.map((tag) => (
                <button key={tag} onClick={() => browser.go({ site: 'shorts', query: tag })}>
                  #{tag}
                </button>
              ))}
            </div>
            <h3 className="dy-comment-label">
              <MessageCircle size={17} />
              {t('dyComment')} {clip.comments.length}
            </h3>
            {clip.comments.map(([name, text], i) => (
              <div data-short-comment className="dy-comment" key={name}>
                <VideoAvatar index={(index + 7 * i) % 36} />
                <div>
                  <span>{name}</span>
                  <p>{text}</p>
                </div>
              </div>
            ))}
          </>
        )}
      </article>
      <aside data-related>
        <h3>{t('dyRelated')}</h3>
        {related.map((entry) => (
          <Card key={entry.id} item={entry} browser={browser} />
        ))}
      </aside>
    </div>
  );
}

export function Douying({ browser, world, entries, search }: Props) {
  const t = useWords();
  const { page, go } = browser;
  const item = page.article ? entries.find((e) => e.id === page.article) : undefined;
  const active =
    item || page.query ? null : page.filter === 'all' || !page.filter ? 'featured' : page.filter;
  return (
    <div className="dy-site" data-website="shorts">
      <aside className="dy-rail">
        <button className="dy-logo" onClick={() => go({ site: 'shorts' })}>
          <span className="wn-mark" data-mark="shorts" aria-hidden="true" />
          {t('dyBrand')}
        </button>
        <nav>
          {nav.map(([id, label, icon]) => (
            <button
              key={id}
              data-topic={id}
              aria-pressed={active === id}
              onClick={() => go({ site: 'shorts', filter: id })}
            >
              <img className="wn-sticker" src={icon} alt="" width="22" />
              {t(label)}
            </button>
          ))}
        </nav>
        {active === 'featured' && <Promo slot="douying-side" />}
      </aside>
      <div className="dy-main">
        <header className="dy-head">
          {search}
          <button onClick={() => go({ site: 'shorts', filter: 'own' })} title={world.company}>
            <Clapperboard size={17} />
            {t('dyOwn')}
            <Brand name={world.company} />
          </button>
        </header>
        {item ? (
          <Detail item={item} browser={browser} entries={entries} />
        ) : (
          <Browse browser={browser} entries={entries} />
        )}
      </div>
    </div>
  );
}
