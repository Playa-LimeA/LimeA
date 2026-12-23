import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { publicCommerce } from '../../../shared/games/limea-world/commerce.ts';
import { defaultHost } from '../../../shared/games/limea-world/hosting.ts';
import {
  orderDetails,
  sponsorPlacements,
  type PromotionCommand,
} from '../../../shared/games/limea-world/promotions.ts';
import { initialCommerce } from './commerce.ts';
import { trimBusinessHistory } from './business-history.ts';
import { advanceBusiness, openBusiness, refreshBusiness } from './economy.ts';
import { initial } from './rules.ts';
import { adjustPromotion, createTraffic, clearPromotions } from './promotions.ts';

const target = { kind: 'promotion', project: 1, host: 'apps.world' } as const;
const search = {
  ...target,
  action: 'create',
  channel: 'search',
  keyword: '合影',
  bid: 2,
  daily: 120,
  total: 360,
} as const;
const book = { ...target, action: 'book', creator: 'blogA' } as const;
function setup(day = 1) {
  const s = Object.assign(openBusiness(initial('柠檬', [], 7)), { commerce: initialCommerce() });
  const product = s.projects[0]!;
  product.status = 'sold';
  s.day = day;
  refreshBusiness(s);
  const transfers: WorldTransfer[] = [];
  const { promotions: p, hosting: h } = s.commerce;
  function act(cmd: PromotionCommand) {
    adjustPromotion(s, cmd, transfers);
    refreshBusiness(s);
  }
  function advance() {
    advanceBusiness(s, transfers);
    refreshBusiness(s);
  }
  function publish() {
    h.versions.push({ project: 1, version: 1, title: '毕业照小助手', body: '合影', day: 1 });
    h.live.push({ project: 1, version: 1, since: 1 });
  }
  return { s, p, h, act, advance, publish, transfers };
}

test('广告须落到本公司的在售产品，浏览不收费，停投立即释放预算', () => {
  const { s, p, act, transfers, advance } = setup();
  assert.throws(() => act({ ...search, project: 2 }), /game-rule/);
  assert.throws(() => act({ ...search, keyword: '便签' }), /game-rule/);
  assert.throws(() => act({ ...search, host: 'evil.com' }), /game-rule/);
  assert.throws(() => act({ ...search, daily: 9999 }), /game-rule/);
  act(search);
  for (let i = 0; i < 3; i++) refreshBusiness(s);
  assert.equal(s.market.held, 120);
  const before = structuredClone(s);
  const placement = sponsorPlacements(p, s.day)[0]!;
  assert.equal(placement.keyword, '合影');
  assert.ok(!('daily' in placement));
  placement.host = 'alien.com';
  assert.ok(!JSON.stringify(publicCommerce(s)).includes('"campaigns"'));
  assert.deepEqual(s, before);
  act({ kind: 'promotion', action: 'stop', id: 1 });
  assert.equal(s.market.held, 0);
  assert.deepEqual(sponsorPlacements(p, s.day), []);
  advance();
  assert.ok(!transfers.some((t) => t.kind === 'promotion'));
});

test('归档只合并超过 90 天的已结订单，原推广的退款与佣金不丢失、不重复', () => {
  const { s, p, act, advance } = setup();
  act(book);
  for (let i = 0; i < 91; i++) advance();
  const batch = { project: 1, host: target.host, campaign: 1, price: 100, commission: 5 };
  const recent = { ...batch, day: 90, ids: ['pending'], refunds: [] };
  p.orders = [{ ...batch, day: 1, ids: ['first', 'second', 'third'], refunds: ['second'] }, recent];
  trimBusinessHistory(s);
  trimBusinessHistory(s);
  assert.deepEqual(p.orders, [recent]);
  assert.deepEqual(p.campaigns[0]!.archived, { revenue: 200, orders: 3, refunds: 1, fees: 10 });
  assert.equal(s.market.reports[0]!.day, 2);
});

test('本月停投不返还投放名额，次月可继续创建且保留唯一编号', () => {
  const { s, p, act, advance } = setup(30);
  for (let i = 1; i <= 48; i++) {
    act(search);
    act({ kind: 'promotion', action: 'stop', id: i });
  }
  assert.throws(() => act(search), /game-rule/);
  advance();
  assert.equal(s.day, 31);
  act(search);
  assert.equal(p.campaigns.at(-1)!.id, 49);
  assert.equal(p.campaigns.at(-1)!.end, 60);
  act({ kind: 'promotion', action: 'stop', id: 49 });
  assert.equal(p.campaigns.at(-1)!.stopped, true);
});

