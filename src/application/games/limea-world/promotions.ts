import type { WorldTransfer } from '../../ports/game-store.ts';
import { listed } from '../../../shared/games/limea-world/commerce.ts';
import {
  hostedSites,
  hostingCapacity,
  trialCapacity,
} from '../../../shared/games/limea-world/hosting.ts';
import { lastDay } from '../../../shared/games/limea-world/world.ts';
import {
  creators,
  emptyReach,
  isPromoting,
  keywordRelevance,
  marketplace,
  promotionLimit,
  type Campaign,
  type PromotionCommand,
  type Reach,
} from '../../../shared/games/limea-world/promotions.ts';
import { GameCenterError } from '../kernel/model-calls.ts';
import type { TradingCompany } from './commerce.ts';
import { spend } from './commerce-payments.ts';
import type { DemandState } from './demand.ts';

function requireAd(value: unknown): asserts value {
  if (!value) throw new GameCenterError('game-rule');
}

export function adjustPromotion(
  s: TradingCompany,
  cmd: PromotionCommand,
  _transfers: WorldTransfer[],
) {
  const { day, company, commerce } = s;
  const { campaigns } = commerce.promotions;
  requireAd(!s.closed);
  if (cmd.action === 'stop') {
    const c = campaigns.find((c) => c.id === cmd.id);
    requireAd(c && !c.stopped && day <= c.end && c.spent < c.budget && (!c.author || !c.spent));
    c.stopped = true;
    c.held = 0;
    return;
  }
  const product = listed(s).find((p) => p.id === cmd.project);
  const site = hostedSites(commerce.hosting, day).find(
    (p) => p.project === cmd.project && p.host === cmd.host,
  );
  requireAd(product && campaigns.length < promotionLimit && (site || cmd.host === marketplace));
  const common = {
    id: campaigns.length + 1,
    start: day,
    held: 0,
    spent: 0,
    accrued: 0,
    ...emptyReach(),
  };
  const target = {
    title: product.title,
    sponsor: company,
    host: cmd.host,
    project: product.id,
    ...(site ? { version: site.version, lease: site.lease } : {}),
  };
  const balance = s.cash - s.market.held;
  if (cmd.action === 'book') {
    const author = creators[cmd.creator],
      end = day + author.days - 1;
    requireAd(
      end <= lastDay &&
        balance >= author.fee &&
        !campaigns.some((c) => c.author === cmd.creator && !c.stopped && day <= c.end),
    );
    campaigns.push({
      ...common,
      end,
      author: cmd.creator,
      budget: author.fee,
      daily: author.fee,
      bid: 0,
      rank: 0,
      placement: { ...target, kind: 'creator', creator: author.name, keyword: '' },
    });
    return;
  }
  const keyword = cmd.channel === 'search' ? cmd.keyword : '';
  const relevance =
    cmd.channel === 'search'
      ? keywordRelevance(product.title + ' ' + product.description, keyword)
      : 1;
  requireAd(relevance && cmd.bid <= cmd.daily && cmd.daily <= cmd.total && balance >= cmd.bid);
  campaigns.push({
    ...common,
    end: lastDay,
    budget: cmd.total,
    daily: cmd.daily,
    bid: cmd.bid,
    rank: cmd.bid * relevance,
    placement: { ...target, kind: cmd.channel, keyword },
  });
}

// refreshOffers 先算完工资、待退货款与投标成本。这里只返回新增占款，始终从同一份可用余额重算。
export function reservePromotions(s: TradingCompany) {
  const sites = hostedSites(s.commerce.hosting, s.day);
  const products = listed(s);
  let held = 0;
  for (const c of s.commerce.promotions.campaigns) {
    const a = c.placement;
    const site = sites.find(
      (page) => page.host === a.host && page.lease === a.lease && page.project === a.project,
    );
    c.held = 0;
    c.unavailable = !products.some((p) => p.id === a.project) || (!site && a.host !== marketplace);
    if (c.stopped || s.day < c.start || s.day > c.end) continue;
    if (site) a.version = site.version;
    const available = Math.min(c.daily, c.budget - c.spent, s.cash - s.market.held - held);
    if (c.unavailable || available < (c.author ? c.budget : c.bid)) {
      // 尚未发布的商单丢失落地页则取消。已发布的链接保留原地址，不跟随租约转手。
      if (c.author && !c.spent) c.stopped = true;
      continue;
    }
    c.held = c.author ? c.budget : Math.floor(available / c.bid) * c.bid;
    held += c.held;
  }
  return held;
}

interface Landing {
  host: string;
  version?: number;
  campaign?: number;
}
type PickDraw = (key: string) => number;
export interface Traffic {
  visit(projects: number[], pick: PickDraw): Map<number, Landing>;
  order(id: string, project: number, price: number, landing?: Landing): void;
}

