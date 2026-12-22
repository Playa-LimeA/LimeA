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
  ChevronLeft,
  ChevronRight,
  CirclePlay,
  MessageSquareText,
  RefreshCw,
  SquarePlay,
  TrendingUp,
  Video,
} from 'lucide-react';
import { Brand, useWords } from '../../panels';
import { sites, type Browser, type PublicWorld } from '../browser';
import type { Entry } from '../feed';
import { SiteMatches } from '../use-world-search';
import { AdSlot } from './ad-slots';
import { categories, videoImage } from './catalog';
import { Discussion, VideoAvatar } from './comments/discussion';
import './blibili.css';
import { picture } from '../../pack';

const homeIcon = picture('icons/home.svg');
const hotIcon = picture('icons/hot.svg');
const liveIcon = picture('icons/news.svg');

type Props = {
  browser: Browser;
  entries: Entry[];
  world: PublicWorld;
  search: ReactNode;
  sponsor?: ReactNode;
};
type Listing = Pick<Props, 'browser' | 'entries' | 'sponsor'>;
type CardProps = { item: Entry; browser: Browser };
const count = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });

function Header({ browser, world, search }: Omit<Props, 'entries'>) {
  const t = useWords();
  const { go, page } = browser;
  const home = () => go({ site: 'video' });
  const brand = (
    <button className="bv-logo" onClick={home}>
      <span className="wn-mark" data-mark="video" aria-hidden="true" />
      {sites.video.name}
    </button>
  );
  return (
    <header className="bv-head" data-banner={!page.article}>
      <div className="bv-top">
        <nav>
          {page.article && brand}
          <button data-video-home onClick={home}>
            <img src={homeIcon} width="20" alt="" />
            {t('bvHome')}
          </button>
          <button onClick={() => go({ site: 'video', filter: 'featured' })}>
            {t('netFeatured')}
          </button>
          <button onClick={() => go({ site: 'video', filter: 'ai' })}>{t('bvAI')}</button>
        </nav>
        {search}
        <div className="bv-user">
          <span>
            <TrendingUp size={16} />
            {t('netTraffic')} {world.heat.video}
          </span>
          <Brand name={world.company} />
          <button data-topic="own" onClick={() => go({ site: 'video', filter: 'own' })}>
            <Video size={17} />
            {t('bvPosts')}
          </button>
        </div>
      </div>
      {!page.article && <div className="bv-container">{brand}</div>}
    </header>
  );
}

function Channels({ browser, shuffle }: { browser: Browser; shuffle: () => void }) {
  const t = useWords();
  const { page, go } = browser;
  const active = page.query ? null : (page.filter ?? 'all');
  const channel = (filter: string) => ({
    'data-topic': filter,
    'aria-pressed': active === filter,
    onClick: () => go({ site: 'video', filter }),
  });
  return (
    <nav className="bv-channels">
      <button className="bv-round" {...channel('live')}>
        <span>
          <img src={liveIcon} width="26" alt="" />
        </span>
        {t('bvNow')}
      </button>
      <button className="bv-round" {...channel('hot')}>
        <span>
          <img src={hotIcon} width="26" alt="" />
        </span>
        {t('bvTrending')}
      </button>
      <div>
        <button {...channel('all')}>{t('netPopular')}</button>
        {Object.entries(categories).map(([key, label]) => (
          <button key={key} {...channel(key)}>
            {t(label)}
          </button>
        ))}
      </div>
      {active === 'all' && (
        <button className="bv-shuffle" data-shuffle onClick={shuffle}>
          <RefreshCw size={15} />
          {t('bvShuffle')}
        </button>
      )}
    </nav>
  );
}

function Stats({ item }: { item: Entry }) {
  const t = useWords();
  const { video } = item;
  if (!video) return <span>{t('day', { n: item.day })}</span>;
  return (
    <>
      <span title={t('bvViews')}>
        <SquarePlay size={15} />
        {count.format(video.views)}
      </span>
      <span title={t('bvDanmaku')}>
        <MessageSquareText size={14} />
        {count.format(video.danmaku)}
      </span>
      <time>{video.duration}</time>
    </>
  );
}

