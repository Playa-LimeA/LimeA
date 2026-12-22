import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { worldSites, type WorldSite } from '../pack';
import { useWords } from '../panels';
import type { Browser } from './browser';
import type { Entry } from './feed';
import { mergeSites } from './commerce-list';

export const hosts = () => new Set(worldSites().map((site) => site.host));
export const webEntries = (additions: NonNullable<Entry['web']>[] = []): Entry[] =>
  mergeSites(worldSites(), additions).map((web) => ({
    id: 'web-' + web.host,
    site: 'edge',
    web,
    title: web.name,
    body: web.description,
    author: web.host,
    cover: 'paper',
  }));

export function Directory({ browser }: { browser: Browser }) {
  const t = useWords();
  const [filter, select] = useState('');
  const sites = worldSites();
  const categories = [...new Set(sites.map((site) => site.category))];
  return (
    <section className="wn-directory">
      <h2>
        {t('netDirectory')} <small>{sites.length}</small>
      </h2>
      <nav className="wn-sources">
        {['', ...categories].map((category) => (
          <button
            key={category}
            aria-pressed={category === filter}
            onClick={() => select(category)}
          >
            {category || t('netAllSites')}
          </button>
        ))}
      </nav>
      <div>
        {sites
          .filter((site) => !filter || site.category === filter)
          .map((site) => (
            <button
              key={site.host}
              data-host={site.host}
              title={site.description}
              onClick={() => browser.go({ site: 'edge', web: site.host })}
            >
              <img src={site.icon} width="34" height="34" alt="" />
              <span>
                <b>{site.name}</b>
                <small>{site.host}</small>
              </span>
            </button>
          ))}
      </div>
    </section>
  );
}

export function LocalPage({ browser, site }: { browser: Browser; site: WorldSite }) {
  const t = useWords();
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<string>();
  useEffect(() => {
    let active = true;
    void site.load().then(
      (html) => {
        if (active) setPage(html);
      },
      () => {
        if (active) setPage('');
      },
    );
    return () => {
      active = false;
    };
  }, [site]);
  const go = browser.go;
  const article = browser.page.article;
  useLayoutEffect(() => {
    const owner = frame.current?.ownerDocument.defaultView;
    function receive(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== 'null')
        return;
      // 独立窗口由游戏通过 React Portal 挂载。只回传当前匿名子帧自己提供的端口。
      if (event.data?.type === 'limea-world:request-media' && site.media && event.ports[0]) {
        const port = event.ports[0];
        port.postMessage({
          files: site.media(),
          article: site.works?.find((w) => w.id === article)?.id,
        });
        port.close();
        return;
      }
      if (event.data?.type !== 'limea-world:navigate' || !hosts().has(event.data.host)) return;
      go({ site: 'edge', web: event.data.host });
    }
    owner?.addEventListener('message', receive);
    return () => owner?.removeEventListener('message', receive);
  }, [go, page, article, site]);
  if (!page)
    return (
      <p className="wn-pending" role="status">
        {t(page === '' ? 'netSiteError' : 'netLoading')}
      </p>
    );
  return (
    <iframe
      ref={frame}
      className="wn-web"
      data-host={site.host}
      title={site.name}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={page}
    />
  );
}
