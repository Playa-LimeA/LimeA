import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Globe2, Search } from 'lucide-react';
import { useWords } from '../panels';
import { worldSites } from '../pack';
import { sites, shortcuts, type Browser, type Site } from './browser';
import { highlight, type SearchHit } from './search';
import type { Entry } from './feed';
import { videoImage, categories as videoCategories } from './blibili/catalog';
import { categories as noteCategories } from './notes/catalog';
import { topics as questionTopics } from './zhihu/catalog';
import { topics as shortTopics } from './douying/catalog';
import { boards } from './forum/catalog';
import { Cover } from './art';
export function Mark({ id }: { id: Site }) {
  return <span className="wn-mark" data-mark={id} aria-hidden="true" />;
}
function section(item: Entry, t: ReturnType<typeof useWords>) {
  if (item.web) return item.web.category;
  if (item.video) return t(videoCategories[item.video.category]);
  if (item.short) return t(shortTopics[item.short.topic]);
  if (item.note) return t(noteCategories[item.note.category]);
  if (item.thread) return t(boards[item.thread.board]);
  if (item.question) return t(questionTopics[item.question.topic]);
  return t('netPublic');
}
export function EntryButton({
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
  const summary =
    !item.web && body.startsWith(item.title)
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
          item.web
            ? {
                site: 'edge',
                web: item.web.host,
                ...(hit?.preview.article && { article: hit.preview.article }),
              }
            : { site: item.site, article: item.id },
        )
      }
    >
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
          {item.web ? (
            <img width="26" height="26" src={item.web.icon} alt="" />
          ) : (
            <Mark id={item.site} />
          )}
          <span className="wn-identity">
            <span>
              <strong>{item.web?.name ?? sites[item.site].name}</strong>
              {author && author !== sites[item.site].name && author !== item.web?.host && (
                <span>· {marked(author)}</span>
              )}
              {item.day && <span>· {t('day', { n: item.day })}</span>}
            </span>
            {hit && (
              <span className="wn-url">
                {item.web?.host ?? sites[item.site].host + '.world'}
                <ChevronRight size={12} />
                {section(item, t)}
              </span>
            )}
          </span>
        </small>
        <b>{marked(hit?.preview.title ?? item.title)}</b>
        {summary && <p>{marked(summary, true)}</p>}
      </div>
    </button>
  );
}
export function Results({
  browser,
  matching,
  clear,
  personalized,
  sponsor,
  children,
  logo,
  q,
}: {
  browser: Browser;
  matching: SearchHit<Entry>[];
  clear: () => void;
  personalized: boolean;
  sponsor?: ReactNode;
  children: ReactNode;
  logo: string;
  q: string;
}) {
  const t = useWords();
  const [limit, setLimit] = useState(30);
  const sources = new Map<Site, number>();
  for (const { item } of matching) sources.set(item.site, (sources.get(item.site) ?? 0) + 1);
  const keyword = q.normalize('NFKC').toLowerCase();
  const hits =
    browser.page.filter !== 'web'
      ? shortcuts.filter((id) => {
          const site = sites[id];
          return (
            site.name.toLowerCase().includes(keyword) ||
            [site.host, ...site.alias.split(' ')].some((s) => s.toLowerCase().startsWith(keyword))
          );
        })
      : [];
  const webOnly = browser.page.filter === 'web';
  const count = matching.length + hits.length;
  const websites = matching.filter((hit) => hit.item.web);
  const pick =
    matching
      .slice(0, 10)
      .find(
        (hit) =>
          hit.item.web?.works?.length &&
          (hit.preview.article ||
            hit.terms.every((term) => hit.item.title.toLowerCase().includes(term))),
      ) ?? websites[0];
  return (
    <div className="wn-results wn-serp">
      <header className="wn-query-header">
        <div className="wn-query-inner">
          <button
            className="wn-wordmark"
            aria-label={t('netHome')}
            onClick={() => browser.go({ site: 'edge' })}
          >
            <img src={logo} alt="" />
            Edge
          </button>
          {children}
          <nav aria-label={t('netFind')}>
            <button aria-pressed={!webOnly} onClick={() => browser.go({ site: 'edge', query: q })}>
              <Search size={16} />
              {t('netAllSites')}
            </button>
            {(webOnly || sources.has('edge')) && (
              <button
                data-source="edge"
                aria-pressed={webOnly}
                onClick={() => browser.go({ site: 'edge', filter: 'web', query: q })}
              >
                <Globe2 size={16} />
                {t('netSites')}
                <span>{websites.length}</span>
              </button>
            )}
            {shortcuts
              .filter((id) => sources.has(id))
              .map((site) => (
                <button
                  key={site}
                  data-source={site}
                  onClick={() => browser.go({ site, query: q })}
                >
                  <Mark id={site} />
                  {sites[site].name}
                  <span>{sources.get(site)}</span>
                  <ArrowUpRight size={13} />
                </button>
              ))}
          </nav>
        </div>
      </header>
      <div className="wn-search-columns">
        <div className="wn-list">
          <div className="wn-query-meta">
            <span>{t('netResultCount', { n: count })}</span>
            {personalized && (
              <button className="wn-clear" data-clear-interests="" onClick={clear}>
                {t('netClearInterests')}
              </button>
            )}
          </div>
          {sponsor}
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

          {!count && (
            <div className="wn-no-results">
              <h3>{t('netNone')}</h3>
              <p>{t('netTry')}</p>
              {worldSites()
                .slice(-4)
                .reverse()
                .map((site) => (
                  <button
                    key={site.host}
                    onClick={() => browser.go({ site: 'edge', query: site.name })}
                  >
                    <Search size={15} />
                    {site.name}
                  </button>
                ))}
            </div>
          )}
        </div>
        {pick?.item.web && (
          <aside aria-label={t('netRelatedSites')}>
            <Spotlight
              key={pick.item.web.host}
              site={pick.item.web}
              browser={browser}
              article={pick.preview.article}
            />
            {websites.length > 1 && (
              <div className="wn-related">
                <strong>{t('netRelatedSites')}</strong>
                {websites
                  .filter((hit) => hit !== pick)
                  .slice(0, 4)
                  .map(({ item }) => (
                    <button
                      key={item.id}
                      onClick={() => browser.go({ site: 'edge', web: item.web!.host })}
                    >
                      <img src={item.web!.icon} width="32" height="32" alt="" />
                      <span>
                        {item.title}
                        <small>{item.author}</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function Spotlight({
  site,
  browser,
  article,
}: {
  site: NonNullable<Entry['web']>;
  browser: Browser;
  article: string | undefined;
}) {
  const t = useWords();
  const featured = site.works?.filter((w) => w.issue).sort((a, b) => a.issue! - b.issue!) ?? [];
  const cover = site.works?.find((w) => w.id === article) ?? featured[0];
  const [image, setImage] = useState<string>();
  useEffect(() => {
    if (!site.preview || !cover) return;
    let active = true;
    void site.preview(cover.id).then(
      (url) => {
        if (active) setImage(url);
      },
      () => {
        if (active) setImage(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [site, cover]);
  const open = (id?: string) =>
    browser.go({ site: 'edge', web: site.host, ...(id && { article: id }) });
  return (
    <section className="wn-spotlight">
      {cover && (
        <button className="wn-feature" onClick={() => open(cover.id)}>
          {image && <img src={image} alt="" />}
          <span>{cover.title}</span>
        </button>
      )}
      <div>
        <button className="wn-site-label" onClick={() => open()}>
          <img src={site.icon} width="44" height="44" alt="" />
          <span>
            <strong>{site.name}</strong>
            <small>
              {site.category} · {site.host}
            </small>
          </span>
          <ArrowUpRight size={18} />
        </button>
        <p>{site.description}</p>
        {featured.length > 0 && (
          <div className="wn-features">
            <strong>{t('netFeaturedWorks')}</strong>
            {featured
              .filter((work) => work !== cover)
              .slice(0, 3)
              .map((work) => (
                <button key={work.id} title={work.title} onClick={() => open(work.id)}>
                  <span>{work.title}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
          </div>
        )}
        <button className="wn-visit" onClick={() => open()}>
          <Globe2 size={16} />
          {t('netOpenSite')}
        </button>
      </div>
    </section>
  );
}
