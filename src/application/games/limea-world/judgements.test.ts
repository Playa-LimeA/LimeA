import assert from 'node:assert/strict';
import test from 'node:test';
import { initialDirector } from '../../../shared/games/limea-world/director.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { initial } from './rules.ts';
import { advanceBusiness, openBusiness } from './economy.ts';
import {
  judgementBatches,
  judgementRequest,
  judgementEffects,
  localJudgements,
  parseJudgements,
  type JudgementBatch,
} from './judgements.ts';

function setup() {
  const state = Object.assign(openBusiness(initial('青柠', [], 1)), {
    director: initialDirector(),
  });
  for (const p of state.projects) {
    p.status = 'active';
    p.due = 1;
    p.cost = 3000;
  }
  return state;
}

function response(batch: JudgementBatch, level = 1) {
  return {
    judgements: batch.cases.map((item) => ({
      key: item.key,
      level,
      confidence: 'high',
      audience: '毕业班摄影师',
      evidence: [item.evidence[0]!.id],
      reason: '交付合影时可以挑选表情。',
      review: '复核批量导出的表现。',
    })),
  };
}

test('分析岗位只收到各自的上架材料，跨站重发合并，未发布和暂停的内容均不送审', () => {
  const s = setup();
  const [app, video] = s.projects;
  app!.readme = '机密企划';
  s.ledger.push({ day: 1, amount: -100, label: '私有支出' });
  s.posts.push({ day: 1, author: 'product', channel: 'forum', text: '未经核实的修图广告' });
  s.projects.push(
    { ...app!, id: 3, title: '尚未公开', due: 2 },
    { ...app!, id: 4, title: '暂停销售', status: 'sold' },
    {
      ...video!,
      id: 5,
      title: '同稿转载',
      channel: 'forum',
      description: ' ' + video!.description + '！',
    },
    { ...app!, id: 6, title: '未批准计划', status: 'idea' },
  );
  s.market.paused.push(4);
  const batches = judgementBatches(s);
  assert.deepEqual(
    batches.map((b) => [b.role, b.cases.map((c) => c.project)]),
    [
      ['software', [1]],
      ['content', [2]],
    ],
  );
  const request = judgementRequest(batches[0]!);
  assert.match(request.prompt, /咔嚓合影/);
  assert.match(request.prompt, /向岛软件/);
  assert.doesNotMatch(
    request.prompt,
    /周五去哪儿|未经核实|机密企划|私有支出|cash|cost|ledger|offers|pending|messages|license|seed/,
  );
  assert.doesNotMatch(judgementRequest(batches[1]!).prompt, /咔嚓合影|向岛软件/);
  s.director.judgements.push(...parseJudgements(batches[0]!, response(batches[0]!)));
  assert.deepEqual(judgementBatches(s), [batches[1]]);
  advanceBusiness(s, []);
  assert.deepEqual(
    s.director.judgements.map((j) => j.source),
    ['model', 'local'],
  );
});

test('判断必须逐项引用本版本，拒绝错配、重复、越界档位和越权写账，低置信度无影响', () => {
  const s = setup();
  s.projects.push({ ...s.projects[0]!, id: 3, title: '合影对照版' });
  const batch = judgementBatches(s)[0]!;
  const raw = response(batch);
  const [first, second] = raw.judgements;
  const reject = (patch: Record<string, unknown>) =>
    assert.throws(() => parseJudgements(batch, { judgements: [{ ...first, ...patch }, second] }));
  assert.throws(() => parseJudgements(batch, { judgements: [first] }));
  reject({ key: second!.key });
  reject({ evidence: second!.evidence });
  reject({ evidence: [...first!.evidence, '伪造记录'] });
  reject({ evidence: [...first!.evidence, ...first!.evidence] });
  reject({ level: 2 });
  reject({ revenue: 999 });
  reject({ until: 30 });
  first!.confidence = 'low';
  second!.level = -1;
  const accepted = parseJudgements(batch, { judgements: [second, first] });
  assert.deepEqual(
    accepted.map((j) => j.level),
    [0, -1],
  );
  assert.match(accepted[0]!.evidence[0]!, /咔嚓合影/);
  s.director.judgements.push(...accepted);
  assert.deepEqual([...judgementEffects(s)], [[3, -1]]);
});

test('普通日期与转载不续期，调价和公开的替代品重新触发，旧版效果立即失效', () => {
  const s = setup();
  const app = s.projects[0]!;
  for (const batch of judgementBatches(s))
    s.director.judgements.push(...parseJudgements(batch, response(batch)));
  advanceBusiness(s, []);
  assert.deepEqual(judgementBatches(s), []);
  assert.deepEqual(
    [...judgementEffects(s)],
    [
      [1, 1],
      [2, 1],
    ],
  );
  app.price = 19;
  const [price] = judgementBatches(s);
  assert.equal(price!.role, 'consumer');
  assert.match(price!.cases[0]!.evidence[0]!.text, /由29元调整到19元/);
  s.director.judgements.push(...parseJudgements(price!, response(price!, -1)));
  assert.deepEqual(
    [...judgementEffects(s)],
    [
      [1, -1],
      [2, 1],
    ],
  );
  s.market.openSource = true;
  const [plugin] = judgementBatches(s);
  assert.equal(plugin!.role, 'software');
  assert.match(plugin!.cases[0]!.trigger, /免费单张/);
  const answer = response(plugin!);
  answer.judgements[0]!.evidence.push('plugin');
  s.director.judgements.push(...parseJudgements(plugin!, answer));
  s.posts.push({ day: s.day, channel: 'forum', author: 'press', text: '免费修图插件上线！' });
  assert.deepEqual(judgementBatches(s), []);
  assert.deepEqual(
    [...judgementEffects(s)],
    [
      [1, 1],
      [2, 1],
    ],
  );
  s.day = 4;
  assert.deepEqual([...judgementEffects(s)], [[1, 1]]);
  s.day = 5;
  assert.deepEqual([...judgementEffects(s)], []);
  assert.deepEqual(judgementBatches(s), []);
  app.description = '新版本支持合影导出';
  assert.equal(judgementBatches(s).length, 1);
});

