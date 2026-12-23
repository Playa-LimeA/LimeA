import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project } from '../../../shared/games/limea-world/world.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { ideas } from './briefs.ts';
import { initialDemand, photoChannel, photoDemand, settleDemand } from './demand.ts';

const photo: Project = {
  id: 1,
  title: ideas[1][0],
  description: ideas[1][1],
  author: 'product',
  kind: 'product',
  channel: 'forum',
  price: 29,
  cost: 9000,
  days: 3,
  due: 3,
  status: 'sold',
  reach: 0,
  orders: 0,
  refunds: 0,
  followers: 0,
  revenue: 0,
};
const video: Project = {
  ...photo,
  id: 2,
  title: ideas[2][0],
  description: ideas[2][1],
  author: 'growth',
  kind: 'content',
  channel: 'video',
  price: 0,
  cost: 3000,
  days: 2,
  due: 2,
};

function replay(listings: readonly Project[], seed = 1, length = 30) {
  const state = initialDemand();
  return Array.from({ length }, (_, i) => {
    const day = i + 1;
    return settleDemand(state, { day, seed, listings: listings.filter((p) => p.due <= day) });
  });
}

test('每月三千份修图任务分三个阶段进入，余数发在每段最前面', () => {
  const daily = Array.from({ length: 30 }, (_, i) => photoDemand(i + 1));
  assert.deepEqual(daily.slice(0, 7), [172, 172, 172, 171, 171, 171, 171]);
  assert.deepEqual(daily.slice(7, 20), [...Array(5).fill(116), ...Array(8).fill(115)]);
  assert.deepEqual(daily.slice(20), Array(10).fill(30));
  assert.deepEqual(
    daily,
    Array.from({ length: 30 }, (_, i) => photoDemand(i + 31)),
  );
  assert.equal(
    daily.reduce((sum, n) => sum + n),
    3000,
  );
});

test('不同局的摄影客群可能偏向不同渠道，所有修图商家同受影响', () => {
  for (const [seed, preferred] of [
    [1, 'forum'],
    [6, 'video'],
  ] as const) {
    assert.equal(photoChannel(seed), preferred);
    const other = preferred === 'forum' ? 'video' : 'forum';
    const publicScores = replay([], seed).slice(0, 7);
    const score = (i: number) => publicScores.reduce((sum, day) => sum + day.rivals[i].score, 0);
    assert.equal(score(0) > score(1), preferred === 'forum');
    const orderCount = (channel: Project['channel']) =>
      replay([{ ...photo, channel }], seed)
        .flatMap((d) => d.sales)
        .reduce((sum, s) => sum + s.orders - s.refunds, 0);
    assert.ok(orderCount(preferred) * photo.price > 20000 + photo.cost);
    assert.ok(orderCount(other) * photo.price < 20000 + photo.cost);
  }
});

test('整月动态跟随开源进度，作者连载和社区消息在同一局内不重复', () => {
  for (const seed of [1, 2, 6]) {
    for (const listings of [[], [photo, video]]) {
      const days = replay(listings, seed);
      assert.deepEqual(
        days[0].news.map((n) => n.text),
        [
          '两款修图软件在售，开源插件正在测试单张修复。影楼还在找批量导出工具。',
          '新一期实测已发布，这次对照修图工具的导出效果。',
        ],
      );
      const seen = new Set<string>();
      for (const { news, openSource } of days) {
        assert.ok(news.length === 1 || news.length === 2);
        for (const { text } of news) {
          assert.ok(text.trim());
          assert.ok(!seen.has(text), text);
          if (!openSource) assert.doesNotMatch(text, /免费插件|现已免费/);
          assert.doesNotMatch(text, /人才网|现金余额|广告预算|受限货款/);
          seen.add(text);
        }
      }
    }
  }
});

test('开市无人发版时，社区仍有符合测试进度的消息', () => {
  const state = initialDemand();
  state.rivals = [];
  state.creators = [];
  const day = settleDemand(state, { seed: 1, day: 1, listings: [] });
  assert.equal(day.news.length, 1);
  assert.match(day.news[0].text, /测试/);
  assert.deepEqual(day.transfers, []);
});

test('读档、倒置公司和商品顺序以及重复上架均不会增加交易机会', () => {
  const state = initialDemand();
  const listings = [photo, video];
  for (let day = 1; day <= 30; day++) {
    const copy = JSON.parse(JSON.stringify(state));
    copy.rivals.reverse();
    copy.creators.reverse();
    const available = listings.filter((p) => day >= p.due);
    const input = { day, seed: 47, listings: available };
    const result = settleDemand(state, input);
    assert.deepEqual(settleDemand(copy, { ...input, listings: [...available].reverse() }), result);
    assert.deepEqual(copy, state);
    assert.ok(state.rivals.every((r) => r.pending.length <= 2));
  }
  const repeated = replay([
    ...listings,
    { ...photo, id: 3, title: '合影工具二号', due: 8, channel: 'video' },
    {
      ...video,
      id: 4,
      title: '换标题',
      due: 9,
      description: video.description + '！',
      channel: 'forum',
    },
  ]);
  const single = replay(listings);
  for (const [i, day] of repeated.entries()) {
    assert.deepEqual(day.transfers, single[i].transfers);
    assert.ok(day.sales.filter((s) => s.project > 2).every((s) => !s.reach && !s.income));
  }
  assert.equal(photo.reach + video.reach, 0);
});

