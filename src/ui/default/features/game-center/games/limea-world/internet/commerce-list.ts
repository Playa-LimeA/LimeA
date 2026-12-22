import {
  commerceHosts,
  listed,
  type ShopWorld,
} from '../../../../../../../shared/games/limea-world/commerce.ts';
import { hostedSites } from '../../../../../../../shared/games/limea-world/hosting.ts';
import {
  keywordRelevance,
  marketplace,
  sponsorPlacements,
  type Placement,
} from '../../../../../../../shared/games/limea-world/promotions.ts';
import type { PublicSite } from '../../../../../../../shared/games/limea-world/web-directory.ts';

// 保留期仅用于让地址栏显示停用提示，不将这些地址加入公开索引或可投放清单。
export function browserHosts(w: ShopWorld) {
  const hosts = new Set(commerceHosts(w));
  for (const { host, until } of w.commerce.hosting.domains) {
    if (w.day >= until && w.day < until + 2) hosts.add(host);
  }
  return hosts;
}

// 同一个域名只进搜索一次。保留资源包的站名和作品，实时公开信息在原文之前。
export function mergeSites<T extends PublicSite>(pack: readonly T[], additions: readonly T[]): T[] {
  const sites = new Map(pack.map((site) => [site.host, site]));
  for (const latest of additions) {
    const original = sites.get(latest.host);
    sites.set(
      latest.host,
      original
        ? {
            ...original,
            description: latest.description + ' ' + original.description,
            labels: [...new Set([...latest.labels, ...original.labels])],
            body: [latest.title, latest.body, original.body].join('\n'),
          }
        : latest,
    );
  }
  return [...sites.values()];
}

// 浏览和点击不结算广告。过期、换租、未同步版本以及已下架的目标均不能展示。
export function visibleSponsors(w: Pick<ShopWorld, 'market' | 'projects' | 'commerce' | 'day'>) {
  const products = new Set(listed(w).map((p) => p.id));
  const pages = hostedSites(w.commerce.hosting, w.day);
  return sponsorPlacements(w.commerce.promotions, w.day).filter(
    (ad) =>
      products.has(ad.project) &&
      (ad.host === marketplace ||
        pages.some(
          (page) =>
            page.host === ad.host &&
            page.project === ad.project &&
            page.version === ad.version &&
            page.lease === ad.lease,
        )),
  );
}

export function querySponsor(ads: readonly Placement[], query: string) {
  return ads.find((ad) => ad.kind === 'search' && keywordRelevance(query, ad.keyword) === 1);
}
