import { ArrowUpRight } from 'lucide-react';
import { serviceHosts } from '../../../../../../../shared/games/limea-world/commerce';
import type { Placement } from '../../../../../../../shared/games/limea-world/promotions';
import { picture, type WorldSite } from '../pack';
import { useWords } from '../panels';
import { businessPage, type Browser } from './browser';
import type { CommerceDesk } from './commerce-desk';
import { CommercePage } from './commerce';
import { LocalPage } from './web';
import './commerce-links.css';

const bookmarks = {
  'apps.world': ['netSoftware', 'tools'],
  'job.world': ['netJobs', 'mail'],
  'codeharbor.world': ['netCode', 'market'],
  'names.world': ['netNames', 'world'],
  'cloud.world': ['netCloud', 'studio'],
  'ads.world': ['netAds', 'competition'],
  'creators.world': ['netCreators', 'staff'],
} as const;
export function serviceIcon(host: string) {
  const item = serviceHosts.find((name) => name === host);
  return picture('icons/' + (item ? bookmarks[item][1] : 'home') + '.svg');
}
export function Services({ browser }: { browser: Browser }) {
  const t = useWords();
  return (
    <nav className="wn-services" aria-label={t('netServices')}>
      {serviceHosts.map((host) => (
        <button
          key={host}
          data-service={host}
          title={host}
          onClick={() => browser.go(businessPage(host))}
        >
          <img src={serviceIcon(host)} alt="" draggable={false} />
          {t(bookmarks[host][0])}
        </button>
      ))}
    </nav>
  );
}

export function ServicePage({
  browser,
  desk,
  host,
  original,
}: {
  browser: Browser;
  desk: CommerceDesk;
  host: string;
  original: WorldSite | undefined;
}) {
  const t = useWords();
  const go = (next: string) => browser.go(businessPage(next));
  const service = !original || browser.page.filter === 'business';
  return (
    <div className="wn-service-page" data-original-mode={!service}>
      {original && (
        <nav className="wn-service-toggle" aria-label={original.name}>
          <button
            data-original={host}
            aria-pressed={!service}
            onClick={() => browser.go({ site: 'edge', web: host })}
          >
            {original.name}
          </button>
          <button data-service={host} aria-pressed={service} onClick={() => go(host)}>
            {t(host === 'job.world' ? 'netJobs' : 'netCode')}
          </button>
        </nav>
      )}
      {service ? (
        <div data-commerce={host}>
          <CommercePage desk={desk} host={host} go={go} />
        </div>
      ) : (
        <LocalPage browser={browser} site={original} />
      )}
    </div>
  );
}

export function Sponsor({ ad, browser }: { ad: Placement; browser: Browser }) {
  const t = useWords();
  const open = () => browser.go(businessPage(ad.host));
  if (ad.kind === 'search')
    return (
      <button className="wn-paid-hit" data-sponsor="search" onClick={open}>
        <span>
          <small>{t('bvAd')}</small>
          {ad.sponsor} · {ad.host}
        </span>
        <b>
          {ad.title} <ArrowUpRight size={16} />
        </b>
      </button>
    );
  return (
    <button
      className="bv-ad wn-paid-video"
      data-sponsor="video"
      data-ad-slot="home-feed"
      onClick={open}
    >
      <span className="bv-ad-art">
        <img src={serviceIcon(ad.host)} alt="" draggable={false} />
        <b>{ad.title}</b>
        <small>{t('bvAd')}</small>
      </span>
      <span className="bv-info">
        <span className="bv-title">
          {ad.creator ? ad.creator + ' × ' : ''}
          {ad.title}
        </span>
        <span className="bv-author">
          {ad.sponsor} · {ad.host}
        </span>
      </span>
    </button>
  );
}
