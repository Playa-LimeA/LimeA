import type { WorldTransfer } from '../../ports/game-store.ts';
import { isMonthEnd, monthNumber, monthStart } from '../../../shared/games/limea-world/calendar.ts';
import { effectiveLicense, serviceTerms } from '../../../shared/games/limea-world/commerce.ts';
import {
  canAssign,
  departmentStaff,
  finishDepartures,
  productionDays,
} from '../../../shared/games/limea-world/staffing.ts';
import {
  licensePrice,
  type MarketAction,
  type MarketOffer,
  type MarketView,
} from '../../../shared/games/limea-world/market.ts';
import {
  offerRole,
  occupied,
  monthlyPayroll,
  hasSample,
  canPauseListing,
  type World,
} from '../../../shared/games/limea-world/world.ts';
import { GameCenterError } from '../kernel/model-calls.ts';

export type Business = World & { market: MarketView; seed: number };
const service = [
  '星光照相馆 · 毕业合影精修',
  '向晚中学 · 证件照换底',
  '南街印社 · 纪念册校色',
  '东屿工作室 · 航拍修片',
  '澄湾大学 · 学院合影',
  '青柠咖啡 · 门店写真',
  '晨报摄影部 · 灯会选片',
  '灯塔旅社 · 客房图更新',
  '热岛乐队 · 巡演海报',
  '山海影像 · 婚礼快修',
  '海港画廊 · 旧照片修复',
  '潮汐交通 · 航线宣传照',
];
const sponsor = [
  '白鲸汽水 · 城市漫步',
  '青柠咖啡 · 探店短片',
  '山海影像 · 器材横评',
  '澄湾灯塔 · 日落直播',
  '潮汐交通 · 海岛攻略',
  '南街印社 · 毕业纪念',
];
const windows = [
  {
    kind: 'service' as const,
    dates: [1, 3, 5, 7, 9, 11, 13, 15, 17, 20, 23, 26],
    titles: service,
    cost: 400,
  },
  { kind: 'sponsor' as const, dates: [4, 8, 12, 16, 21, 27], titles: sponsor, cost: 500 },
];

// 投标先占一人，改价或变更授权只重算该人的工期，不将已承诺的报价转派给别人。
export function bidSchedule(s: Business, offer: MarketOffer) {
  const base = offer.kind === 'service' ? serviceTerms(s.commerce, s.market.tools).days : 2;
  for (const member of departmentStaff(s, offerRole(offer.kind))) {
    // 已报价者保留原档期，包括在等待交接期间。只有新投标才检查是否能接新工作。
    if (offer.bid ? offer.workerId !== member.id : !canAssign(member)) continue;
    const days = productionDays(base, member.ability);
    return { workerId: member.id, days };
  }
}

// 同一档位只开放一轮密封报价。撤销和重报不重新抽取竞争者。
export function refreshOffers(s: Business, unsettled: number) {
  const m = s.market;
  const previous = m.offers;
  m.offers = [];
  m.wageReserve = 0;
  m.held = unsettled;
  if (s.closed) return;
  const offset = monthStart(s.day) - 1;
  const firstId = (monthNumber(s.day) - 1) * (service.length + sponsor.length) + 1;
  for (const w of windows) {
    const i = w.dates.findIndex((day) => offset + day >= s.day);
    if (i < 0) continue;
    const id = firstId + i + (w.kind === 'service' ? 0 : service.length);
    const { bid, workerId } = previous.find((o) => o.id === id) ?? {};
    const terms =
      w.kind === 'service' ? serviceTerms(s.commerce, m.tools) : { cost: w.cost, days: 2 };
    if (bid) m.held += terms.cost;
    m.offers.push({
      id,
      kind: w.kind,
      title: w.titles[i]!,
      deadline: offset + w.dates[i]!,
      budget: 4000,
      ...terms,
      ...(bid ? { bid } : {}),
      ...(bid && workerId ? { workerId } : {}),
    });
  }
  if (isMonthEnd(s.day)) {
    m.wageReserve = Math.min(monthlyPayroll(s), s.cash - m.held);
    m.held += m.wageReserve;
  } else if (m.arrears) {
    // 补救期保留原有排期，暂停新报价、投放与自动续费。
    m.held = s.cash;
  }
  // 先恢复两类报价的占用，再检查空闲人选，兼岗主管只能出现在其中一单。
  for (const o of m.offers) {
    if (s.staffing) {
      const schedule = bidSchedule(s, o);
      if (schedule) o.days = schedule.days;
      else if (o.bid) throw new GameCenterError('game-rule');
      else o.blocked = 'busy';
    } else if (occupied(s, offerRole(o.kind), o.id)) o.blocked = 'busy';
    if (o.bid || o.blocked) continue;
    if (o.kind === 'sponsor' && !hasSample(s)) o.blocked = 'content';
    else if (s.cash - m.held < o.cost) o.blocked = 'cash';
  }
}

export function book(s: Business, day: number, label: string, amount: number) {
  if (!amount) return;
  s.cash += amount;
  s.ledger.push({ day, label, amount });
}