function Card({ item, browser }: CardProps) {
  const t = useWords();
  return (
    <button
      className="bv-card"
      data-entry={item.id}
      data-category={item.video?.category ?? 'live'}
      onClick={() => browser.go({ site: 'video', article: item.id })}
    >
      <span className="bv-cover">
        <img src={videoImage(item)} alt="" draggable={false} />
        {!item.video && (
          <span className="bv-stamp">{item.mine ? t('bvPosts') : t('netPublic')}</span>
        )}
        <span className="bv-stats">
          <Stats item={item} />
        </span>
      </span>
      <span className="bv-info">
        <span className="bv-title" title={item.title}>
          {item.title}
        </span>
        <span className="bv-author">
          <i>UP</i>
          {item.author}
        </span>
      </span>
    </button>
  );
}

function Spotlight({
  browser,
  item,
  slides,
  slide,
  select,
}: CardProps & { slides: Entry[]; slide: number; select: (n: number) => void }) {
  const t = useWords();
  return (
    <section className="bv-feature">
      <button
        className="bv-lead"
        data-entry={item.id}
        onClick={() => browser.go({ site: 'video', article: item.id })}
      >
        <span className="bv-cover">
          <img src={videoImage(item)} alt="" draggable={false} />
        </span>
        <span className="bv-caption">{item.title}</span>
      </button>
      <div className="bv-dots">
        {slides.map((v, i) => (
          <button
            key={v.id}
            aria-label={v.title}
            aria-pressed={slide === i}
            onClick={() => select(i)}
          />
        ))}
      </div>
      <div className="bv-arrows">
        <button
          data-carousel="prev"
          aria-label={t('bvPrev')}
          onClick={() => select((slide + slides.length - 1) % slides.length)}
        >
          <ChevronLeft size={17} />
        </button>
        <button
          data-carousel="next"
          aria-label={t('bvNext')}
          onClick={() => select((slide + 1) % slides.length)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  );
}

function recommendations(entries: Entry[], head: Entry, offset: number) {
  const picks = entries.filter((e) => e.video && e !== head);
  const first = offset % picks.length;
  const mixed = [...picks.slice(first), ...picks.slice(0, first)];
  // 保留新发布的作品在首屏，其余动态可在「动态」分区完整查看。
  const latest = entries.filter((e) => e.day).slice(0, 4);
  latest.forEach((item, i) => mixed.splice(i === 0 && item.post ? 0 : 3 + i * 5, 0, item));
  return mixed;
}

// 前进和后退复用同一条浏览记录。重新打开同一地址会得到新的页面对象。
const positions = new WeakMap<Browser['page'], { top: number; slide: number; offset: number }>();

function Browse({ browser, entries, sponsor }: Listing) {
  const t = useWords();
  const { page } = browser;
  const list = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => positions.get(page));
  const [slide, setSlide] = useState(saved?.slide ?? 0);
  const [offset, setOffset] = useState(saved?.offset ?? 0);
  const remember = useEffectEvent((top: number) => {
    positions.set(page, { top, slide, offset });
  });
  useLayoutEffect(() => {
    const surface = list.current?.closest('.wn-surface');
    if (!surface) return;
    if (saved) surface.scrollTop = saved.top;
    return () => remember(surface.scrollTop);
  }, [page, saved]);
  const { filter = 'all', query } = page;
  const matches = useContext(SiteMatches);
  const home = !query && filter === 'all';
  const slides = entries.filter((e) => e.video).slice(0, 5);
  const lead = slides[slide];
  const visible =
    home && lead
      ? recommendations(entries, lead, offset)
      : query
        ? matches
        : entries.filter((item) => {
            if (filter === 'own') return item.mine;
            if (filter === 'live') return !!item.day;
            if (filter === 'hot' || filter === 'featured') return !!item.video;
            return item.video?.category === filter;
          });
  if (filter === 'hot') visible.sort((a, b) => (b.video?.views ?? 0) - (a.video?.views ?? 0));
  return (
    <div className="bv-container" ref={list}>
      <Channels browser={browser} shuffle={() => setOffset((n) => n + 5)} />
      {query && (
        <h3>
          {t('netFind')} · {query}
        </h3>
      )}
      {filter === 'own' && (
        <h3>
          {t('bvPosts')} · {visible.length}
        </h3>
      )}
      {filter === 'featured' && <h3>{t('netFeatured')}</h3>}
      <div className="bv-grid">
        {home && lead && (
          <Spotlight
            browser={browser}
            item={lead}
            slides={slides}
            slide={slide}
            select={setSlide}
          />
        )}
        {visible.map((item, index) => (
          <Fragment key={item.id}>
            <Card item={item} browser={browser} />
            {home && index === 2 && (sponsor ?? <AdSlot slot="home-feed" />)}
          </Fragment>
        ))}
      </div>
      {!visible.length && (
        <p className="bv-empty">{filter === 'own' ? t('netNoPosts') : t('netNone')}</p>
      )}
    </div>
  );
}

