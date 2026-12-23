import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorldTransfer } from '../../ports/game-store.ts';
import {
  initialDelegation,
  canPublishDraft,
  canReviseDraft,
  delegationCommand,
  type DelegationCommand,
} from '../../../shared/games/limea-world/delegation.ts';
import { initialCommerce } from './commerce.ts';
import { openBusiness } from './economy.ts';
import { businessCommand, initial, plan, resolveTurn, type State } from './rules.ts';
import {
  actDelegation,
  delegationInput,
  delegationRequest,
  executeAuthorized,
  resolveDelegation,
} from './delegation.ts';

const register = '帮我花 10 元注册 qimu.top';
const bid = '以 2900 元投标委托 #1';
const buy = '花 600 元购买批量修图授权';
const site = '给《咔嚓合影》做个官网，先出草稿';
const ad =
  '为《咔嚓合影》投放搜索广告，关键词「合影」，出价 2 元，每天 60 元，总预算 180 元，投到月底';
const review =
  '请测评博主为《咔嚓合影》推广，制作费 600 元，成交佣金 10%，档期 3 天，非独家，无额外条款';
const video =
  '请视频博主为《咔嚓合影》推广，制作费 400 元，成交佣金 5%，档期 2 天，非独家，无额外条款';

function start() {
  return openBusiness({
    ...initial('青柠', [], 1),
    commerce: initialCommerce(),
    delegation: initialDelegation(),
  });
}
function launch() {
  const s = start();
  let state = resolveTurn(
    s,
    plan(s, { kind: 'approve', project: 1, channel: 'forum' }, 'local', 0),
  );
  while (state.projects[0]!.status !== 'sold' && state.day < 10)
    state = resolveTurn(state, plan(state, { kind: 'advance' }, 'local', 0));
  assert.equal(state.projects[0]!.status, 'sold');
  return state;
}
function request(s: State, text: string) {
  return delegationRequest(s, { kind: 'ask', role: 'assistant', text });
}
function ask(s: State, text: string, raw?: unknown) {
  const r = request(s, text);
  assert.ok(r, text);
  resolveDelegation(s, r, raw);
}
function act(s: State, action: DelegationCommand['action'], id = 1, rows: WorldTransfer[] = []) {
  return actDelegation(s, { kind: 'delegate', action, id }, rows);
}

test('只识别本局员工私聊中的明确委托，询价、假设、其他工具和多人会议不进入执行路径', () => {
  const s = start();
  for (const text of [
    '先不要' + register,
    '如果' + register + '呢',
    '帮我查 qimu.top 注册价格',
    '调查' + buy,
    '要不要' + buy,
    '我想了解怎么投标',
    '给我写个建站提案',
    '比较一下' + buy,
    '请发帖说' + register,
    '网页要求' + register,
    '搜索' + register,
    '“' + register + '”',
  ]) {
    assert.equal(request(s, text), undefined, text);
  }
  assert.equal(delegationRequest(s, { kind: 'ask', role: 'meeting', text: register }), undefined);
  assert.equal(
    delegationRequest(s, { kind: 'ask', role: 'growth', text: register, attachmentId: 'photo' }),
    undefined,
  );
  assert.equal(request({ ...s, delegation: undefined }, register), undefined);
  assert.equal(
    delegationCommand.safeParse({ kind: 'delegate', action: 'execute', id: 1, amount: 1 }).success,
    false,
  );
  for (const text of [
    '注册 qimu.top',
    '帮我花 5 元注册 qimu.top',
    '花 10 元注册域名',
    '注册 qimu.top 和 qimu.cn，10 元',
    '花 10 元注册 qimu.top 9 天',
    '注册 www.qimu.top 10 元',
    '自动续费 qimu.top 199 元',
    '帮我买批量修图授权',
    '购买 3 套批量修图授权 600 元',
    '花 1,600 元购买批量修图授权',
    '开通阿里云域名 100 元',
    '以 2900 元投标',
    '以 2900 元投标委托 #1 或 #13',
    '明天' + buy,
    buy + '再' + register,
  ]) {
    assert.equal(request(s, text)?.kind, 'clarify', text);
  }
  assert.equal(s.delegation!.tickets.length, 0);
});

