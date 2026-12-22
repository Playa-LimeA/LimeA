import { useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search, ChevronRight, Globe2, ArrowUpRight } from 'lucide-react';
import { Brand, useWords } from '../panels';
import {
  type Browser,
  type PublicWorld,
  type Site,
  sites,
  shortcuts,
  address,
  navigate,
} from './browser';
import { Cover } from './art';
import { type Entry, feed } from './feed';
import { Directory, hosts, LocalPage, webEntries } from './web';
import { SiteMatches, useInterests, useWorldSearch } from './use-world-search';
import { highlight, type SearchHit } from './search';
import { Blibili } from './blibili/blibili';
import { videoImage } from './blibili/catalog';
import { Tieba } from './forum/tieba';
import { Douying } from './douying/douying';
import { Notes } from './notes/notes';
import { Zhihu } from './zhihu/zhihu';
import { BrowserReactions } from './reactions';
import './internet.css';
import { picture } from '../pack';

const edgeIcon = picture('icons/edge.svg');
const competitionIcon = picture('icons/competition.svg');
const projectsIcon = picture('icons/projects-folder.svg');
const assetsIcon = picture('icons/asset-library.svg');
const homeIcon = picture('icons/home.svg');
const desktopIcon = picture('icons/market.svg');

type Props = { browser: Browser; world: PublicWorld };
type View = Props & {
  entries: Entry[];
  matching: SearchHit<Entry>[];
  clear: () => void;
  personalized: boolean;
};

