import type { WorldTransfer } from '../../ports/game-store.ts';
import type { State } from './rules.ts';
import { initialCash, monthlyPayroll } from '../../../shared/games/limea-world/world.ts';
import { graceDays, isMonthEnd, monthStart } from '../../../shared/games/limea-world/calendar.ts';
import { closeStaffDay, finishDepartures } from '../../../shared/games/limea-world/staffing.ts';
import type { MarketReport } from '../../../shared/games/limea-world/market.ts';
import {
  contractors,
  book,
  refreshOffers,
  settleCommissions,
  type Business,
} from './commissions.ts';
import { initialDemand, settleDemand, photoChannel } from './demand.ts';
import { judgementEffects } from './judgements.ts';
import { channelNames } from '../../../shared/games/limea-world/brands.ts';
import { hasCommerce, settleLicenses } from './commerce.ts';
import { openHostingDay } from './hosting.ts';
import { reservePromotions, createTraffic, clearPromotions } from './promotions.ts';

interface PendingSale {
  project: number;
  until: number;
  total: number;
  // 已交付交易在数据库中按笔留档。只保留两天后确需冲销的原单。
  returns: Pick<WorldTransfer, 'id' | 'from' | 'amount'>[];
}
export interface Economy {
  demand: ReturnType<typeof initialDemand>;
  commissions: ReturnType<typeof contractors>;
  pending: PendingSale[];
}
type CommercialWorld = State & Business & { economy: Economy };

export function isBusiness(s: State): s is CommercialWorld {
  return !!s.market && !!s.economy;
}

export function openBusiness(s: State): CommercialWorld {
  const economy: Economy = { demand: initialDemand(), commissions: contractors(), pending: [] };
  const company: CommercialWorld = {
    ...s,
    economy,
    market: {
      held: 0,
      wageReserve: 0,
      arrears: 0,
      profit: 0,
      verdict: 'running',
      tools: false,
      openSource: false,
      offers: [],
      contracts: [],
      paused: [],
      reports: [],
      rivals: economy.demand.rivals.map(({ score, price, active }) => ({ score, price, active })),
    },
  };
  company.rivals[0]!.name = '向岛软件';
  company.rivals[1]!.name = '拾光工坊';
  const channel = photoChannel(s.seed);
  company.posts.push({
    day: 1,
    author: 'press',
    channel,
    text:
      '毕业季调研 · 摄影师最近集中在' +
      channelNames[channel] +
      '找合影修复工具。开源单张修图插件还在测试。',
  });
  company.rivals.forEach((r, i) => {
    r.score = company.market.rivals[i]!.score;
  });
  refreshBusiness(company);
  return company;
}

function outstanding(e: Economy) {
  return e.pending.reduce((sum, b) => sum + b.total, 0);
}
export function refreshBusiness(s: CommercialWorld) {
  const m = s.market;
  m.profit = s.cash - initialCash - m.arrears;
  refreshOffers(s, outstanding(s.economy));
  if (hasCommerce(s) && !s.closed) {
    m.held += reservePromotions(s);
    for (const offer of m.offers) {
      if (!offer.bid && !offer.blocked && offer.cost > s.cash - m.held) offer.blocked = 'cash';
    }
  }
}

function release(
  s: CommercialWorld,
  day: number,
  report: MarketReport,
  transfers: WorldTransfer[],
) {
  for (const batch of s.economy.pending) {
    if (batch.until !== day) continue;
    const p = s.projects.find((p) => p.id === batch.project)!;
    let returned = 0;
    for (const sale of batch.returns) {
      returned += sale.amount / 100;
      transfers.push({
        day,
        id: 'refund:' + sale.id,
        kind: 'refund',
        from: 'company',
        to: sale.from,
        amount: sale.amount,
        reference: sale.id,
      });
    }
    book(s, day, p.title + ' · 退款', -returned);
    p.revenue -= returned;
    p.refunds += batch.returns.length;
    report.returned += returned;
    report.refunds += batch.returns.length;
    report.released += batch.total - returned;
  }
  s.economy.pending = s.economy.pending.filter((b) => b.until > day);
  const bids = s.market.offers.reduce(
    (sum, o) => sum + (o.bid && o.deadline > day ? o.cost : 0),
    0,
  );
  s.market.held = outstanding(s.economy) + s.market.wageReserve + bids;
  if (hasCommerce(s)) {
    s.market.held += s.commerce.promotions.campaigns.reduce((sum, c) => sum + c.held, 0);
    clearPromotions(s, day, transfers);
    settleLicenses(s, s.economy.demand, day);
  }
}

function launch(s: CommercialWorld) {
  for (const p of s.projects) {
    if (p.status !== 'active' || p.due !== s.day) continue;
    p.status = 'sold';
    s.posts.push({
      day: s.day,
      author: p.author,
      channel: p.channel,
      text: s.company + ' 发布《' + p.title + '》。' + p.description,
    });
  }
}

