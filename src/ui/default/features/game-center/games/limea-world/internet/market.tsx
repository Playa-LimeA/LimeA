import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  House,
  Search,
  BarChart3,
  TvMinimal,
  ChevronRight,
  Heart,
  Globe2,
  Music2,
  MessageSquareText,
  Hash,
  Monitor,
  ArrowUpRight,
} from 'lucide-react';
import { Brand, useWords } from '../panels';
import edgeIcon from '../icons/edge.png?url';
import competitionIcon from '../icons/competition.png?url';
import projectsIcon from '../icons/projects-folder.png?url';
import {
  type Browser,
  type PublicWorld,
  type Site,
  sites,
  shortcuts,
  address,
  navigate,
} from './browser';
import { Coast, Cover, type Motif } from './art';
import { type Entry, feed, includesQuery } from './feed';
import { Blibili } from './blibili/blibili';
import { videoImage } from './blibili/catalog';
import './internet.css';

type Props = { browser: Browser; world: PublicWorld };
type View = Props & { entries: Entry[] };

const topicKeys = {
  photo: 'netPhoto',
  studio: 'netStudio',
  street: 'netStreet',
  chip: 'netChip',
  audio: 'netAudio',
  paper: 'netPaper',
} as const satisfies Record<Motif, string>;
function Mark({ id }: { id: Site }) {
  const site = sites[id];
  return (
    <span className="wn-mark" style={{ background: site.color }}>
      {id === 'video' ? (
        <TvMinimal size={21} />
      ) : id === 'shorts' ? (
        <Music2 size={21} />
      ) : (
        site.letter
      )}
    </span>
  );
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
function Desktop({ browser, onProjects }: { browser: Browser; onProjects: () => void }) {
  const t = useWords();
  return (
    <>
      <Coast />
      <div className="wn-icons">
        <button data-app="edge" onClick={() => browser.go({ site: 'guge' })}>
          <img src={edgeIcon} alt="" draggable={false} />
          Edge
        </button>
        <button data-app="market" onClick={() => browser.go({ site: 'guge', filter: 'overview' })}>
          <img src={competitionIcon} alt="" draggable={false} />
          {t('netHeat')}
        </button>
        <button data-app="projects" onClick={onProjects}>
          <img src={projectsIcon} alt="" draggable={false} />
          {t('projects')}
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
      <button aria-label={t('netHome')} data-browser="home" onClick={() => go({ site: 'guge' })}>
        <House size={16} />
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
        <Monitor size={17} />
      </button>
    </div>
  );
}
function EntryButton({
  item,
  browser,
  layout = 'list',
}: {
  item: Entry;
  browser: Browser;
  layout?: 'video' | 'list' | 'forum';
}) {
  const t = useWords();
  const caption = item.day ? t('day', { n: item.day }) : t('netFeatured');
  const video = layout === 'video';
  const summary = item.body.startsWith(item.title)
    ? item.body.slice(item.title.length).replace(/^[，、。？！\s]+/, '')
    : item.body;
  return (
    <button
      className={'wn-card wn-' + layout}
      data-entry={item.id}
      onClick={() => browser.go({ site: item.site, article: item.id })}
    >
      <div className="wn-thumb">
        {item.site === 'video' ? (
          <img className="wn-cover" src={videoImage(item)} alt="" />
        ) : (
          <Cover kind={item.cover} />
        )}
        {video && (
          <small>
            <TvMinimal size={13} />
            {t('netBrief')}
          </small>
        )}
      </div>
      <div className="wn-copy">
        <small>
          {layout === 'forum' &&
            (item.author === sites[item.site].name ? (
              <Mark id={item.site} />
            ) : (
              <Brand name={item.author} />
            ))}
          {item.author}
          <span>·</span>
          {caption}
        </small>
        <b>{item.title}</b>
        {!video && summary && <p>{summary}</p>}
        {layout === 'forum' && (
          <span className="wn-tag">
            <Hash size={13} />
            {t(topicKeys[item.cover])}
          </span>
        )}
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
          <button key={i} onClick={() => browser.go({ site: 'guge', query: r.name })}>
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
function Guge(props: View) {
  const { browser, world, entries } = props;
  const t = useWords();
  const q = browser.page.query?.trim();
  const matching = q ? entries.filter((e) => includesQuery(e, q)) : [];
  const hits = q
    ? shortcuts.filter((id) =>
        [sites[id].name, sites[id].host, sites[id].alias].some((s) =>
          s.toLowerCase().includes(q.toLowerCase()),
        ),
      )
    : [];
  return (
    <div className="wn-guge" data-results={!!q}>
      <div className="wn-wordmark">
        <span>G</span>
        <span>u</span>
        <span>g</span>
        <span>e</span>
      </div>
      <SearchBox browser={browser} global />
      {!q ? (
        <>
          <Links browser={browser} />
          <button
            className="wn-preview"
            onClick={() => browser.go({ site: 'guge', filter: 'overview' })}
          >
            <span>
              <BarChart3 size={16} />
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
function Masthead({ site, browser, world }: { site: Site } & Props) {
  const t = useWords();
  return (
    <div className="wn-mast">
      <button
        className="wn-site-name"
        style={{ color: sites[site].color }}
        onClick={() => browser.go({ site })}
      >
        <Mark id={site} />
        {sites[site].name}
      </button>
      {site === 'forum' ? (
        <small>
          {t('netTraffic')} · {world.heat[site]}
        </small>
      ) : null}
      <SearchBox browser={browser} />
      <Brand name={world.company} />
    </div>
  );
}
function Forum({ site, browser, entries, world }: View & { site: 'forum' | 'question' }) {
  const t = useWords();
  const filter = browser.page.filter ?? 'all';
  const own = entries.filter((e) => e.mine);
  const topics = [...new Set(entries.map((e) => e.cover))];
  const visible = entries
    .filter((e) =>
      filter === 'own'
        ? e.mine
        : filter === 'live'
          ? !!e.day
          : filter === 'all' || filter === e.cover,
    )
    .filter((e) => includesQuery(e, browser.page.query ?? ''));
  return (
    <div className="wn-forum-layout">
      <aside>
        <section className="wn-profile">
          <Brand name={world.company} />
          <b>{world.company}</b>
          <div>
            <span>
              <strong>{world.followers.toLocaleString()}</strong>
              {t('followers')}
            </span>
            <span>
              <strong>{own.length}</strong>
              {t('netReleases')}
            </span>
          </div>
        </section>
        <nav>
          {(
            [
              ['all', MessageSquareText, t('all')],
              ['own', Heart, t('netUser')],
              ...topics.map((topic) => [topic, Hash, t(topicKeys[topic])] as const),
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              data-topic={id}
              aria-pressed={id === filter}
              onClick={() => browser.go({ site, filter: id })}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="wn-posts">
        {visible.map((item) => (
          <EntryButton layout="forum" key={item.id} item={item} browser={browser} />
        ))}
        {!visible.length && <p>{filter === 'own' ? t('netNoPosts') : t('netNone')}</p>}
      </div>
    </div>
  );
}
function Shorts({ browser, entries }: Pick<View, 'browser' | 'entries'>) {
  const t = useWords();
  const filter = browser.page.filter ?? 'all';
  const visible = entries
    .filter((item) => (filter === 'live' ? !!item.day : filter === 'featured' ? !item.day : true))
    .filter((item) => includesQuery(item, browser.page.query ?? ''));
  return (
    <div className="wn-video-page">
      <nav>
        {(
          [
            ['all', t('netPopular')],
            ['live', t('netNew')],
            ['featured', t('netFeatured')],
          ] as const
        ).map(([id, label]) => (
          <button
            data-topic={id}
            key={id}
            aria-pressed={id === filter}
            onClick={() => browser.go({ site: 'shorts', filter: id })}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="wn-videos">
        {visible.map((item) => (
          <EntryButton key={item.id} layout="video" item={item} browser={browser} />
        ))}
      </div>
      {!visible.length && <p>{t('netNone')}</p>}
    </div>
  );
}
function Website(props: View) {
  const { browser, entries, world } = props;
  const { page } = browser;
  const { site } = page;
  const t = useWords();
  if (site === 'desktop') return null;
  if (site === 'guge')
    return page.filter === 'overview' ? <Overview {...props} /> : <Guge {...props} />;
  const single = entries.filter((e) => e.site === site);
  if (site === 'video')
    return (
      <Blibili
        browser={browser}
        world={world}
        entries={single}
        search={<SearchBox browser={browser} />}
      />
    );
  const filtered =
    site === 'question'
      ? entries.filter(
          (e) => e.site === site || (e.day && e.site === 'forum' && /[?？]/.test(e.body)),
        )
      : site === 'shorts'
        ? entries.filter((e) => e.site === site || (e.day && e.site === 'video'))
        : single;
  const item = page.article ? filtered.find((e) => e.id === page.article) : undefined;
  const matches = entries.filter(
    (e) =>
      (e.site === site || (e.day && includesQuery(e, sites[site].name))) &&
      includesQuery(e, page.query ?? ''),
  );
  return (
    <div className="wn-site" data-website={site}>
      <Masthead site={site} world={world} browser={browser} />
      {item ? (
        <div className="wn-article" data-article={item.id}>
          <article>
            <small>
              {item.author} · {item.day ? t('day', { n: item.day }) : t('netFeatured')}
              {site === 'shorts' ? ' · ' + t('netBrief') : ''}
            </small>
            <h2>{item.title}</h2>
            <Cover kind={item.cover} />
            <p>{item.body}</p>
          </article>
          <aside>
            <h4>{t('netRelated')}</h4>
            {filtered
              .filter((i) => i.id !== item.id)
              .slice(0, 4)
              .map((i) => (
                <EntryButton key={i.id} item={i} browser={browser} />
              ))}
          </aside>
        </div>
      ) : site === 'forum' || site === 'question' ? (
        <Forum {...props} site={site} entries={filtered} />
      ) : site === 'shorts' ? (
        <Shorts browser={browser} entries={filtered} />
      ) : (
        <div className="wn-results">
          <h2>{t('netOfficial')}</h2>
          {matches.map((e) => (
            <EntryButton key={e.id} item={e} browser={browser} />
          ))}
          {!matches.length && <p>{t('netNone')}</p>}
        </div>
      )}
    </div>
  );
}
export function Market({
  children,
  onProjects,
  ...props
}: Props & { children: ReactNode; onProjects: () => void }) {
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
        <Desktop browser={browser} onProjects={onProjects} />
      ) : (
        <div className="wn-surface" key={JSON.stringify(browser.page)}>
          <Website {...props} entries={feed(world, t)} />
        </div>
      )}
    </div>
  );
}
