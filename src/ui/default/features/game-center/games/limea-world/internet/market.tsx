import { useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search, ChevronRight, Globe2, X } from 'lucide-react';
import { Brand, useWords } from '../panels';
import { publicCommerce } from '../../../../../../../shared/games/limea-world/commerce';
import {
  type Browser,
  type PublicWorld,
  sites,
  shortcuts,
  address,
  navigate,
  hasOriginal,
} from './browser';
import type { CommerceDesk } from './commerce-desk';
import { Services, ServicePage, Sponsor, serviceIcon } from './commerce-links';
import { browserHosts, querySponsor, visibleSponsors } from './commerce-list';
import { EntryButton, Mark, Results } from './search-results';
import { type Entry, feed } from './feed';
import { Directory, hosts, LocalPage, webEntries } from './web';
import { SiteMatches, useInterests, useWorldSearch } from './use-world-search';
import type { SearchHit } from './search';
import { Blibili } from './blibili/blibili';
import { Tieba } from './forum/tieba';
import { Douying } from './douying/douying';
import { Notes } from './notes/notes';
import { Zhihu } from './zhihu/zhihu';
import { BrowserReactions } from './reactions';
import './internet.css';
import './search-results.css';
import { picture, worldSites } from '../pack';

const edgeIcon = picture('icons/edge.svg');
const competitionIcon = picture('icons/competition.svg');
const projectsIcon = picture('icons/projects-folder.svg');
const assetsIcon = picture('icons/asset-library.svg');
const homeIcon = picture('icons/home.svg');
const desktopIcon = picture('icons/market.svg');

type Props = { browser: Browser; world: PublicWorld; desk: CommerceDesk | undefined };
type AddressProps = { browser: Browser; services?: ReadonlySet<string> | undefined };
type View = Props & {
  services: ReadonlySet<string> | undefined;
  ads: ReturnType<typeof visibleSponsors>;
  entries: Entry[];
  matching: SearchHit<Entry>[];
  clear: () => void;
  personalized: boolean;
};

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
function SearchBox({ browser, global = false, services }: AddressProps & { global?: boolean }) {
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
          global
            ? navigate(text, hosts(), services)
            : { site: browser.page.site, query: text.trim() },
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
      {global && text && (
        <button
          type="button"
          className="wn-query-reset"
          aria-label={t('netClearQuery')}
          onClick={(e) => {
            setText('');
            e.currentTarget.form?.querySelector('input')?.focus();
          }}
        >
          <X size={18} />
        </button>
      )}
      <button type="submit" aria-label={t('netSearch')}>
        <Search size={17} />
      </button>
    </form>
  );
}
function Toolbar({ browser, services }: AddressProps) {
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
          if (text.trim() !== url) go(navigate(text, hosts(), services));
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
  const { browser, world, services, ads, matching, clear, personalized } = props;
  const t = useWords();
  const q = browser.page.query?.trim();
  const ad = q && querySponsor(ads, q);
  return (
    <div className="wn-home" data-results={!!q}>
      {q ? (
        <Results
          browser={browser}
          matching={matching}
          clear={clear}
          personalized={personalized}
          q={q}
          logo={edgeIcon}
          sponsor={ad && <Sponsor browser={browser} ad={ad} />}
        >
          <SearchBox browser={browser} global services={services} />
        </Results>
      ) : (
        <>
          <div className="wn-wordmark">
            <img src={edgeIcon} alt="" draggable={false} />
            Edge
          </div>
          <SearchBox browser={browser} global services={services} />
          <Links browser={browser} />
          {services && <Services browser={browser} />}
          <button
            className="wn-preview"
            data-directory=""
            onClick={() => browser.go({ site: 'edge', filter: 'directory' })}
          >
            <span>
              <Globe2 size={18} />
              {t('netDirectory')}
            </span>
            {worldSites().length}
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
      )}
    </div>
  );
}
function Website(props: View) {
  const { browser, entries, world, desk, ads } = props;
  const { page } = browser;
  const { site } = page;
  if (site === 'desktop') return null;
  if (site === 'edge') {
    const local = page.web ? worldSites().find((site) => site.host === page.web) : undefined;
    if (desk && page.web && (!local || hasOriginal(page.web))) {
      return <ServicePage browser={browser} desk={desk} host={page.web} original={local} />;
    }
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
  const ad =
    ads.find((item) => item.kind === 'video') ?? ads.find((item) => item.kind === 'creator');
  const SiteView = { forum: Tieba, video: Blibili, shorts: Douying, notes: Notes, question: Zhihu }[
    site
  ];
  return (
    <SiteMatches.Provider value={props.matching.map((hit) => hit.item).filter(belongs)}>
      <SiteView
        {...view}
        sponsor={site === 'video' && ad ? <Sponsor browser={browser} ad={ad} /> : undefined}
      />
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
  const { world, desk } = props;
  const w = desk?.w;
  const services = useMemo(() => w && browserHosts(w), [w]);
  const ads = useMemo(() => (w ? visibleSponsors(w) : []), [w]);
  const entries = useMemo(() => {
    const additions = w
      ? publicCommerce(w).map((site) => ({ ...site, icon: serviceIcon(site.host) }))
      : [];
    return [...feed(world, t), ...webEntries(additions)];
  }, [world, t, w]);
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
        {!desktop && <Toolbar key={address(browser.page)} browser={browser} services={services} />}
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
                desk={desk}
                services={services}
                ads={ads}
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