function trade(s: CommercialWorld, report: MarketReport, transfers: WorldTransfer[]) {
  const m = s.market;
  const { day, seed } = s;
  const allPublished = s.projects.filter((p) => p.status === 'sold');
  const listings = allPublished.filter((p) => !m.paused.includes(p.id));
  const result = settleDemand(s.economy.demand, {
    day,
    seed,
    listings,
    allPublished,
    ...(s.director ? { effects: judgementEffects(s) } : {}),
    ...(hasCommerce(s) ? { traffic: createTraffic(s, transfers) } : {}),
  });
  transfers.push(...result.transfers);
  const originals = new Map(result.transfers.map((row) => [row.id, row]));
  for (const sale of result.sales) {
    const p = listings.find((item) => item.id === sale.project)!;
    p.reach += sale.reach;
    p.orders += sale.orders;
    p.revenue += sale.income;
    p.followers += sale.followers;
    s.followers += sale.followers;
    report.reach += sale.reach;
    report.orders += sale.orders;
    if (p.kind === 'product' && sale.income) {
      report.sales += sale.income;
      const returns = sale.refundIds.map((key) => {
        const { id, from, amount } = originals.get(key)!;
        return { id, from, amount };
      });
      s.economy.pending.push({ project: p.id, total: sale.income, until: day + 2, returns });
    } else report.media += sale.income;
    book(s, day, p.title + (p.kind === 'product' ? ' · 销售' : ' · 分成'), sale.income);
  }
  s.heat = result.heat;
  m.rivals = result.rivals;
  m.openSource = result.openSource;
  s.rivals.forEach((r, i) => {
    r.score = m.rivals[i]!.score;
  });
  for (const article of result.news) {
    s.posts.push({ day, ...article });
    s.log.push({
      day,
      role: article.author,
      note: article.text,
      purpose: 'market',
      subject: '澄湾市场',
      source: 'local',
    });
  }
  report.headline = result.news[0]?.text ?? '';
}

function pay(s: CommercialWorld, day: number, amount: number, transfers: WorldTransfer[]) {
  if (!amount) return;
  book(s, day, '工资与房租', -amount);
  transfers.push({
    day,
    id: 'payroll:' + day,
    kind: 'payroll',
    from: 'company',
    to: 'payroll',
    amount: amount * 100,
  });
  s.market.arrears -= amount;
}

function closeMonth(s: CommercialWorld, transfers: WorldTransfer[]) {
  const m = s.market;
  const payroll = monthlyPayroll(s);
  m.arrears = payroll;
  // 开市已预留的工资先付。当天新收的款项不能倒流用于当日支付。
  pay(s, s.day, m.wageReserve, transfers);
  const months = (m.months ??= []);
  const start = monthStart(s.day);
  let income = 0;
  let expenses = 0;
  for (const entry of s.ledger) {
    if (entry.day < start || entry.day > s.day) continue;
    if (entry.amount > 0) income += entry.amount;
    else expenses -= entry.amount;
  }
  // 补发的上月欠薪计入本月现金流，利润只在欠薪发生的月份计入成本。
  const profit = income - expenses - m.arrears + (months.at(-1)?.arrears ?? 0);
  months.push({
    day: s.day,
    opening: s.cash - income + expenses,
    closing: s.cash,
    income,
    expenses,
    payroll,
    arrears: m.arrears,
    profit,
  });
}

function settleArrears(s: CommercialWorld, transfers: WorldTransfer[]) {
  // 先履约并结清当日到期的退款和佣金，仍在退货期的货款不能用于补薪。
  pay(s, s.day, Math.min(s.market.arrears, s.cash - s.market.held), transfers);
  if (s.market.arrears && s.day - monthStart(s.day) + 1 >= graceDays) {
    s.market.verdict = 'default';
    s.closed = true;
  }
}

// 在同一份克隆内完成整日。只有 game_matches 与逐笔收支同时提交后才发布视图。
export function advanceBusiness(s: CommercialWorld, transfers: WorldTransfer[]) {
  const report: MarketReport = {
    day: s.day,
    reach: 0,
    orders: 0,
    refunds: 0,
    sales: 0,
    media: 0,
    services: 0,
    returned: 0,
    released: 0,
    headline: '',
  };
  // 交付当天仍消耗精力。中标从次日开始工作，落选和交付则在今天收工后释放。
  if (s.staffing) closeStaffDay(s);
  launch(s);
  report.services = settleCommissions(s, s.economy.commissions, transfers);
  if (s.staffing) finishDepartures(s, true);
  trade(s, report, transfers);
  release(s, s.day, report, transfers);
  if (isMonthEnd(s.day)) closeMonth(s, transfers);
  else if (s.market.arrears) settleArrears(s, transfers);
  if (!s.closed) {
    s.day++;
    if (hasCommerce(s)) {
      // 先给次日工资和未截止的报价留钱，随后才允许续费和新投放。
      refreshOffers(s, outstanding(s.economy));
      openHostingDay(s, transfers);
    }
  }
  s.market.reports.push(report);
}