test('下架首稿再改标题重发，沿用首发日，分成只归当前在架的作品', () => {
  const state = initialDemand();
  for (let day = 1; day <= 17; day++) {
    settleDemand(state, { day, seed: 1, listings: day < 2 || day > 15 ? [] : [video] });
  }
  const repost = {
    ...video,
    id: 5,
    due: 17,
    title: '再看周末',
    description: '  ' + video.description + '！',
  };
  const input = { seed: 1, day: 18, allPublished: [repost, video] };
  const original = settleDemand(structuredClone(state), { ...input, listings: [video] });
  const result = settleDemand(structuredClone(state), { ...input, listings: [repost] });
  assert.deepEqual(result.sales, [{ ...original.sales[0], project: repost.id }]);
  const shares = result.transfers.filter((row) => row.kind === 'share' && row.to === 'company');
  assert.equal(shares.length, 1);
  assert.equal(shares[0].amount, original.sales[0].income * 100);
  const paused = settleDemand(state, { ...input, listings: [] });
  assert.deepEqual(paused.sales, []);
  assert.ok(paused.transfers.every((t) => t.to !== 'company'));
});

test('无人经营时对手照常成交、降价和退场，关店后仍从受限货款原路退款', () => {
  const state = initialDemand();
  const accounts = [...state.rivals, ...state.creators];
  const balances = new Map(accounts.map((a) => [a.id as string, a.cash * 100]));
  const sales = new Map<string, WorldTransfer>();
  const refunded = new Set<string>();
  const buyers = new Set<string>();
  let afterExit = false;
  let paid = 0;
  let budget = initialDemand().adBudget;
  for (let day = 1; day <= 32; day++) {
    if (day === 31) budget += initialDemand().adBudget - state.adBudget;
    const result = settleDemand(state, { day, seed: 1, listings: [] });
    assert.equal(result.sales.length, 0);
    assert.ok(result.transfers.length < 2000);
    assert.ok(result.news.length > 0 && result.news.length <= 2);
    for (const t of result.transfers) {
      assert.ok(Number.isInteger(t.amount) && t.amount > 0);
      if (t.kind === 'sale') {
        assert.ok(!buyers.has(t.from));
        buyers.add(t.from);
        sales.set(t.id, t);
        assert.ok(state.rivals.find((r) => r.id === t.to)?.active);
      }
      if (t.kind === 'refund') {
        const original = sales.get(t.reference!)!;
        assert.deepEqual(
          [t.from, t.to, t.amount, day],
          [original.to, original.from, original.amount, original.day + 2],
        );
        assert.ok(!refunded.has(original.id));
        refunded.add(original.id);
        if (!state.rivals.find((r) => r.id === t.from)?.active) afterExit = true;
      }
      if (t.kind === 'advertising') paid += t.amount;
      if (balances.has(t.from)) balances.set(t.from, balances.get(t.from)! - t.amount);
      if (balances.has(t.to)) balances.set(t.to, balances.get(t.to)! + t.amount);
    }
    for (const account of accounts) {
      const held = 'pending' in account ? account.pending.reduce((sum, p) => sum + p.gross, 0) : 0;
      assert.equal(balances.get(account.id), (account.cash + held) * 100);
      assert.ok(account.cash >= 0);
    }
  }
  assert.ok(sales.size > 0 && sales.size < 3344);
  assert.ok(afterExit && state.rivals.every((r) => r.active || !r.pending.length));
  assert.ok(state.rivals[1].price < initialDemand().rivals[1].price);
  assert.equal(paid, (budget - state.adBudget) * 100);
});

test('免费单张插件只发布一次，单张工具的成交率下降，月末原单在次月如期退款', () => {
  const basic = {
    ...photo,
    title: '随手修图',
    description: '单张修图',
    due: 1,
    price: 19,
    cost: 2400,
  };
  const days = replay([basic], 4, 32);
  assert.equal(days.flatMap((d) => d.news).filter((n) => n.text.includes('通过测试')).length, 1);
  assert.ok(!days[1].openSource && days.slice(4).every((d) => d.openSource));
  const conversion = (segment: typeof days) => {
    const sales = segment.flatMap((d) => d.sales);
    return sales.reduce((n, s) => n + s.orders, 0) / sales.reduce((n, s) => n + s.reach, 0);
  };
  assert.ok(conversion(days.slice(0, 2)) > conversion(days.slice(9, 20)));
  const ids = new Set(days[29].transfers.filter((t) => t.kind === 'sale').map((t) => t.id));
  assert.ok(days[31].transfers.some((t) => t.kind === 'refund' && ids.has(t.reference!)));
  assert.ok(days[31].transfers.some((t) => t.kind === 'sale'));
});

