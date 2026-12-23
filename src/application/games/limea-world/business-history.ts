import { detailDays, isMonthEnd, monthStart } from '../../../shared/games/limea-world/calendar.ts';
import type { MarketView } from '../../../shared/games/limea-world/market.ts';
import type { Promotions } from '../../../shared/games/limea-world/promotions.ts';
import type { World } from '../../../shared/games/limea-world/world.ts';

// 逐笔流水由数据库保存。过了明细窗口的订单早已结清，推广效果仍需累计。
function archiveOrders(promotions: Promotions, through: number) {
  const campaigns = new Map(promotions.campaigns.map((c) => [c.id, c]));
  promotions.orders = promotions.orders.filter((row) => {
    if (row.day > through) return true;
    const campaign = row.campaign && campaigns.get(row.campaign);
    if (campaign) {
      const totals = (campaign.archived ??= { revenue: 0, orders: 0, refunds: 0, fees: 0 });
      const count = row.ids.length - row.refunds.length;
      totals.orders += row.ids.length;
      totals.refunds += row.refunds.length;
      totals.revenue += count * row.price;
      totals.fees += count * row.commission;
    }
    return false;
  });
  promotions.traffic = promotions.traffic.filter((r) => r.day > through);
}

/** 只在当天结算完成后归档。付款、退款和判断所需的有效记录不能提前丢弃。 */
export function trimBusinessHistory(w: World & { market: MarketView }) {
  const through = (w.market.reports.at(-1)?.day ?? 0) - detailDays;
  if (through < 1) return;
  w.market.reports = w.market.reports.slice(-detailDays);
  if (w.commerce) archiveOrders(w.commerce.promotions, through);
  if (!isMonthEnd(through)) return;
  // 保留各项目最近一次判断，避免旧作在裁剪后被当成刚首发。
  if (w.director) {
    const history = w.director.judgements;
    const latest = new Map(history.map((row) => [row.project, row]));
    w.director.judgements = history.filter((r) => r.day > through || latest.get(r.project) === r);
  }
  const month = w.market.months?.find((row) => row.day === through);
  if (!month) return;
  const first = monthStart(through);
  const summary: World['ledger'] = [];
  if (month.income) summary.push({ day: through, amount: month.income, label: '月度收入合计' });
  if (month.expenses)
    summary.push({ day: through, amount: -month.expenses, label: '月度支出合计' });
  w.ledger = [
    ...w.ledger.filter((row) => row.day < first),
    ...summary,
    ...w.ledger.filter((row) => row.day > through),
  ];
}
