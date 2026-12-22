import test from 'node:test';
import assert from 'node:assert/strict';
import { initialDirector } from '../../../shared/games/limea-world/director.ts';
import { initialCommerce } from './commerce.ts';
import { openBusiness } from './economy.ts';
import { materials, prompt } from './agents.ts';
import { publicResearch } from './research.ts';
import { canSubmitProposal, initial, plan, resolveTurn, type State } from './rules.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';

function scenario() {
  return Object.assign(openBusiness(initial('青柠', [], 1)), {
    commerce: initialCommerce(),
    director: initialDirector(),
  });
}

function ask(s: State, text: string) {
  return plan(s, { kind: 'ask', role: 'assistant', text }, 'research', 0);
}

function local(s: State, text: string) {
  const rows: WorldTransfer[] = [];
  const before = structuredClone(s);
  const result = resolveTurn(s, ask(s, text), rows);
  assert.deepEqual(rows, []);
  assert.deepEqual(result.commerce, before.commerce);
  assert.deepEqual(result.ledger, before.ledger);
  assert.deepEqual(result.projects, before.projects);
  assert.deepEqual(result.cash, before.cash);
  assert.equal(result.day, before.day);
  return result.messages.at(-1)!.text;
}

test('私聊比价用实际注册和续费规则，能发现保留域名、已用优惠和不支持的后缀，不擅自注册', () => {
  const s = scenario();
  const text = local(s, '帮我比较一下 .COM 和 .top，哪个连续用两期便宜？');
  assert.match(text, /第 1 天/);
  assert.match(text, /names\.world/);
  assert.match(text, /\.com 注册 49 元，续期 59 元，两期 108 元/);
  assert.match(text, /\.top 注册 10 元，续期 199 元，两期 209 元/);
  assert.match(text, /\.com 最省/);
  s.commerce.hosting.usedPromos.push('top');
  const prices = local(s, '查查注册 green.top、google.com 和 .future 的价格');
  assert.match(prices, /green.top 注册 199 元/);
  assert.match(prices, /google.com 已被占用/);
  assert.match(prices, /\.future 暂不支持/);
});

test('报价和新闻来自询问当日已公开的店铺，未发版、停业以及虚构的未来公告不会混入结果', () => {
  const s = scenario();
  s.projects[0]!.status = 'sold';
  s.market.rivals[0]!.price = 49;
  s.market.openSource = true;
  s.posts.push(
    { author: 'rivalA', channel: 'forum', day: 2, text: '专业版降到 49 元。' },
    { author: 'press', channel: 'video', day: 3, text: '明天的公告' },
  );
  s.day = 2;
  const prices = local(s, '调研竞品和店铺的报价，今天有何变化？');
  assert.match(prices, /第 2 天/);
  assert.match(prices, /apps.world.*向岛修图专业版 49 元.*差价 30 元/);
  assert.match(prices, /codeharbor.world.*免费插件/);
  assert.match(prices, /baidu.world · 第 2 天公告\n专业版降到 49 元/);
  assert.match(prices, /咔嚓合影/);
  assert.doesNotMatch(prices, /明天的公告|周五去哪儿/);
  s.market.paused.push(1);
  s.market.rivals[0]!.active = false;
  assert.doesNotMatch(local(s, '调查软件市场'), /咔嚓合影|向岛修图/);
});

test('调查材料不展开账本、密封标、合同、草稿、员工历史或自动续费权限，模型可补查局内网页', () => {
  const s = scenario();
  s.people.push({
    name: '鲸鲸',
    characterId: 'agent',
    role: 'assistant',
    model: 'test',
    instruction: '回答问题',
  });
  s.messages.push({ day: 1, room: 'assistant', role: 'owner', text: '秘密口令' });
  s.market.offers[0]!.bid = 76543;
  s.commerce.hosting.versions.push({
    project: 2,
    version: 1,
    title: '草稿',
    body: '未发布页',
    day: 1,
  });
  s.commerce.hosting.domains.push({
    host: 'private.cn',
    lease: 1,
    since: 1,
    until: 8,
    policy: { count: 2, floor: 999999, cap: 100 },
  });
  const t = ask(s, '查查人才网外包委托，今天有什么可投标的？');
  const info = materials(s, t, 'assistant');
  assert.deepEqual(Object.keys(info).sort(), ['day', 'request', 'research']);
  const text = prompt(s, t, 'assistant', true, true);
  assert.match(text, /job.world/);
  assert.match(text, /#1 星光照相馆.*第 1 天截标/);
  assert.match(text, /search_world/);
  assert.match(text, /未授权不交易/);
  assert.doesNotMatch(
    text,
    /76543|999999|private.cn|未发布页|秘密口令|咔嚓合影|submit_proposal|ledger|"cash"/,
  );
  assert.equal(canSubmitProposal(s, t, 'assistant'), false);
  assert.match(prompt(s, ask(s, '我该如何规划推广预算？'), 'assistant'), /委托报价草案/);
});

test('主机、投放、博主和渠道调查可分别独立进行，会议、普通聊天与旧版存档仍用原规则', () => {
  const s = scenario();
  assert.match(
    local(s, '帮我调查不同的主机托管套餐'),
    /cloud.world.*Cloudflare 0 元.*阿里云 100 元.*腾讯云 249 元/,
  );
  assert.match(
    local(s, '给几个博主推广投放询价'),
    /ads.world.*有效点击.*展示[\s\S]*creators.world.*600 元.*10%.*400 元.*5%/,
  );
  assert.match(local(s, '查一下渠道热度'), /贴吧 65，视频 78，视频高 13 点/);
  assert.equal(publicResearch(s, ask(s, '我们还剩多少钱？')), undefined);
  assert.equal(
    publicResearch(s, plan(s, { kind: 'ask', role: 'meeting', text: '调查软件市场' }, 'm', 0)),
    undefined,
  );
  const legacy: State = structuredClone(s);
  delete legacy.director;
  assert.equal(publicResearch(legacy, ask(legacy, '调查软件市场')), undefined);
});