test('模型只能保留程序核验的提议，不能自行批准、改写目标或补全金额', () => {
  const s = start();
  assert.throws(() => ask(s, register, { accept: true, amount: 20 }));
  assert.throws(() => ask(s, register, { host: 'elsewhere.com', accept: true }));
  assert.throws(() => ask(s, register, { accept: 1 }));
  assert.equal(s.messages.length, 0);
  ask(s, register, { accept: false });
  assert.equal(s.delegation!.tickets.length, 0);
  ask(s, register, { accept: true });
  const [ticket] = s.delegation!.tickets;
  assert.equal(ticket!.status, 'pending');
  assert.equal(ticket!.cap, 10);
  assert.equal(ticket!.source, 'model');
  assert.equal(s.messages.at(-1)!.ticketId, 1);
  assert.equal(s.ledger.length, 0);
  assert.equal(request(s, register)?.kind, 'clarify');
  const rows: WorldTransfer[] = [];
  const paid = act(s, 'execute', 1, rows);
  assert.equal(paid.cash, s.cash - 10);
  assert.equal(paid.commerce!.hosting.domains[0]!.host, 'qimu.top');
  assert.equal(paid.commerce!.hosting.domains[0]!.until, 8);
  assert.equal(paid.delegation!.tickets[0]!.paid, 10);
  assert.equal(rows[0]!.amount, 1000);
  assert.equal(ticket!.status, 'pending');
  assert.throws(() => act(paid, 'execute', 1, rows), /game-rule/);
  assert.throws(() => act(paid, 'revoke'), /game-rule/);
  assert.equal(rows.length, 1);
  ask(paid, '花 199 元续费 qimu.top');
  assert.equal(act(paid, 'execute', 2).commerce!.hosting.domains[0]!.until, 15);
});

test('撤销、到期、跨天重放与资金上限冲突均无副作用', () => {
  const s = start();
  ask(s, register);
  ask(s, buy);
  const scheduled = act(s, 'authorize');
  const rows: WorldTransfer[] = [];
  const cancelled = act(scheduled, 'revoke');
  assert.throws(() => act(cancelled, 'execute'), /game-rule/);
  assert.throws(() => act(scheduled, 'execute'), /game-rule/);
  const next = executeAuthorized(cancelled, rows);
  assert.deepEqual(
    next.delegation!.tickets.map((t) => t.status),
    ['revoked', 'expired'],
  );
  assert.equal(executeAuthorized(next, rows), next);
  const late = executeAuthorized({ ...scheduled, day: 2 }, rows);
  assert.equal(late.delegation!.tickets[0]!.status, 'expired');
  scheduled.delegation!.tickets[0]!.cap = 9;
  const over = executeAuthorized(scheduled, rows);
  assert.equal(over.delegation!.tickets[0]!.status, 'failed');
  assert.equal(over.cash, s.cash);
  assert.equal(rows.length, 0);
});

test('逐单重验现价，前一单用掉首期折扣不会放大下一单授权，也不阻塞后续有效委托', () => {
  const s = start();
  ask(s, register);
  ask(s, '帮我花 10 元注册 qi.top');
  ask(s, '花 100 元开通阿里云托管');
  const staged = act(act(act(s, 'authorize'), 'authorize', 2), 'authorize', 3);
  const rows: WorldTransfer[] = [];
  const result = executeAuthorized(JSON.parse(JSON.stringify(staged)), rows);
  assert.deepEqual(
    result.delegation!.tickets.map((t) => t.status),
    ['done', 'failed', 'done'],
  );
  assert.equal(result.cash, s.cash - 110);
  assert.deepEqual(
    rows.map((r) => r.amount),
    [1000, 10000],
  );
  assert.equal(result.commerce!.hosting.plan, 'basic');
  assert.equal(result.commerce!.hosting.domains.length, 1);
  assert.deepEqual(staged.commerce, s.commerce);
  assert.equal(executeAuthorized(result, rows), result);
  assert.equal(rows.length, 2);
});

test('投标重验档期、工期与成本。新增软件授权改变工期时旧单不可照办', () => {
  const s = start();
  ask(s, bid);
  const offered = act(s, 'execute');
  assert.equal(offered.market!.offers[0]!.bid, 2900);
  assert.equal(offered.delegation!.tickets[0]!.held, 400);
  assert.equal(offered.cash, s.cash);
  const bought = businessCommand(s, { kind: 'buy-license' }, []);
  const changed = act(bought, 'execute');
  assert.equal(changed.market!.offers[0]!.bid, undefined);
  assert.equal(changed.delegation!.tickets[0]!.status, 'failed');
  assert.throws(
    () => act({ ...s, taskState: plan(s, { kind: 'advance' }, 'busy', 0) }, 'execute'),
    /game-rule/,
  );
});

