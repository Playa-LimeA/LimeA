import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorldTransfer } from '../../ports/game-store.ts';
import type { MarketAction } from '../../../shared/games/limea-world/market.ts';
import { initialCash } from '../../../shared/games/limea-world/world.ts';
import { publicCommerce, serviceTerms } from '../../../shared/games/limea-world/commerce.ts';
import { orderDetails } from '../../../shared/games/limea-world/promotions.ts';
import { initialCommerce, type CommercialAction } from './commerce.ts';
import { openBusiness } from './economy.ts';
import { businessCommand, initial, plan, resolveTurn, type State } from './rules.ts';
import { createWebLookup } from './web-lookup.ts';

function start(seed = 1) {
  let s: State = openBusiness({ ...initial('青柠', [], seed), commerce: initialCommerce() });
  const transfers: WorldTransfer[] = [];
  function run(
    cmd:
      | MarketAction
      | CommercialAction
      | { kind: 'advance' }
      | { kind: 'approve'; project: number; channel: 'forum' },
  ) {
    const before = s.cash,
      rows: WorldTransfer[] = [];
    s =
      cmd.kind === 'advance' || cmd.kind === 'approve'
        ? resolveTurn(s, plan(s, cmd, 'local', 0), rows)
        : businessCommand(s, cmd, rows);
    transfers.push(...rows);
    assert.equal(
      rows.reduce(
        (sum, r) =>
          sum + (r.to === 'company' ? r.amount : 0) - (r.from === 'company' ? r.amount : 0),
        0,
      ),
      (s.cash - before) * 100,
    );
    assert.equal(s.cash, initialCash + s.ledger.reduce((sum, r) => sum + r.amount, 0));
    assert.ok(s.market!.held >= 0 && s.cash >= s.market!.held);
    return s;
  }
  return { read: () => s, run, advance: () => run({ kind: 'advance' }), transfers };
}

test('采购试用不扣款，拒绝过时报价、重复下单和重复退款，旧规则不接收新命令', () => {
  const f = start(),
    before = f.read(),
    price = before.market!.rivals[0]!.price;
  const buy = { kind: 'shop', action: { op: 'buy', vendor: 'rivalA', price } } as const;
  const refund = { kind: 'shop', action: { op: 'refund', order: 1 } } as const;
  assert.throws(
    () => businessCommand(openBusiness(initial('旧公司', [], 1)), buy, []),
    /game-rule/,
  );
  assert.equal(f.run({ kind: 'shop', action: { op: 'try', vendor: 'rivalA' } }).cash, before.cash);
  assert.throws(() => f.run({ ...buy, action: { ...buy.action, price: price + 1 } }), /game-rule/);
  assert.equal(f.run(buy).cash, before.cash - price);
  assert.throws(() => f.run(buy), /game-rule/);
  assert.equal(f.run(refund).cash, before.cash);
  assert.equal(f.transfers[1]!.reference, f.transfers[0]!.id);
  assert.throws(() => f.run(refund), /game-rule/);
  assert.throws(() => f.run(buy), /game-rule/);
  assert.deepEqual(before.commerce, initialCommerce());
  f.advance();
  f.run(buy);
  f.advance();
  f.advance();
  assert.throws(() => f.run({ ...refund, action: { op: 'refund', order: 2 } }), /game-rule/);
  f.advance();
  assert.equal(f.read().commerce!.shop.licenses[1]!.status, 'owned');
});

test('重新报价与采购共享同一笔预留，履约锁定当时的授权与工期', () => {
  const f = start();
  f.run({ kind: 'bid', offer: 1, amount: 2000 });
  assert.equal(f.read().market!.held, 400);
  for (const [index, vendor] of (['rivalA', 'rivalB'] as const).entries()) {
    f.run({
      kind: 'shop',
      action: { op: 'buy', vendor, price: f.read().market!.rivals[index]!.price },
    });
    assert.equal(f.read().market!.held, 300);
  }
  assert.deepEqual(serviceTerms(f.read().commerce, false), { cost: 300, days: 3 });
  const state = f.advance();
  assert.equal(state.market!.contracts[0]?.status, 'working');
  assert.equal(state.market!.contracts[0]?.due, 4);
  assert.throws(() => f.run({ kind: 'shop', action: { op: 'refund', order: 1 } }), /game-rule/);
  f.run({ kind: 'shop', action: { op: 'refund', order: 2 } });
  f.run({ kind: 'buy-license' });
  assert.deepEqual(serviceTerms(f.read().commerce, true), { cost: 300, days: 2 });
  assert.equal(f.read().market!.contracts[0]?.due, 4);
});