export function createTraffic(s: TradingCompany, _transfers: WorldTransfer[]): Traffic {
  const {
    day,
    commerce: { hosting, promotions },
  } = s;
  const visits = hostingCapacity(hosting, day),
    trials = trialCapacity(hosting, day);
  const log = { day, ...emptyReach() };
  promotions.traffic.push(log);
  const pages = hostedSites(hosting, day).filter((page) => page.indexed);
  const ads = promotions.campaigns
    .filter(
      (c) =>
        isPromoting(c, day) || (c.author && c.spent && !c.stopped && day <= c.end && c.unavailable),
    )
    .sort((a, b) => b.rank - a.rank || a.id - b.id);
  // 首次发布才产生固定制作费。后续曝光、旧链接失效均不重复收费。
  for (const c of ads) if (c.author && c.held) c.accrued = c.held;

  function arrive(target: Landing, pick: PickDraw, c?: Campaign) {
    const site = target.host !== marketplace;
    function count(key: keyof Reach) {
      if (site) log[key]++;
      if (c) c[key]++;
    }
    count('clicks');
    if (c?.unavailable) {
      count('broken');
      return false;
    }
    if (site && log.visits >= visits) {
      count('blocked');
      return false;
    }
    count('visits');
    if (site && pick('trial') < 0.6) {
      count('attempts');
      if (log.trials >= trials) return false;
      count('trials');
    }
    return true;
  }

  return {
    visit(projects, pick) {
      const touched = new Map<number, Landing>();
      // 同一官网有多个域名时只算一次自然发现；独立域名不会复制顾客。
      for (const id of projects) {
        const page = pages.findLast((p) => p.project === id);
        if (!page || pick('site') > (page.lease ? 0.35 : 0.22)) continue;
        const result = { host: page.host, version: page.version };
        if (arrive(result, pick)) touched.set(id, result);
      }
      // 出价仅决定同一个广告位的胜者。不同位置按顾客实际接触顺序归因。
      const slots = new Map<string, Campaign>();
      for (const c of ads) {
        const { kind, project } = c.placement;
        const slot = c.author ?? kind;
        if (
          !projects.includes(project) ||
          slots.has(slot) ||
          (!c.author && c.held - c.accrued < c.bid)
        )
          continue;
        slots.set(slot, c);
      }
      const touches = [...slots].map(([slot, c]) => ({ slot, c, at: pick('time:' + slot) }));
      for (const { slot, c } of touches.sort((a, b) => a.at - b.at)) {
        const { kind, host, project, version } = c.placement;
        if (pick('show:' + slot) > (kind === 'search' ? 0.54 : 0.46)) continue;
        c.impressions++;
        if (host !== marketplace) log.impressions++;
        if (kind === 'video') c.accrued += c.bid;
        const rate =
          kind === 'search' ? 0.42 : kind === 'video' ? 0.24 : c.author === 'blogA' ? 0.56 : 0.4;
        if (pick('click:' + slot) > rate) continue;
        if (kind === 'search') c.accrued += c.bid;
        const landing = { host, ...(version ? { version } : {}), campaign: c.id };
        if (arrive(landing, pick, c)) touched.set(project, landing);
      }
      return touched;
    },
    order(id, project, price, landing = { host: marketplace }) {
      const { host, version, campaign } = landing;
      let batch = promotions.orders.findLast(
        (b) =>
          b.day === day &&
          b.project === project &&
          b.campaign === campaign &&
          b.price === price &&
          b.host === host &&
          b.version === version,
      );
      if (!batch) {
        const author = promotions.campaigns.find((c) => c.id === campaign)?.author;
        const commission = author ? Math.floor((price * creators[author].commission) / 100) : 0;
        batch = { day, project, price, ...landing, commission, ids: [], refunds: [] };
        promotions.orders.push(batch);
      }
      batch.ids.push(id);
    },
  };
}

// 佣金只付给原单的唯一归属方。当天购买仍受限，过了两日退货期才按未退订单逐笔结算。
export function clearPromotions(
  s: TradingCompany & { economy: { demand: DemandState } },
  day: number,
  transfers: WorldTransfer[],
) {
  const { orders, campaigns } = s.commerce.promotions;
  if ((s.commerce.promotions.settledThrough ?? 0) >= day) return;
  const creatorsState = s.economy.demand.creators;
  for (const c of campaigns) {
    requireAd(c.accrued <= c.held);
    s.market.held -= c.held;
    c.held = 0;
    if (!c.accrued) continue;
    const recipient = c.author ?? (c.placement.kind === 'search' ? 'google' : 'blibili');
    const label = c.author
      ? creators[c.author].name + ' · 制作费'
      : c.placement.kind === 'search'
        ? '搜索推广'
        : '视频推广';
    spend(
      s,
      transfers,
      'ad:' + day + ':' + c.id,
      'promotion',
      recipient,
      c.accrued,
      label + ' · ' + c.placement.title,
      undefined,
      day,
    );
    if (c.author) {
      const author = creatorsState.find((a) => a.id === c.author)!;
      author.cash += c.accrued;
      s.posts.push({
        day,
        channel: 'video',
        author: c.author,
        text:
          '【商业合作】' +
          s.company +
          '《' +
          c.placement.title +
          '》使用演示 · ' +
          c.placement.host,
      });
    }
    c.spent += c.accrued;
    c.accrued = 0;
  }
  const refunds = new Set(
    transfers
      .filter((t) => t.day === day && t.kind === 'refund' && t.from === 'company')
      .map((t) => t.reference),
  );
  for (const b of orders) {
    if (b.day + 2 !== day) continue;
    b.refunds = b.ids.filter((id) => refunds.has(id));
    if (!b.commission) continue;
    const author = campaigns.find((c) => c.id === b.campaign)?.author;
    const creator = creatorsState.find((a) => a.id === author);
    requireAd(creator);
    for (const id of b.ids) {
      if (refunds.has(id)) continue;
      spend(
        s,
        transfers,
        'commission:' + id,
        'commission',
        creator.id,
        b.commission,
        creators[creator.id].name + ' · 成交佣金',
        id,
        day,
      );
      creator.cash += b.commission;
    }
  }
  s.commerce.promotions.settledThrough = day;
}
