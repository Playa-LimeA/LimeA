import { useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search, ChevronRight, Globe2, ArrowUpRight } from 'lucide-react';
import { Brand, useWords } from '../panels';
import edgeIcon from '../icons/edge.svg?url';
import competitionIcon from '../icons/competition.svg?url';
import projectsIcon from '../icons/projects-folder.svg?url';
import assetsIcon from '../icons/asset-library.svg?url';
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
import homeIcon from '../icons/home.svg?url';
import desktopIcon from '../icons/market.svg?url';
import { type Entry, feed, includesQuery } from './feed';
import { Blibili } from './blibili/blibili';
import { videoImage } from './blibili/catalog';
import { Tieba } from './forum/tieba';
import { Douying } from './douying/douying';
import { Notes } from './notes/notes';
import { Zhihu } from './zhihu/zhihu';
import { BrowserReactions } from './reactions';
import './internet.css';

type Props = { browser: Browser; world: PublicWorld };
type View = Props & { entries: Entry[] };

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
        browser.go(global ? navigate(text) : { site: browser.page.site, query: text.trim() });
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
          if (text.trim() !== url) go(navigate(text));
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
function EntryButton({ item, browser }: { item: Entry; browser: Browser }) {
  const t = useWords();
  const image =
    item.post?.image ??
    item.short?.image ??
    item.note?.image ??
    item.question?.image ??
    item.thread?.images?.[0] ??
    (item.site === 'video' ? videoImage(item) : undefined);
  const summary = item.body.startsWith(item.title)
    ? item.body.slice(item.title.length).replace(/^[，、。？！\s]+/, '')
    : item.body;
  return (
    <button
      className="wn-card"
      data-entry={item.id}
      onClick={() => browser.go({ site: item.site, article: item.id })}
    >
      {(!item.post || image) && (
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
          <Mark id={item.site} />
          <strong>{sites[item.site].name}</strong>
          {item.author !== sites[item.site].name && <span>· {item.author}</span>}
          {item.day && <span>· {t('day', { n: item.day })}</span>}
        </small>
        <b>{item.title}</b>
        {summary && <p>{summary}</p>}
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
  const { browser, world, entries } = props;
  const t = useWords();
  const q = browser.page.query?.trim();
  const matching = q ? entries.filter((e) => includesQuery(e, q)) : [];
  const sources = new Set(matching.map((item) => item.site));
  const hits = q
    ? shortcuts.filter((id) =>
        [sites[id].name, sites[id].host, sites[id].alias].some((s) =>
          s.toLowerCase().includes(q.toLowerCase()),
        ),
      )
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
            {t('netFind')} · {q}
          </small>
          {sources.size > 1 && (
            <nav className="wn-sources" aria-label={t('netInSite')}>
              {shortcuts
                .filter((site) => sources.has(site))
                .map((site) => (
                  <button
                    key={site}
                    data-source={site}
                    onClick={() => browser.go({ site, query: q })}
                  >
                    {sites[site].name}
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
          {matching.map((item) => (
            <EntryButton key={item.id} item={item} browser={browser} />
          ))}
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
  if (site === 'edge')
    return page.filter === 'overview' ? <Overview {...props} /> : <EdgeHome {...props} />;
  // 市场动态可跨站索引，团队投稿只在指定站点和全网搜索展示。
  const filtered = entries.filter(
    (entry) =>
      entry.site === site ||
      (!entry.post && entry.day && site === 'shorts' && entry.site === 'video') ||
      (!entry.post &&
        entry.day &&
        site === 'question' &&
        entry.site === 'forum' &&
        /[?？]/.test(entry.body)),
  );
  const view = { browser, world, entries: filtered, search: <SearchBox browser={browser} /> };
  if (site === 'forum') return <Tieba {...view} />;
  if (site === 'video') return <Blibili {...view} />;
  if (site === 'shorts') return <Douying {...view} />;
  if (site === 'notes') return <Notes {...view} />;
  return <Zhihu {...view} />;
}
export function Market({
  children,
  onProjects,
  onAssets,
  ...props
}: Props & DesktopActions & { children: ReactNode }) {
  const t = useWords();
  const { browser, world } = props;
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
          <div className="wn-surface" key={JSON.stringify(browser.page)}>
            <Website {...props} entries={feed(world, t)} />
          </div>
        </BrowserReactions>
      )}
    </div>
  );
}
