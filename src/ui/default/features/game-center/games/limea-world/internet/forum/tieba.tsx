import {
  type ReactNode,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ChevronRight, CirclePlay, Flame, RefreshCw } from 'lucide-react';
import ai from '../../icons/assistant.svg?url';
import anime from '../../icons/anime.svg?url';
import games from '../../icons/games.svg?url';
import chip from '../../icons/tools.svg?url';
import studio from '../../icons/market.svg?url';
import paper from '../../icons/asset-starter.svg?url';
import photo from '../../icons/camera.svg?url';
import street from '../../icons/city.svg?url';
import audio from '../../icons/audio.svg?url';
import house from '../../icons/home.svg?url';
import own from '../../icons/person.svg?url';
import { Brand, useWords } from '../../panels';
import { sites, type Browser, type PublicWorld } from '../browser';
import type { Entry } from '../feed';
import { SiteMatches } from '../use-world-search';
import { videoEntries } from '../blibili/catalog';
import { boardOf, boards, recommendations } from './catalog';
import { compact, PostCard } from './posts';
import { Thread } from './thread';
import type { Board } from './types';
import coast from './photos/coast.webp?url';
import './tieba.css';
import './thread.css';

type Props = { browser: Browser; entries: Entry[]; world: PublicWorld; search: ReactNode };
const icons = { ai, anime, games, chip, studio, paper, photo, street, audio };
const tabs = { all: 'netPopular', hot: 'tbHot', new: 'netNew', live: 'tbLive' } as const;
const positions = new WeakMap<Browser['page'], { top: number; offset: number }>();

function Header({ browser, world, search }: Omit<Props, 'entries'>) {
  const t = useWords();
  return (
    <header className="tb-mast">
      <div className="tb-wrap">
        <button className="tb-logo" onClick={() => browser.go({ site: 'forum' })}>
          <span className="wn-mark" data-mark="forum" aria-hidden="true" />
          {sites.forum.name}
        </button>
        {search}
        <div className="tb-traffic">
          <Flame size={17} />
          {t('netTraffic')} <b>{world.heat.forum}</b>
          <Brand name={world.company} />
        </div>
      </div>
    </header>
  );
}