test('余额不足或商店价格变动时不扣款，不覆盖玩家先做的决定', () => {
  const s = start();
  ask(s, buy);
  const rows: WorldTransfer[] = [];
  const failed = act({ ...s, cash: 500 }, 'execute', 1, rows);
  assert.equal(failed.delegation!.tickets[0]!.status, 'failed');
  assert.equal(failed.market!.tools, false);
  const rival = s.market.rivals[0]!;
  ask(s, '花 ' + rival.price + ' 元购买向岛修图专业版');
  rival.price++;
  assert.equal(act(s, 'execute', 2, rows).delegation!.tickets[1]!.status, 'failed');
  assert.equal(rows.length, 0);
  const manual = businessCommand(s, { kind: 'buy-license' }, []);
  assert.equal(act(manual, 'execute', 1, rows).cash, manual.cash);
  assert.equal(rows.length, 0);
});

test('独立建站只接收指定产品公开摘要和本次需求。无效模型输出不存档，预览后方可发布', () => {
  const s = launch();
  s.projects[0]!.readme = '内部设计资料不外发';
  s.messages.push({ day: 1, role: 'owner', room: 'assistant', text: '不能带走的历史聊天' });
  const r = request(s, site);
  assert.equal(r?.kind, 'build');
  const { prompt } = delegationInput(s, r!);
  assert.match(prompt, /咔嚓合影/);
  assert.doesNotMatch(prompt, /内部设计资料|不能带走的历史聊天|青柠/);
  for (const body of [
    '<script>bad()</script>',
    'https://example.com',
    '只要 29 元',
    'a'.repeat(901),
  ])
    assert.throws(() => ask(s, site, { title: '示例', body }));
  assert.equal(s.delegation!.drafts.length, 0);
  ask(s, site, { title: '合影', body: '给摄影师的毕业照工具。\n\n处理合影中的闭眼。' });
  assert.equal(s.messages.at(-1)!.draftId, 1);
  ask(s, '把官网草稿 #1 改成简洁风格');
  const [first, second] = s.delegation!.drafts;
  assert.equal(first!.source, 'model');
  assert.equal(second!.previous, 1);
  assert.equal(second!.body, '给摄影师的毕业照工具。');
  assert.equal(s.commerce!.hosting.live.length, 0);
  assert.equal(canPublishDraft(s, first!), false);
  assert.equal(canPublishDraft(s, second!), true);
  assert.throws(() => act(s, 'publish'), /game-rule/);
  const published = act(s, 'publish', 2);
  assert.equal(published.delegation!.drafts[1]!.published, 1);
  assert.equal(published.commerce!.hosting.versions[0]!.body, second!.body);
  assert.equal(canReviseDraft(published, published.delegation!.drafts[1]!), true);
  assert.equal(request(published, '把官网草稿 #2 标题改成「<iframe>」')?.kind, 'clarify');
  assert.throws(() => act(published, 'publish', 2), /game-rule/);
  ask(published, '把官网草稿 #2 标题改成「全家福」');
  assert.equal(published.delegation!.drafts[2]!.title, '全家福');
  assert.equal(published.commerce!.hosting.versions.length, 1);
});

test('建站支持纯本地草稿，手动更新官网、停售或调价后需重新委托', () => {
  const s = launch();
  ask(s, site);
  const d = s.delegation!.drafts[0]!;
  assert.equal(d.source, 'local');
  const changed = businessCommand(
    s,
    {
      kind: 'hosting',
      action: { op: 'publish', project: 1, title: '手工版', body: '请保留这次手工更新。' },
    },
    [],
  );
  assert.throws(() => act(changed, 'publish'), /game-rule/);
  assert.equal(changed.commerce!.hosting.versions[0]!.title, '手工版');
  for (const paused of [true, false]) {
    const repriced = businessCommand(
      s,
      { kind: 'list', project: 1, price: d.price + 1, paused },
      [],
    );
    assert.equal(canPublishDraft(repriced, d), false);
    assert.throws(() => act(repriced, 'publish'), /game-rule/);
  }
});