test('网站同日可直达，次日上索引，员工和玩家共用公开数据，到期撤出。广告与自然单逐项对账', () => {
  const f = start();
  f.run({ kind: 'approve', project: 1, channel: 'forum' });
  while (f.read().projects[0]!.status !== 'sold' && f.read().day < 10) f.advance();
  const host = 'qimu.top';
  f.run({ kind: 'hosting', action: { op: 'register', host, price: 10 } });
  f.run({
    kind: 'hosting',
    action: {
      op: 'publish',
      project: 1,
      title: '咔嚓合影',
      body: '独家浅蓝鲸鱼合影修复，自动替换闭眼照片。',
    },
  });
  const published = f.read().day;
  f.run({
    kind: 'promotion',
    action: 'create',
    channel: 'search',
    project: 1,
    host,
    keyword: '合影',
    bid: 2,
    daily: 50,
    total: 200,
  });
  assert.equal(createWebLookup([], f.read(), true).directory.has(host), false);
  const w = f.advance();
  const lookup = createWebLookup([], w, true);
  assert.equal(lookup.directory.has(host), true);
  assert.equal(lookup.directory.get(host), '公司官网');
  assert.match(lookup.lookup({ domain: 'creators.world' }), /600 元/);
  assert.match(lookup.lookup({ domain: host }), /浅蓝鲸鱼/);
  assert.match(lookup.lookup({ query: '浅蓝鲸鱼' }), /qimu\.top/);
  const sites = publicCommerce({ ...w, market: w.market!, commerce: w.commerce! });
  assert.doesNotMatch(JSON.stringify(sites), /campaigns|licenses|held|orders|pending|spending/);
  const atSale = orderDetails(w.commerce!.promotions).find((o) => o.host === host);
  assert.equal(atSale?.version, 1);
  f.run({
    kind: 'hosting',
    action: { op: 'publish', project: 1, title: '合影助手改版', body: '新一版支持在线反馈。' },
  });
  const afterUpdate = f.advance();
  assert.doesNotMatch(createWebLookup([], afterUpdate, true).lookup({ domain: host }), /浅蓝鲸鱼/);
  assert.equal(
    orderDetails(afterUpdate.commerce!.promotions).find((o) => o.id === atSale!.id)?.version,
    1,
  );
  while (f.read().day < published + 7) f.advance();
  assert.throws(
    () => createWebLookup([], f.read(), true).lookup({ domain: host }),
    /game-unknown-world-site/,
  );
  while (f.read().day < 33) f.advance();
  const end = f.read(),
    orders = orderDetails(end.commerce!.promotions),
    reports = end.market!.reports;
  assert.ok(orders.length > 0);
  assert.equal(
    orders.length,
    reports.reduce((n, r) => n + r.orders, 0),
  );
  assert.equal(
    orders.filter((o) => o.refunded).length,
    reports.reduce((n, r) => n + r.refunds, 0),
  );
  assert.equal(new Set(orders.map((o) => o.id)).size, orders.length);
  assert.equal(
    end.market!.held,
    reports.slice(-2).reduce((sum, r) => sum + r.sales, 0),
  );
  assert.ok(orders.some((o) => o.day > 30));
  assert.equal(
    end.ledger.reduce((n, r) => n + r.amount, 0),
    end.market!.profit,
  );
});

test('开源工具要等测试通过，安装后重算预留，赞助仅记一次，旧授权不重复折扣', () => {
  const f = start();
  assert.throws(() => f.run({ kind: 'shop', action: { op: 'install' } }), /game-rule/);
  while (!f.read().market!.openSource && f.read().day <= 6) f.advance();
  assert.equal(f.read().market!.openSource, true);
  const service = f.read().market!.offers.find((o) => o.kind === 'service')!;
  const booked = f.run({ kind: 'bid', offer: service.id, amount: 3100 });
  const installed = f.run({ kind: 'shop', action: { op: 'install' } });
  assert.equal(installed.market!.held, booked.market!.held - 20);
  assert.equal(f.run({ kind: 'shop', action: { op: 'support' } }).cash, installed.cash - 50);
  assert.throws(() => f.run({ kind: 'shop', action: { op: 'support' } }), /game-rule/);
  const licensed = f.run({
    kind: 'shop',
    action: { op: 'buy', vendor: 'rivalA', price: f.read().market!.rivals[0]!.price },
  });
  assert.equal(serviceTerms(licensed.commerce, false).cost, 300);
  assert.equal(
    f.run({ kind: 'shop', action: { op: 'refund', order: 1 } }).market!.held,
    installed.market!.held,
  );
});