test('同种子重放只改变入选后的比价与有效观看，不能绕过预算、抢推荐流量或额外印钱', () => {
  function run(level: number, price = 29) {
    const s = setup();
    s.projects[0]!.price = price;
    for (const batch of judgementBatches(s))
      s.director.judgements.push(...parseJudgements(batch, response(batch, level)));
    const rows: WorldTransfer[] = [];
    advanceBusiness(s, rows);
    const shares = rows.filter((r) => r.kind === 'share').reduce((sum, r) => sum + r.amount, 0);
    const budget = rows.find((r) => r.kind === 'advertising')!.amount;
    assert.ok(shares <= budget * 0.75);
    return { product: s.projects[0]!, video: s.projects[1]!, rows };
  }
  const down = run(-1);
  const base = run(0);
  const up = run(1);
  assert.deepEqual(run(1), up);
  assert.equal(up.product.reach, down.product.reach);
  assert.equal(up.video.reach, down.video.reach);
  assert.ok(up.product.orders > base.product.orders && base.product.orders > down.product.orders);
  assert.ok(up.video.revenue > base.video.revenue && base.video.revenue > down.video.revenue);
  assert.equal(run(1, 999).product.orders, 0);
});

test('批次有界且同一天重算不扩容，翌日继续先前未评的候选', () => {
  const s = setup();
  for (let id = 3; id <= 10; id++) s.projects.push({ ...s.projects[0]!, id, title: '合影' + id });
  const batch = judgementBatches(s)[0]!;
  assert.equal(batch.cases.length, 4);
  s.director.judgements.push(...localJudgements(batch));
  assert.deepEqual(
    judgementBatches(s).map((b) => b.role),
    ['content'],
  );
  advanceBusiness(s, []);
  assert.deepEqual(
    judgementBatches(s)[0]!.cases.map((c) => c.project),
    [6, 7, 8, 9],
  );
});

test('本地判断按批次快照引用真实比价、频道、改价和免费替代证据，不额外打分', () => {
  const s = setup();
  const batches = judgementBatches(s);
  s.market.rivals[1]!.price = 15;
  s.heat.video = 42;
  const initial = batches.flatMap(localJudgements);
  const [app, video] = initial;
  assert.match(app!.reason, /拾光工坊.*19 元.*高 10 元/);
  assert.match(app!.evidence[1]!, /拾光工坊.*19元/);
  assert.match(video!.reason, /Blibili热度 78.*百渡贴吧.*高 13 点.*路线/);
  assert.match(video!.evidence[1]!, /百渡贴吧 65.*Blibili 78/);
  s.director.judgements.push(...initial);
  advanceBusiness(s, []);
  s.projects[0]!.price = 15;
  const price = judgementBatches(s).flatMap(localJudgements)[0]!;
  assert.match(price.reason, /从 29 元下调至 15 元.*低 4 元/);
  s.director.judgements.push(price);
  s.market.openSource = true;
  const plugin = judgementBatches(s).flatMap(localJudgements)[0]!;
  assert.match(plugin.reason, /单张修复已有免费选择.*整批/);
  assert.match(plugin.evidence[1]!, /开源插件/);
  assert.match(plugin.review, /批量/);
  for (const j of [...initial, price, plugin]) {
    assert.equal(j.level, 0);
    assert.equal(j.source, 'local');
    assert.ok(j.evidence.length > 1);
  }
});

test('月底发布的分析在次月继续生效，过期后新项目仍能送审', () => {
  const s = setup();
  s.day = 30;
  s.market.openSource = true;
  for (const p of s.projects) p.due = s.day;
  for (const batch of judgementBatches(s)) {
    s.director.judgements.push(...parseJudgements(batch, response(batch)));
  }
  assert.ok(s.director.judgements.length > 0);
  for (const p of s.projects) p.status = 'sold';
  s.day = 32;
  assert.equal(judgementEffects(s).get(1), 1);
  s.day = 33;
  assert.equal(judgementEffects(s).has(1), false);
  s.projects.push({ ...s.projects[0]!, id: 3, due: 33, title: '次月新版' });
  assert.ok(judgementBatches(s).some((b) => b.cases.some((item) => item.project === 3)));
});

test('全月无模型结算与旧市场逐笔一致，记录保留来源且没有空转调用', () => {
  const s = setup();
  const old: ReturnType<typeof openBusiness> = structuredClone(s);
  delete old.director;
  for (let day = 1; day <= 30; day++) {
    const before: WorldTransfer[] = [];
    const after: WorldTransfer[] = [];
    assert.deepEqual(judgementBatches(old), []);
    advanceBusiness(old, before);
    advanceBusiness(s, after);
    assert.deepEqual(before, after);
    assert.deepEqual(s.market, old.market);
    assert.deepEqual(s.projects, old.projects);
    assert.equal(s.cash, old.cash);
  }
  assert.deepEqual(
    s.director.judgements.map((j) => [j.source, j.trigger]),
    [
      ['local', '软件上架'],
      ['local', '新作发布'],
      ['local', '免费单张修图插件上线'],
    ],
  );
});