test('每份需求只有一个搜索位置，按出价与相关度排序，点击费和视频展示费不突破预算', () => {
  const { s, p, act, transfers } = setup();
  act({ ...search, keyword: '摄影', bid: 3 });
  act({ ...search, daily: 2, total: 2 });
  act({ ...search, channel: 'video', keyword: '', daily: 4, total: 4 });
  assert.equal(sponsorPlacements(p, 1)[0]!.keyword, '合影');
  const [adjacent, strong, video] = p.campaigns;
  const traffic = createTraffic(s, transfers);
  const before = s.cash;
  const projects = [1];
  traffic.visit(projects, (key) => (key.startsWith('click:') ? 1 : 0));
  assert.equal(strong.impressions, 1);
  assert.equal(strong.accrued, 0);
  assert.equal(video.accrued, 2);
  assert.equal(adjacent.impressions, 0);
  for (let i = 0; i < 5; i++) traffic.visit(projects, () => 0);
  clearPromotions(s, s.day, transfers);
  assert.equal(s.market.held, 0);
  assert.equal(strong.spent, 2);
  assert.equal(video.spent, 4);
  assert.equal(adjacent.spent, 12);
  assert.equal(before - s.cash, 18);
  s.day++;
  refreshBusiness(s);
  assert.deepEqual(
    sponsorPlacements(p, s.day).map((a) => a.keyword),
    ['摄影'],
  );
});

test('多渠道按实际到站先后归因，单纯展示不能抢走前一次点击', () => {
  const { s, act, transfers } = setup();
  act(search);
  act({ ...search, channel: 'video' });
  const traffic = createTraffic(s, transfers);
  const lastSearch = traffic.visit([1], (key) => (key === 'time:search' ? 0.8 : 0));
  assert.equal(lastSearch.get(1)?.campaign, 1);
  const lastVideo = traffic.visit([1], (key) => (key === 'time:video' ? 0.8 : 0));
  assert.equal(lastVideo.get(1)?.campaign, 2);
  const onlySearch = traffic.visit([1], (key) =>
    key === 'time:video' || key === 'click:video' ? 0.8 : 0,
  );
  assert.equal(onlySearch.get(1)?.campaign, 1);
});

test('只冻结今天能支付的整次出价，暂停销售与月末工资优先，末日新单不能垫付广告', () => {
  const { s, act, p, advance, transfers } = setup(29);
  s.cash = 5;
  refreshBusiness(s);
  act(search);
  assert.equal(s.market.held, 4);
  assert.throws(() => act({ ...search, channel: 'video' }), /game-rule/);
  s.market.paused = [1];
  refreshBusiness(s);
  assert.equal(s.market.held, 0);
  assert.deepEqual(sponsorPlacements(p, s.day), []);
  s.market.paused = [];
  refreshBusiness(s);
  assert.equal(s.market.held, 4);
  advance();
  assert.equal(s.market.wageReserve, 1);
  assert.equal(p.campaigns[0]!.spent, 4);
  assert.equal(p.campaigns[0]!.held, 0);
  advance();
  assert.equal(s.market.held, s.cash);
  assert.equal(s.market.arrears, 19999);
  assert.throws(() => act(search), /game-rule/);
  assert.equal(transfers.filter((t) => t.kind === 'promotion').length, 1);
  assert.ok(s.cash >= 0);
});

test('多个官网地址共用访问和试用额度，试用失败不覆盖其他成功到站，续租保留旧链，换租则停', () => {
  const { s, p, h, act, transfers, publish } = setup(2);
  publish();
  h.domains.push({ host: 'lime.com', lease: 9, since: 2, until: 5 });
  act({ ...search, host: 'lime.com', daily: 400, total: 500 });
  const traffic = createTraffic(s, transfers);
  const pick = (key: string) => (key === 'site' ? 1 : 0);
  for (let i = 0; i < 115; i++) {
    const landed = traffic.visit([1], pick);
    assert.equal(landed.has(1), i < 30);
  }
  assert.equal(p.traffic[0]!.visits, 100);
  assert.equal(p.traffic[0]!.blocked, 15);
  assert.equal(p.traffic[0]!.attempts, 100);
  assert.equal(p.traffic[0]!.trials, 30);
  clearPromotions(s, s.day, transfers);
  s.day++;
  h.domains[0]!.until = 12;
  h.live[0]!.version = 2;
  h.versions.push({ ...h.versions[0]!, version: 2 });
  refreshBusiness(s);
  assert.equal(sponsorPlacements(p, s.day)[0]!.version, 2);
  h.domains[0]!.lease++;
  refreshBusiness(s);
  assert.equal(s.market.held, 0);
  assert.deepEqual(sponsorPlacements(p, s.day), []);
});