export function adjustBusiness(s: Business, cmd: MarketAction, transfers: WorldTransfer[]) {
  const m = s.market;
  if (cmd.kind === 'buy-license') {
    if (m.tools || s.cash - m.held < licensePrice) throw new GameCenterError('game-rule');
    m.tools = true;
    book(s, s.day, '批量修图授权', -licensePrice);
    transfers.push({
      id: 'license',
      from: 'company',
      to: 'vendor:batch',
      day: s.day,
      amount: licensePrice * 100,
      kind: 'license',
    });
  } else if (cmd.kind === 'bid') {
    const o = m.offers.find((x) => x.id === cmd.offer);
    if (!o || o.blocked) throw new GameCenterError('game-rule');
    if (cmd.amount === 0 && o.bid) {
      delete o.bid;
      delete o.workerId;
      if (s.staffing) finishDepartures(s);
    } else if (cmd.amount >= Math.ceil(o.budget / 2) && cmd.amount <= o.budget) {
      if (s.staffing) {
        const schedule = bidSchedule(s, o);
        if (!schedule) throw new GameCenterError('game-rule');
        o.workerId = schedule.workerId;
        o.days = schedule.days;
      }
      o.bid = cmd.amount;
    } else throw new GameCenterError('game-rule');
  } else {
    const p = s.projects.find((x) => x.id === cmd.project);
    if (!p || p.status !== 'sold' || (p.kind === 'content' ? cmd.price !== 0 : cmd.price < 1))
      throw new GameCenterError('game-rule');
    if (cmd.paused && !canPauseListing(s, p)) throw new GameCenterError('game-rule');
    p.price = cmd.price;
    m.paused = m.paused.filter((id) => id !== p.id);
    if (cmd.paused) m.paused.push(p.id);
  }
}

interface Contractor {
  id: string;
  kind: MarketOffer['kind'];
  cash: number;
  busyUntil: number;
  audience: number;
}
export interface CommissionBook {
  contractors: Contractor[];
  jobs: { offer: number; due: number; amount: number; provider: string }[];
}
export function contractors(): CommissionBook {
  const contractors: Contractor[] = [];
  for (const kind of ['service', 'sponsor'] as const) {
    for (let i = 0; i < 2; i++)
      contractors.push({
        kind,
        id: 'vendor:' + kind + ':' + i,
        cash: 2000,
        busyUntil: 0,
        audience: i ? 250 : 120,
      });
  }
  return { contractors, jobs: [] };
}

// 无状态、按档期与主体抽样。同一次改价不改变同行的投标。
function draw(seed: number, key: string) {
  let value = seed;
  for (const char of key) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  return (value ^ (value >>> 15)) >>> 0;
}
function compete(
  s: Business,
  registry: CommissionBook,
  o: MarketOffer,
  transfers: WorldTransfer[],
) {
  const score = (id: string, price: number, audience: number) => {
    const relevance = draw(s.seed, o.id + ':fit:' + id) % 500;
    const reputation = o.kind === 'sponsor' ? Math.min(800, audience) : 0;
    return o.budget - price + relevance + reputation;
  };
  const bids = registry.contractors.flatMap((v) => {
    if (v.kind !== o.kind || v.cash < (o.kind === 'service' ? 400 : 500) || v.busyUntil >= s.day)
      return [];
    const amount = 3100 + (draw(s.seed, o.id + ':price:' + v.id) % 901);
    return [{ provider: v.id, amount, score: score(v.id, amount, v.audience) }];
  });
  if (o.bid && (o.kind === 'service' || hasSample(s)))
    bids.push({ provider: 'company', amount: o.bid, score: score('company', o.bid, s.followers) });
  const best = bids.sort(
    (a, b) =>
      b.score - a.score || draw(s.seed, o.id + a.provider) - draw(s.seed, o.id + b.provider),
  )[0];
  if (!best) return;
  const won = best.provider === 'company';
  const production = won ? o.cost : o.kind === 'service' ? 400 : 500;
  const due = s.day + o.days;
  if (o.bid)
    s.market.contracts.push({
      id: o.id,
      kind: o.kind,
      title: o.title,
      amount: o.bid,
      cost: o.cost,
      due,
      ...(o.workerId && { workerId: o.workerId }),
      status: won ? 'working' : 'lost',
    });
  if (won) {
    book(s, s.day, o.title + ' · 制作', -o.cost);
    const license = o.kind === 'service' && s.commerce && effectiveLicense(s.commerce);
    if (license) license.used = true;
  } else {
    const vendor = registry.contractors.find((v) => v.id === best.provider)!;
    vendor.cash -= production;
    vendor.busyUntil = s.day + 2;
  }
  transfers.push({
    id: 'production:' + o.id,
    from: best.provider,
    to: 'supplies',
    day: s.day,
    amount: production * 100,
    kind: 'production',
  });
  registry.jobs.push({
    offer: o.id,
    due: won ? due : s.day + 2,
    amount: best.amount,
    provider: best.provider,
  });
  if (o.bid)
    s.log.push({
      role: offerRole(o.kind),
      day: s.day,
      source: 'local',
      purpose: 'market',
      subject: o.title,
      note: won ? '中标，预计第 ' + due + ' 天交付。' : '客户选择了其他报价，制作费已释放。',
    });
}

export function settleCommissions(
  s: Business,
  registry: CommissionBook,
  transfers: WorldTransfer[],
) {
  for (const o of s.market.offers) if (o.deadline === s.day) compete(s, registry, o, transfers);
  let received = 0;
  for (const job of registry.jobs) {
    if (job.due !== s.day) continue;
    transfers.push({
      id: 'contract:' + job.offer,
      from: 'client:' + job.offer,
      to: job.provider,
      day: s.day,
      amount: job.amount * 100,
      kind: 'contract',
    });
    if (job.provider === 'company') {
      const c = s.market.contracts.find((x) => x.id === job.offer)!;
      c.status = 'paid';
      book(s, s.day, c.title + ' · 验收', job.amount);
      received += job.amount;
      if (c.kind === 'sponsor')
        s.posts.push({
          day: s.day,
          author: 'growth',
          channel: 'video',
          text: '【商业合作】' + c.title + ' · ' + s.company + ' 出品',
        });
    } else registry.contractors.find((v) => v.id === job.provider)!.cash += job.amount;
  }
  registry.jobs = registry.jobs.filter((j) => j.due > s.day);
  return received;
}