test('跨渠道比价只扣一次钱，退款原单都能对应到这位顾客的真实付款', () => {
  const listings: Project[] = [photo, { ...photo, id: 2, price: 19, cost: 3000, channel: 'video' }];
  const buyers = new Set<string>();
  const ids = new Set<string>();
  let refundCount = 0;
  for (const day of replay(listings)) {
    for (const row of day.transfers) {
      assert.ok(!ids.has(row.id));
      ids.add(row.id);
      if (row.kind !== 'sale') continue;
      assert.ok(!buyers.has(row.from));
      buyers.add(row.from);
    }
    const receipts = day.transfers.filter((t) => t.kind === 'sale' && t.to === 'company');
    assert.equal(
      receipts.length,
      day.sales.reduce((n, s) => n + s.orders, 0),
    );
    for (const sale of day.sales) {
      const price = listings.find((p) => p.id === sale.project)!.price;
      for (const id of sale.refundIds) {
        assert.equal(receipts.find((t) => t.id === id)?.amount, price * 100);
        refundCount++;
      }
    }
  }
  assert.ok(buyers.size > 0 && buyers.size < 3000 && refundCount > 0);
});

test('内部企划、否定表述和预算不足的批量功能均不产生额外订单', () => {
  const original = replay([photo]);
  const planned = {
    ...photo,
    readme: '支持批量修图',
    description: photo.description + '暂不支持批量操作，下一版计划增加批处理。',
  };
  assert.deepEqual(replay([planned]), original);
  const lowCost = { ...photo, cost: 3000 };
  assert.deepEqual(
    replay([{ ...lowCost, description: photo.description + '支持批量导出。' }]),
    replay([lowCost]),
  );
});

test('默认提案的渠道与批量能力改变盈亏，不能超出钱包，非影像品类有独立需求', () => {
  function net(p: Project) {
    return replay([p])
      .flatMap((d) => d.sales)
      .reduce((sum, s) => {
        assert.equal(s.orders * p.price, s.income);
        assert.equal(s.refunds, s.refundIds.length);
        return sum + s.income - p.price * s.refunds;
      }, 0);
  }
  const target = 20000 + photo.cost;
  assert.ok(net(photo) > target);
  assert.ok(net({ ...photo, channel: 'video' }) < target);
  const lateLaunch = { ...photo, due: 4, price: 49 };
  assert.ok(net(lateLaunch) < target);
  assert.ok(net({ ...lateLaunch, description: photo.description + '支持批量修图。' }) > target);
  assert.equal(net({ ...photo, price: 120 }), 0);
  const others = [0, 4].map((i) => ({
    ...photo,
    id: i + 10,
    title: ideas[i][0],
    description: ideas[i][1],
  }));
  const sales = replay(others).flatMap((d) =>
    d.transfers.filter((t) => t.kind === 'sale' && t.to === 'company'),
  );
  assert.ok(sales.some((t) => t.from.startsWith('customer:office:')));
  assert.ok(sales.some((t) => t.from.startsWith('customer:desktop:')));
  assert.ok(!sales.some((t) => t.from.startsWith('customer:photo:')));
});

test('分成只来自当日广告实收，出资耗尽后仍可观看但不能继续分钱', () => {
  let total = 0;
  for (const day of replay([video])) {
    const fee = day.transfers.find((t) => t.kind === 'advertising');
    const shares = day.transfers.filter((t) => t.kind === 'share');
    assert.ok(shares.every((t) => t.reference === fee?.id && t.from === fee?.to));
    assert.ok(shares.reduce((sum, t) => sum + t.amount, 0) <= (fee?.amount ?? 0));
    for (const s of day.sales) {
      assert.equal(s.orders, 0);
      assert.equal(s.income * 100, shares.find((t) => t.to === 'company')?.amount);
      total += s.income;
    }
  }
  assert.ok(total > 7000 && total < 20000 + video.cost);
  const state = initialDemand();
  state.adBudget = 100;
  const input = { seed: 1, day: 3, listings: [video] };
  const first = settleDemand(state, input);
  assert.equal(first.transfers.find((t) => t.kind === 'advertising')?.amount, 10000);
  assert.equal(state.adBudget, 0);
  const next = settleDemand(state, { ...input, day: 4 });
  assert.ok(next.sales[0].reach > 0 && !next.sales[0].income);
  assert.ok(!next.transfers.some((t) => t.kind === 'share' || t.kind === 'advertising'));
  const renewed = settleDemand(state, { ...input, day: 31 });
  assert.ok(renewed.sales[0].income > 0);
  assert.equal(
    state.adBudget * 100,
    initialDemand().adBudget * 100 -
      renewed.transfers.find((t) => t.kind === 'advertising')!.amount,
  );
});