function Detail({ item, browser, entries }: Listing & { item: Entry }) {
  const t = useWords();
  const [show, setShow] = useState(true);
  const { video } = item;
  const similar = entries.filter((e) => e.id !== item.id);
  const score = (e: Entry) =>
    Number(!!video?.series && e.video?.series === video.series) * 4 +
    Number(!!e.video && e.video.category === video?.category) * 2 +
    Number(e.author === item.author);
  const related = similar.sort((a, b) => score(b) - score(a)).slice(0, 7);
  return (
    <div className="bv-container bv-detail" data-article={item.id}>
      <article>
        <h2>{item.title}</h2>
        <div className="bv-meta">
          <Stats item={item} />
        </div>
        <div className="bv-screen">
          <img src={videoImage(item)} alt={item.title} />
          {show &&
            video?.lines.map((line) => (
              <span key={line} data-comment>
                {line}
              </span>
            ))}
        </div>
        <div className="bv-strip">
          <span>
            <CirclePlay size={17} />
            {video ? t('bvPreview') : t('netBrief')}
          </span>
          {video && (
            <button data-danmaku aria-pressed={show} onClick={() => setShow(!show)}>
              <MessageSquareText size={17} />
              {t('bvDanmaku')}
              <i />
            </button>
          )}
        </div>
        {item.body !== item.title && (
          <>
            <h3>{t('bvIntro')}</h3>
            <p>{item.body}</p>
          </>
        )}
        <AdSlot slot="detail-banner" />
        {video && <Discussion videoId={item.id} author={item.author} avatar={video.avatar} />}
      </article>
      <aside data-related>
        <div className="bv-profile">
          {video ? <VideoAvatar index={video.avatar} /> : <Brand name={item.author} />}
          <div>
            <b>{item.author}</b>
            <span>{video ? t(categories[video.category]) : t('netPublic')}</span>
          </div>
        </div>
        <h3>{t('netRelated')}</h3>
        {related.map((entry, index) => (
          <Fragment key={entry.id}>
            <Card browser={browser} item={entry} />
            {index === 0 && <AdSlot slot="detail-related" />}
          </Fragment>
        ))}
      </aside>
    </div>
  );
}

export function Blibili({ browser, world, entries, search, sponsor }: Props) {
  const article = browser.page.article;
  const item = article ? entries.find((entry) => entry.id === article) : undefined;
  return (
    <div className="bv-site" data-website="video">
      <Header browser={browser} world={world} search={search} />
      {item ? (
        <Detail browser={browser} entries={entries} item={item} />
      ) : (
        <Browse browser={browser} entries={entries} sponsor={sponsor} />
      )}
    </div>
  );
}