function Mark({ id }: { id: Site }) {
  return <span className="wn-mark" data-mark={id} aria-hidden="true" />;
}
function Links({ browser }: { browser: Browser }) {
  const t = useWords();
  return (
    <nav className="wn-links" aria-label={t('netLinks')}>
      {shortcuts.map((id) => (
        <button key={id} data-site={id} onClick={() => browser.go({ site: id })}>
          <Mark id={id} />
          {sites[id].name}
        </button>
      ))}
    </nav>
  );
}
type DesktopActions = { onProjects: () => void; onAssets: () => void };
function Desktop({ browser, onProjects, onAssets }: { browser: Browser } & DesktopActions) {
  const t = useWords();
  return (
    <>
      <div className="wn-coast" aria-hidden="true">
        <div className="wn-postcard" />
      </div>
      <div className="wn-icons">
        <button data-app="edge" onClick={() => browser.go({ site: 'edge' })}>
          <img src={edgeIcon} alt="" draggable={false} />
          <span>Edge</span>
        </button>
        <button data-app="market" onClick={() => browser.go({ site: 'edge', filter: 'overview' })}>
          <img src={competitionIcon} alt="" draggable={false} />
          <span>{t('netHeat')}</span>
        </button>
        <button data-app="projects" onClick={onProjects}>
          <img src={projectsIcon} alt="" draggable={false} />
          <span>{t('projects')}</span>
        </button>
        <button data-app="assets" onClick={onAssets}>
          <img src={assetsIcon} alt="" draggable={false} />
          <span>{t('assets')}</span>
        </button>
      </div>
    </>
  );
}
function SearchBox({ browser, global = false }: { browser: Browser; global?: boolean }) {
  const t = useWords();
  const [text, setText] = useState(browser.page.query ?? '');
  const label = global ? t('netQuery') : t('netInSite');
  return (
    <form
      className="wn-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        browser.go(
          global ? navigate(text, hosts) : { site: browser.page.site, query: text.trim() },
        );
      }}
    >
      <input
        aria-label={label}
        placeholder={label}
        maxLength={140}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" aria-label={t('netSearch')}>
        <Search size={17} />
      </button>
    </form>
  );
}
function Toolbar({ browser }: { browser: Browser }) {
  const t = useWords();
  const { page, step, canBack, canForward, go, reset } = browser;
  const url = address(page);
  const [text, setText] = useState(url);
  return (
    <div className="wn-bar">
      <span className="wn-tab">
        <img src={edgeIcon} width={21} height={21} alt="" draggable={false} />
        Edge
      </span>
      <button
        aria-label={t('netBack')}
        data-browser="back"
        disabled={!canBack}
        onClick={() => step(-1)}
      >
        <ArrowLeft size={17} />
      </button>
      <button
        aria-label={t('netNext')}
        data-browser="next"
        disabled={!canForward}
        onClick={() => step(1)}
      >
        <ArrowRight size={17} />
      </button>
      <button aria-label={t('netHome')} data-browser="home" onClick={() => go({ site: 'edge' })}>
        <img src={homeIcon} width="19" alt="" />
      </button>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() !== url) go(navigate(text, hosts));
        }}
      >
        <Globe2 size={14} />
        <input
          data-browser="address"
          aria-label={t('netAddress')}
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setText(e.target.value)}
          maxLength={2048}
          spellCheck={false}
        />
        <button aria-label={t('netOpen')}>
          <ArrowRight size={15} />
        </button>
      </form>
      <button
        data-browser="close"
        aria-label={t('netDesk')}
        title={t('netDesk')}
        onClick={() => reset()}
      >
        <img src={desktopIcon} width="20" alt="" />
      </button>
    </div>
  );
}
function EntryButton({
  item,
  browser,
  hit,
}: {
  item: Entry;
  browser: Browser;
  hit?: SearchHit<Entry>;
}) {
  const t = useWords();
  const image =
    item.post?.image ??
    item.short?.image ??
    item.note?.image ??
    item.question?.image ??
    item.thread?.images?.[0] ??
    (item.site === 'video' ? videoImage(item) : undefined);
  const { author, body } = hit?.preview ?? item;
  const summary = body.startsWith(item.title)
    ? body.slice(item.title.length).replace(/^[，、。？！\s]+/, '')
    : body;
  function marked(text: string, excerpt = false) {
    if (!hit) return text;
    return highlight(text, hit.terms, excerpt).map((part, i) =>
      part.match ? <mark key={i}>{part.text}</mark> : part.text,
    );
  }
  return (
    <button
      className="wn-card"
      data-entry={item.id}
      data-host={item.web?.host}
      onClick={() =>
        browser.go(
          item.web ? { site: 'edge', web: item.web.host } : { site: item.site, article: item.id },
        )
      }
    >
      {item.web && (
        <img className="wn-site-logo" width="54" height="54" src={item.web.icon} alt="" />
      )}
      {!item.web && (!item.post || image) && (
        <div className="wn-thumb">
          {image ? (
            <img className="wn-cover" src={image} alt="" loading="lazy" />
          ) : item.note?.quote ? (
            <span className="wn-note-quote">{item.note.quote}</span>
          ) : (
            <Cover kind={item.cover} />
          )}
        </div>
      )}
      <div className="wn-copy">
        <small>
          {!item.web && <Mark id={item.site} />}
          <strong>{item.web?.category ?? sites[item.site].name}</strong>
          {author && author !== sites[item.site].name && <span>· {marked(author)}</span>}
          {item.day && <span>· {t('day', { n: item.day })}</span>}
        </small>
        <b>{marked(item.title)}</b>
        {summary && <p>{marked(summary, true)}</p>}
      </div>
    </button>
  );
}
function Overview({ world, browser, entries }: View) {
  const t = useWords();
  return (
    <div className="wn-results">
      <h2>{t('netHeat')}</h2>
      <div className="wn-metrics">
        {(['forum', 'video'] as const).map((id) => (
          <button key={id} onClick={() => browser.go({ site: id })}>
            <Mark id={id} />
            <span>
              <b>{t(id)}</b>
              <small>
                {t('netTraffic')} · {world.heat[id]}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {world.rivals.map((r, i) => (
          <button key={i} onClick={() => browser.go({ site: 'edge', query: r.name })}>
            <Brand name={r.name} />
            <span>
              <b>{r.name}</b>
              <small>
                {t('competition')} · {r.score}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
      </div>
      <h3>{t('netPublic')}</h3>
      {entries
        .filter((item) => item.day)
        .map((item) => (
          <EntryButton key={item.id} item={item} browser={browser} />
        ))}
    </div>
  );
}
function EdgeHome(props: View) {
  const { browser, world, matching, clear, personalized } = props;
  const t = useWords();
  const q = browser.page.query?.trim();
  const [limit, setLimit] = useState(30);
  const sources = new Map<Site, number>();
  for (const { item } of matching) sources.set(item.site, (sources.get(item.site) ?? 0) + 1);
  const keyword = q?.normalize('NFKC').toLowerCase();
  const hits =
    keyword && browser.page.filter !== 'web'
      ? shortcuts.filter((id) => {
          const site = sites[id];
          return (
            site.name.toLowerCase().includes(keyword) ||
            [site.host, ...site.alias.split(' ')].some((s) => s.toLowerCase().startsWith(keyword))
          );
        })
      : [];
  return (
    <div className="wn-home" data-results={!!q}>
      <div className="wn-wordmark">
        <img src={edgeIcon} alt="" draggable={false} />
        Edge
      </div>
      <SearchBox browser={browser} global />
      {!q ? (
        <>
          <Links browser={browser} />
          <button
            className="wn-preview"
            data-directory=""
            onClick={() => browser.go({ site: 'edge', filter: 'directory' })}
          >
            <span>
              <Globe2 size={18} />
              {t('netDirectory')}
            </span>
            {webEntries.length}
            <ChevronRight size={15} />
          </button>
          <button
            className="wn-preview"
            onClick={() => browser.go({ site: 'edge', filter: 'overview' })}
          >
            <span>
              <img src={competitionIcon} width="21" alt="" />
              {t('netHeat')}
            </span>
            {sites.video.name} {world.heat.video} · {sites.forum.name} {world.heat.forum}
            <ChevronRight size={15} />
          </button>
        </>
      ) : (
        <div className="wn-results">
          <small>
            {t('netFind')} ({matching.length + hits.length}) · {q}
          </small>
          {personalized && (
            <button className="wn-clear" data-clear-interests="" onClick={clear}>
              {t('netClearInterests')}
            </button>
          )}
          {sources.size > 1 && (
            <nav className="wn-sources" aria-label={t('netInSite')}>
              {sources.has('edge') && (
                <button
                  data-source="edge"
                  onClick={() => browser.go({ site: 'edge', filter: 'web', query: q! })}
                >
                  <Globe2 size={16} />
                  {t('netSites')} {sources.get('edge')}
                </button>
              )}
              {shortcuts
                .filter((site) => sources.has(site))
                .map((site) => (
                  <button
                    key={site}
                    data-source={site}
                    onClick={() => browser.go({ site, query: q })}
                  >
                    <Mark id={site} />
                    {sites[site].name} {sources.get(site)}
                    <ArrowUpRight size={13} />
                  </button>
                ))}
            </nav>
          )}
          {hits.map((id) => (
            <button className="wn-site-hit" key={id} onClick={() => browser.go({ site: id })}>
              <Mark id={id} />
              <b>{sites[id].name}</b>
              {sites[id].host}.world
              <ArrowUpRight size={16} />
            </button>
          ))}
          {matching.slice(0, limit).map((hit) => (
            <EntryButton key={hit.item.id} item={hit.item} browser={browser} hit={hit} />
          ))}
          {matching.length > limit && (
            <button className="wn-more" onClick={() => setLimit((n) => n + 30)}>
              {t('netMoreResults')}
            </button>
          )}
          {!matching.length && !hits.length && <p>{t('netNone')}</p>}
        </div>
      )}
    </div>
  );
}
function Website(props: View) {
  const { browser, entries, world } = props;
  const { page } = browser;
  const { site } = page;
  if (site === 'desktop') return null;
  if (site === 'edge') {
    const local = page.web && webEntries.find((item) => item.web?.host === page.web)?.web;
    if (local) return <LocalPage browser={browser} site={local} />;
    if (page.filter === 'directory') return <Directory browser={browser} />;
    if (page.filter === 'overview') return <Overview {...props} />;
    return <EdgeHome {...props} />;
  }
  // 市场动态可跨站索引，团队投稿只在指定站点和全网搜索展示。
  const belongs = (entry: Entry) =>
    entry.site === site ||
    (!entry.post && entry.day && site === 'shorts' && entry.site === 'video') ||
    (!entry.post &&
      entry.day &&
      site === 'question' &&
      entry.site === 'forum' &&
      /[?？]/.test(entry.body));
  const filtered = entries.filter(belongs);
  const view = { browser, world, entries: filtered, search: <SearchBox browser={browser} /> };
  const SiteView = { forum: Tieba, video: Blibili, shorts: Douying, notes: Notes, question: Zhihu }[
    site
  ];
  return (
    <SiteMatches.Provider value={props.matching.map((hit) => hit.item).filter(belongs)}>
      <SiteView {...view} />
    </SiteMatches.Provider>
  );
}
export function Market({
  children,
  onProjects,
  onAssets,
  matchId,
  ...props
}: Props & DesktopActions & { matchId: string; children: ReactNode }) {
  const t = useWords();
  const { world } = props;
  const entries = useMemo(() => [...feed(world, t), ...webEntries], [world, t]);
  const { browser, interests, clear } = useInterests(props.browser, matchId, entries, world.day);
  const { hits, engine } = useWorldSearch(
    entries,
    browser.page.query?.trim() ?? '',
    world,
    interests,
  );
  const matching = browser.page.filter === 'web' ? hits.filter((hit) => hit.item.web) : hits;
  const desktop = browser.page.site === 'desktop';
  return (
    <div className={desktop ? 'wn-desk' : 'wn-window'} data-net={browser.page.site}>
      <header className="app-titlebar wn-titlebar">
        {!desktop && <Toolbar key={address(browser.page)} browser={browser} />}
        {children}
      </header>
      {desktop ? (
        <Desktop browser={browser} onProjects={onProjects} onAssets={onAssets} />
      ) : (
        <BrowserReactions>
          <div className="wn-surface" data-engine={engine} key={JSON.stringify(browser.page)}>
            {engine === 'loading' ? (
              <p role="status" className="wn-pending">
                {t('netLoading')}
              </p>
            ) : (
              <Website
                browser={browser}
                world={world}
                entries={entries}
                matching={matching}
                clear={clear}
                personalized={interests.size > 0}
              />
            )}
          </div>
        </BrowserReactions>
      )}
    </div>
  );
}
