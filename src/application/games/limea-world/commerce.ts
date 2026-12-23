import type { WorldTransfer } from '../../ports/game-store.ts';
import {
  contribution,
  vendors,
  serviceTerms,
  type Commerce,
  type ShopCommand,
} from '../../../shared/games/limea-world/commerce.ts';
import { initialHosting, type HostingCommand } from '../../../shared/games/limea-world/hosting.ts';
import {
  initialPromotions,
  type PromotionCommand,
} from '../../../shared/games/limea-world/promotions.ts';
import { GameCenterError } from '../kernel/model-calls.ts';
import { bidSchedule, book, type Business } from './commissions.ts';
import { spend } from './commerce-payments.ts';
import { manageHosting } from './hosting.ts';
import { adjustPromotion } from './promotions.ts';
import type { DemandState } from './demand.ts';

export type TradingCompany = Business & { commerce: Commerce };
export type CommercialAction = ShopCommand | HostingCommand | PromotionCommand;
export function hasCommerce<T extends Business>(s: T): s is T & TradingCompany {
  return !!s.commerce;
}
export function initialCommerce(): Commerce {
  return {
    hosting: initialHosting(),
    promotions: initialPromotions(),
    shop: { licenses: [], tried: [], installed: false, supported: false },
  };
}
function requireShop(condition: unknown): asserts condition {
  if (!condition) throw new GameCenterError('game-rule');
}

export function commerceAction(s: Business, cmd: CommercialAction, transfers: WorldTransfer[]) {
  requireShop(hasCommerce(s));
  if (cmd.kind === 'hosting') return manageHosting(s, cmd, transfers);
  if (cmd.kind === 'promotion') return adjustPromotion(s, cmd, transfers);
  const action = cmd.action;
  const shop = s.commerce.shop;
  switch (action.op) {
    case 'install':
      requireShop(s.market.openSource && !shop.installed);
      shop.installed = true;
      return;
    case 'support':
      requireShop(s.market.openSource && !shop.supported);
      spend(
        s,
        transfers,
        'plugin-support',
        'support',
        'opensource',
        contribution,
        '赞助单张修复插件',
      );
      shop.supported = true;
      return;
    case 'refund': {
      const license = shop.licenses.find((l) => l.id === action.order);
      requireShop(
        license && license.status === 'pending' && !license.used && s.day < license.day + 2,
      );
      license.status = 'returned';
      const term = serviceTerms(s.commerce, s.market.tools);
      const bid = s.market.offers.find((o) => o.kind === 'service' && o.bid);
      requireShop(!bid || s.cash + license.price >= s.market.held + term.cost - bid.cost);
      requireShop(!bid || !s.staffing || bidSchedule(s, bid));
      book(s, s.day, vendors[license.vendor].name + ' · 退款', license.price);
      const ref = 'software:' + license.id;
      transfers.push({
        id: 'refund:' + ref,
        kind: 'refund',
        reference: ref,
        day: s.day,
        amount: license.price * 100,
        from: license.vendor,
        to: 'company',
      });
      return;
    }
    case 'buy':
    case 'try': {
      const vendor = action.vendor;
      const tool = vendors[vendor];
      const rival = s.market.rivals[tool.index];
      requireShop(rival?.active);
      if (action.op === 'try') {
        requireShop(!shop.tried.includes(vendor));
        shop.tried.push(vendor);
        return;
      }
      requireShop(
        rival.price === action.price &&
          !shop.licenses.some(
            (l) => l.vendor === vendor && (l.status !== 'returned' || l.day === s.day),
          ),
      );
      const id = shop.licenses.length + 1;
      spend(s, transfers, 'software:' + id, 'sale', vendor, rival.price, tool.name + ' · 买断');
      shop.licenses.push({
        id,
        day: s.day,
        vendor,
        price: rival.price,
        status: 'pending',
        used: false,
      });
      return;
    }
  }
}

// 在退货窗口结束前，对手也不能拿这笔钱付经营成本。关店只停止新购，不注销历史授权。
export function settleLicenses(s: TradingCompany, demand: DemandState, day: number) {
  for (const l of s.commerce.shop.licenses) {
    if (l.status !== 'pending' || day !== l.day + 2) continue;
    const rival = demand.rivals.find((r) => r.id === l.vendor);
    requireShop(rival);
    rival.cash += l.price;
    l.status = 'owned';
  }
}