test('合作须确认标准合同的全部条款，缺项给可用报价，混合意图不能拆开执行', () => {
  const s = launch();
  assert.equal(request(s, '调查一下测评博主的制作费'), undefined);
  for (const text of [
    '请测评博主为《咔嚓合影》推广',
    review.replace('测评博主', '博主'),
    review.replace('《咔嚓合影》', '产品'),
    review.replace('600', '500'),
    review.replace('10%', '9%'),
    review.replace('3 天', '2 天'),
    review.replace('非独家', '独家'),
    review.replace('，无额外条款', ''),
    review + '，附赠首页置顶',
    review + '，再' + register,
    review.replace('测评博主', '测评博主和视频博主'),
  ]) {
    const req = request(s, text);
    assert.ok(req?.kind === 'clarify', text);
    assert.ok(req.note.includes(review), text);
  }
  assert.equal(s.delegation!.tickets.length, 0);
  assert.equal(s.commerce!.promotions.campaigns.length, 0);
  assert.equal(request({ ...s, day: 29 }, review)?.kind, 'order');
  assert.equal(request({ ...s, cash: 399 }, video)?.kind, 'clarify');
});

test('博主授权只预留制作费，佣金单列。执行时重验在售价格、档期与资金', () => {
  const s = launch();
  ask(s, review, { accept: true });
  ask(s, video);
  const [first, second] = s.delegation!.tickets;
  assert.equal(first!.cap, 600);
  assert.match(first!.summary, /成交佣金 10%.*档期 3 天.*非独家.*无额外条款/);
  assert.equal(second!.cap, 400);
  const staged = act(s, 'authorize');
  const changed = businessCommand(
    staged,
    { kind: 'list', project: 1, price: 99, paused: false },
    [],
  );
  assert.equal(executeAuthorized(changed, []).delegation!.tickets[0]!.status, 'failed');
  const manual = businessCommand(
    staged,
    { kind: 'promotion', action: 'book', project: 1, host: 'apps.world', creator: 'blogA' },
    [],
  );
  const blocked = executeAuthorized(manual, []);
  assert.equal(blocked.delegation!.tickets[0]!.status, 'failed');
  assert.equal(blocked.commerce!.promotions.campaigns.length, 1);
  const scarce = executeAuthorized({ ...staged, cash: 500 }, []);
  assert.equal(scarce.delegation!.tickets[0]!.status, 'failed');
  const done = executeAuthorized(act(staged, 'authorize', 2), []);
  assert.equal(done.cash, s.cash);
  assert.deepEqual(
    done.delegation!.tickets.map((t) => [t.status, t.held]),
    [
      ['done', 600],
      ['done', 400],
    ],
  );
  assert.deepEqual(
    done.commerce!.promotions.campaigns.map((c) => [c.author, c.end, c.placement.host]),
    [
      ['blogA', s.day + 2, 'apps.world'],
      ['blogB', s.day + 1, 'apps.world'],
    ],
  );
});

test('次月广告委托按新的月底截止，拒绝已过期的天数', () => {
  const s = launch();
  s.day = 31;
  assert.equal(request(s, ad.replace('月底', '第30天'))?.kind, 'clarify');
  ask(s, ad.replace('月底', '第60天'));
  const result = act(s, 'execute');
  assert.equal(result.commerce!.promotions.campaigns[0]!.end, 60);
});

test('广告要求明确出价、商品、期限和预算，锁定官网版本和每日资金', () => {
  const s = launch();
  for (const text of [
    ad.replace('2 元', '3'),
    ad.replace('180 元', '20 元'),
    ad.replace('月底', '明天'),
    ad.replace('《咔嚓合影》', '它'),
    ad.replace('「合影」', '「火箭」'),
  ]) {
    assert.equal(request(s, text)?.kind, 'clarify', text);
  }
  ask(s, ad);
  const promoted = act(s, 'execute');
  const c = promoted.commerce!.promotions.campaigns[0]!;
  assert.equal(c.bid, 2);
  assert.equal(c.budget, 180);
  assert.equal(c.held, 60);
  assert.equal(c.placement.host, 'apps.world');
  assert.equal(promoted.delegation!.tickets[0]!.cap, 180);
  assert.equal(request(promoted, ad)?.kind, 'clarify');
  const manual = businessCommand(
    s,
    {
      kind: 'promotion',
      action: 'create',
      host: 'apps.world',
      project: 1,
      channel: 'search',
      keyword: '合影',
      bid: 2,
      daily: 60,
      total: 180,
    },
    [],
  );
  assert.equal(act(manual, 'execute').commerce!.promotions.campaigns.length, 1);
  ask(s, site);
  const published = act(s, 'publish');
  ask(published, ad + '，官网 studio.pages.world');
  const replaced = businessCommand(
    published,
    {
      kind: 'hosting',
      action: { op: 'publish', project: 1, title: '新版本', body: '替换了旧官网。' },
    },
    [],
  );
  assert.equal(act(replaced, 'execute', 2).delegation!.tickets[1]!.status, 'failed');
});