function Sidebar({ world, browser, entries }: Omit<Props, 'search'>) {
  const t = useWords();
  const active =
    browser.page.query || browser.page.article ? undefined : (browser.page.filter ?? 'all');
  const nav = (filter: string) => ({
    'data-topic': filter,
    'aria-pressed': active === filter,
    onClick: () => browser.go({ site: 'forum', filter }),
  });
  return (
    <aside className="tb-left">
      <section className="tb-panel tb-profile">
        <Brand name={world.company} />
        <b>{world.company}</b>
        <div>
          <span>
            <strong>{world.followers.toLocaleString()}</strong>
            {t('followers')}
          </span>
          <span>
            <strong>{entries.filter((item) => item.mine).length}</strong>
            {t('netReleases')}
          </span>
        </div>
      </section>
      <nav className="tb-panel tb-nav">
        <button {...nav('all')}>
          <img src={house} alt="" />
          {t('tbBars')}
        </button>
        <button {...nav('own')}>
          <img src={own} alt="" />
          {t('netUser')}
        </button>
        <h4>{t('tbBoards')}</h4>
        {(Object.keys(boards) as Board[]).map((id) => {
          return (
            <button key={id} {...nav(id)}>
              <img src={icons[id]} alt="" />
              {t(boards[id])}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

function Rail({ browser, hot, item }: { browser: Browser; hot: Entry[]; item: Entry | undefined }) {
  const t = useWords();
  const [hideAd, setHideAd] = useState(false);
  const ranked = hot.filter((e) => e !== item);
  const related = item ? ranked.filter((e) => boardOf(e) === boardOf(item)) : ranked;
  const videoIds = new Set(
    related
      .map((e) => e.thread?.video)
      .filter((id) => id !== undefined && id !== item?.thread?.video),
  );
  const picks = Array.from(videoIds)
    .slice(0, 3)
    .flatMap((id) => videoEntries.filter((v) => v.id === 'guide-' + id));
  return (
    <aside className="tb-right">
      <section className="tb-panel tb-rank">
        <h3>
          <Flame size={20} fill="currentColor" />
          {item ? t('tbMore') : t('tbTrending')}
        </h3>
        {related.slice(0, 8).map((e, i) => (
          <button
            key={e.id}
            data-rank={i + 1}
            onClick={() => browser.go({ site: 'forum', article: e.id })}
            title={e.title}
          >
            <i>{i + 1}</i>
            <span>{e.thread?.topic ?? e.title}</span>
            {i < 2 && <small>{t('tbHotTag')}</small>}
          </button>
        ))}
      </section>
      {!hideAd && (
        <div className="tb-sponsor" data-ad-slot="forum-sidebar" data-product="baidu-maps">
          <img src={coast} alt={t('tbCoast')} onError={() => setHideAd(true)} />
          <small>{t('bvAd')}</small>
        </div>
      )}
      {picks.length > 0 && (
        <section className="tb-panel tb-watch">
          <h3>
            <CirclePlay size={18} />
            {t('tbVideo')}
          </h3>
          {picks.map((v) => (
            <button key={v.id} onClick={() => browser.go({ site: 'video', article: v.id })}>
              <img src={v.video.image} alt="" />
              <span>
                <b>{v.title}</b>
                <small>Blibili · {compact.format(v.video.views)}</small>
              </span>
            </button>
          ))}
        </section>
      )}
    </aside>
  );
}

function Listing({
  browser,
  entries,
  hot,
  offset,
  shuffle,
}: Pick<Props, 'browser' | 'entries'> & { hot: Entry[]; offset: number; shuffle: () => void }) {
  const t = useWords();
  const { page, go } = browser;
  const { query, filter = 'all' } = page;
  const matches = useContext(SiteMatches);
  const selected = (Object.keys(boards) as Board[]).find((id) => id === filter);
  function posts() {
    if (query) return matches;
    if (selected) return entries.filter((e) => boardOf(e) === selected);
    if (filter === 'own') return entries.filter((e) => e.mine);
    if (filter === 'live') return entries.filter((e) => e.day);
    if (filter === 'hot') return hot;
    if (filter === 'new')
      return [...entries].sort((a, b) => (a.thread?.minutes ?? 0) - (b.thread?.minutes ?? 0));
    return recommendations(entries, offset);
  }
  const visible = posts();
  const section = query
    ? t('netFind') + ' · ' + query
    : selected
      ? t(boards[selected])
      : filter === 'own'
        ? t('netUser')
        : null;
  return (
    <div className="tb-main">
      <div className="tb-panel tb-tabs">
        {section ? (
          <>
            <button onClick={() => go({ site: 'forum' })}>
              {t('bvHome')}
              <ChevronRight size={14} />
            </button>
            <h3>{section}</h3>
            <small>{t('tbBoardPosts', { n: visible.length })}</small>
          </>
        ) : (
          <>
            {Object.entries(tabs).map(([id, label]) => (
              <button
                data-tab={id}
                data-topic={id === 'all' ? undefined : id}
                key={id}
                aria-pressed={filter === id}
                onClick={() => go({ site: 'forum', filter: id })}
              >
                {t(label)}
              </button>
            ))}
            {filter === 'all' && (
              <button data-tb-shuffle onClick={shuffle}>
                <RefreshCw size={14} />
                {t('bvShuffle')}
              </button>
            )}
          </>
        )}
      </div>
      <div className="wn-posts">
        {visible.map((item) => (
          <PostCard key={item.id} item={item} browser={browser} />
        ))}
        {!visible.length && (
          <p className="tb-panel tb-empty">{filter === 'own' ? t('netNoPosts') : t('netNone')}</p>
        )}
      </div>
    </div>
  );
}

export function Tieba({ browser, entries, world, search }: Props) {
  const { page } = browser;
  const root = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => positions.get(page));
  const [offset, setOffset] = useState(saved?.offset ?? 0);
  const remember = useEffectEvent((top: number) => {
    positions.set(page, { top, offset });
  });
  useLayoutEffect(() => {
    const surface = root.current?.closest('.wn-surface');
    if (!surface) return;
    if (saved) surface.scrollTop = saved.top;
    return () => remember(surface.scrollTop);
  }, [page, saved]);
  const item = page.article ? entries.find((e) => e.id === page.article) : undefined;
  const hot = entries
    .filter((e) => e.thread)
    .sort((a, b) => (b.thread?.views ?? 0) - (a.thread?.views ?? 0));
  return (
    <div className="tb-site" data-website="forum" ref={root}>
      <Header browser={browser} world={world} search={search} />
      <div className="tb-wrap tb-layout">
        <Sidebar browser={browser} world={world} entries={entries} />
        {item ? (
          <Thread item={item} browser={browser} />
        ) : (
          <Listing
            browser={browser}
            entries={entries}
            hot={hot}
            offset={offset}
            shuffle={() => setOffset((n) => n + 5)}
          />
        )}
        <Rail browser={browser} hot={hot} item={item} />
      </div>
    </div>
  );
}
