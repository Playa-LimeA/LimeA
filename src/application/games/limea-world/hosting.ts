import {
  domainLimit,
  domainQuote,
  hostingPlans,
  invalidCopy,
  revisionLimit,
  type DomainLease,
  type Hosting,
  type HostingCommand,
} from '../../../shared/games/limea-world/hosting.ts';
import { lastDay } from '../../../shared/games/limea-world/world.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { GameCenterError } from '../kernel/model-calls.ts';
import type { TradingCompany } from './commerce.ts';
import { spend } from './commerce-payments.ts';

function requireRule(valid: unknown): asserts valid {
  if (!valid) throw new GameCenterError('game-rule');
}

function renew(
  s: TradingCompany,
  d: DomainLease,
  fee: number,
  transfers: WorldTransfer[],
  atOpening = false,
) {
  const h = s.commerce.hosting;
  requireRule(s.day < d.until + 2 && d.until <= lastDay && fee === domainQuote(h, d.host)?.renewal);
  spend(s, transfers, 'renew:' + (h.sequence + 1), 'renew', 'registrar', fee, d.host + ' · 续费');
  h.sequence++;
  // 开市续费不中断解析，只有停用后补缴才重新等待收录。
  if (!atOpening && s.day >= d.until) d.since = s.day;
  d.until += 7;
}

/** 每天先预留工资、已承诺的制作费和受限货款，再按注册顺序处理授权。 */
export function openHostingDay(s: TradingCompany, transfers: WorldTransfer[]) {
  const h = s.commerce.hosting;
  h.domains = h.domains.filter((d) => s.day < d.until + 2);
  for (const d of h.domains) {
    const auto = d.policy;
    if (!auto || auto.count <= 0 || d.until !== s.day) continue;
    const price = domainQuote(h, d.host)!.renewal;
    if (price > auto.cap || s.cash - s.market.held - price < auto.floor) continue;
    renew(s, d, price, transfers, true);
    if (--auto.count === 0) delete d.policy;
  }
}

function setLive(h: Hosting, project: number, version: number, since: number) {
  h.live = h.live.filter((p) => p.project !== project);
  h.live.push({ project, version, since });
}

function requireProduct(s: TradingCompany, id: number) {
  requireRule(
    s.projects.some((p) => p.id === id && p.kind === 'product' && p.status === 'sold') &&
      !s.market.paused.includes(id),
  );
}

export function manageHosting(s: TradingCompany, cmd: HostingCommand, transfers: WorldTransfer[]) {
  const h = s.commerce.hosting;
  const a = cmd.action;
  switch (a.op) {
    case 'register': {
      const quote = domainQuote(h, a.host);
      requireRule(
        quote && !quote.taken && a.price === quote.price && h.domains.length < domainLimit,
      );
      const lease = h.sequence + 1;
      spend(
        s,
        transfers,
        'domain:' + lease,
        'domain',
        'registrar',
        quote.price,
        quote.host + ' · 注册',
      );
      h.sequence = lease;
      if (quote.promotional && !h.usedPromos.includes(quote.suffix))
        h.usedPromos.push(quote.suffix);
      h.domains.push({ host: quote.host, lease, since: s.day, until: s.day + 7 });
      break;
    }
    case 'automatic':
    case 'renew': {
      const d = h.domains.find((d) => d.lease === a.lease);
      requireRule(d && s.day < d.until + 2);
      if (a.op === 'renew') renew(s, d, a.price, transfers);
      else if (!a.policy.count) delete d.policy;
      else {
        requireRule(s.day < d.until && d.until <= lastDay);
        d.policy = { ...a.policy };
      }
      break;
    }
    case 'plan': {
      const plan = hostingPlans[a.plan];
      const same = a.plan === h.plan;
      requireRule(plan.cost === a.price && (!same || (a.plan !== 'free' && h.until <= lastDay)));
      if (a.price) {
        spend(
          s,
          transfers,
          'hosting:' + (h.sequence + 1),
          'hosting',
          'cloud:' + a.plan,
          a.price,
          plan.name + ' · 官网托管',
        );
        h.sequence++;
      }
      h.until = a.plan === 'free' ? 0 : (same ? Math.max(h.until, s.day) : s.day) + 7;
      h.plan = a.plan;
      break;
    }
    case 'publish': {
      requireProduct(s, a.project);
      requireRule(
        h.versions.length < revisionLimit && !invalidCopy(a.title) && !invalidCopy(a.body),
      );
      const version = h.versions.length + 1;
      h.versions.push({ project: a.project, version, day: s.day, title: a.title, body: a.body });
      setLive(h, a.project, version, s.day);
      break;
    }
    case 'restore': {
      const v = h.versions.find((v) => v.version === a.version);
      requireRule(v && !h.live.some((p) => p.version === v.version));
      requireProduct(s, v.project);
      setLive(h, v.project, v.version, s.day);
      break;
    }
    case 'unpublish':
      requireRule(h.live.some((p) => p.project === a.project));
      h.live = h.live.filter((p) => p.project !== a.project);
      break;
  }
}