test('同一顾客在官网、商城和付费渠道之间只成交一次，博主只按两日后未退的原单收佣', () => {
  const { s, p, act, advance, transfers, publish } = setup(2);
  publish();
  act({ ...search, host: defaultHost });
  act({ ...search, channel: 'video' });
  act(book);
  assert.throws(() => act(book), /game-rule/);
  advance();
  assert.throws(() => act({ kind: 'promotion', action: 'stop', id: 3 }), /game-rule/);
  assert.ok(!transfers.some((t) => t.kind === 'commission'));
  for (let i = 0; i < 4; i++) advance();
  const sales = transfers.filter((t) => t.kind === 'sale' && t.to === 'company');
  const orders = orderDetails(p);
  assert.equal(new Set(sales.map((t) => t.from)).size, sales.length);
  assert.equal(new Set(orders.map((o) => o.id)).size, sales.length);
  assert.equal(orders.length, sales.length);
  const attributed = orders.filter((o) => o.campaign === 3);
  const commission = transfers.filter((t) => t.kind === 'commission');
  assert.ok(attributed.some((o) => o.refunded));
  assert.ok(commission.length > 0);
  assert.equal(transfers.filter((t) => t.kind === 'promotion' && t.to === 'blogA').length, 1);
  for (const order of attributed) {
    const rows = commission.filter((t) => t.reference === order.id);
    assert.equal(rows.length, order.refunded ? 0 : 1);
    if (!order.refunded) {
      assert.equal(rows[0]!.day, order.day + 2);
      assert.equal(rows[0]!.amount, 200);
    }
  }
  assert.equal(commission.length, attributed.filter((o) => !o.refunded).length);
  assert.ok(s.market.held <= s.cash);
});

test('博主首次履约前可撤销，过期链接不再获客，预留余额不会负数', () => {
  const { p, s, act, h, advance, publish, transfers } = setup(2);
  publish();
  act(book);
  act({ kind: 'promotion', action: 'stop', id: 1 });
  assert.equal(s.market.held, 0);
  act({ ...book, host: defaultHost });
  advance();
  h.live = [];
  refreshBusiness(s);
  assert.deepEqual(sponsorPlacements(p, s.day), []);
  advance();
  assert.ok(p.campaigns[1]!.broken > 0);
  assert.ok(!p.orders.some((o) => o.day === 3 && o.campaign === 2));
  assert.equal(transfers.filter((t) => t.kind === 'promotion').length, 1);
  assert.ok(s.market.held >= 0);
});

test('跨月档期不中断，旧单逐日结佣金，账本与流水守恒', () => {
  const { s, p, act, advance, transfers } = setup(30);
  const initial = s.cash;
  act(book);
  act({ ...search, daily: 3000, total: 3000 });
  advance();
  assert.equal(s.closed, false);
  assert.equal(s.day, 31);
  assert.equal(p.campaigns[1]!.end, 30);
  assert.equal(p.campaigns[0]!.end, 32);
  assert.equal(sponsorPlacements(p, s.day).length, 1);
  assert.ok(!transfers.some((t) => t.kind === 'commission'));
  for (let i = 0; i < 4; i++) advance();
  const after = structuredClone(s);
  clearPromotions(s, 34, transfers);
  assert.deepEqual(s, after);
  assert.deepEqual(sponsorPlacements(p, s.day), []);
  assert.equal(
    s.market.held,
    s.economy.pending.reduce((sum, b) => sum + b.total, 0),
  );
  assert.equal(transfers.filter((t) => t.kind === 'promotion' && t.to === 'blogA').length, 1);
  assert.ok(transfers.some((t) => t.kind === 'commission'));
  assert.ok(p.campaigns.every((c) => !c.held));
  const net = transfers.reduce(
    (sum, t) => sum + (t.to === 'company' ? t.amount : t.from === 'company' ? -t.amount : 0),
    0,
  );
  assert.equal((s.cash - initial) * 100, net);
  assert.equal(new Set(transfers.map((t) => t.id)).size, transfers.length);
  for (const order of orderDetails(p).filter((o) => o.campaign === 1)) {
    assert.equal(
      transfers.filter((t) => t.reference === order.id && t.kind === 'commission').length,
      order.refunded ? 0 : 1,
    );
  }
});
