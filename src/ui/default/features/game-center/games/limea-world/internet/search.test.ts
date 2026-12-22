import assert from 'node:assert/strict';
import test from 'node:test';
import { highlight, indexedText, search, type SearchDocument } from './search.ts';
import { affinity, loadInterests, record, saveInterests } from './interests.ts';
import { address, businessPage, navigate } from './browser.ts';
import { browserHosts, mergeSites, querySponsor, visibleSponsors } from './commerce-list.ts';
import {
  commerceHosts,
  publicCommerce,
  serviceHosts,
  type ShopWorld,
} from '../../../../../../../shared/games/limea-world/commerce.ts';
import {
  initialHosting,
  normalizeDomain,
} from '../../../../../../../shared/games/limea-world/hosting.ts';
import {
  initialPromotions,
  emptyReach,
  type Placement,
} from '../../../../../../../shared/games/limea-world/promotions.ts';

test('经营服务地址可以回放，双入口原站、作品深链和旧档不变', () => {
  const original = new Set(['job.world', 'codeharbor.world', 'aidorms.world']);
  const idn = normalizeDomain('青柠小店.cn');
  const services = new Set([...serviceHosts, idn, 'studio.pages.world']);
  for (const host of services) {
    const page = businessPage(host);
    assert.deepEqual(navigate(address(page), original, services), page);
    assert.equal(navigate(address(page), original).web, undefined);
  }
  assert.deepEqual(navigate('https://青柠小店.CN/', original, services), businessPage(idn));
  assert.deepEqual(navigate('job.world', original, services), { site: 'edge', web: 'job.world' });
  assert.equal(navigate('aidorms.world/#/work/night', original, services).article, 'night');
  for (const input of [
    'ads.world:443',
    'https://x@ads.world',
    'file://job.world/business',
    'apps.world/offer',
    'cloud.world?x',
    'studio.pages.world#bad',
    '青柠小店.cn/..',
    'others.com',
  ]) {
    assert.deepEqual(navigate(input, original, services), { site: 'edge', query: input });
  }
});

function publishedCompany() {
  const w: ShopWorld = {
    day: 3,
    company: '青柠',
    cash: 2000,
    followers: 0,
    closed: false,
    projects: [
      {
        id: 1,
        kind: 'product',
        author: 'product',
        title: '相册',
        description: '公开介绍',
        readme: '内部计划',
        channel: 'forum',
        status: 'sold',
        cost: 100,
        days: 1,
        due: 2,
        price: 39,
        reach: 0,
        orders: 0,
        refunds: 0,
        revenue: 0,
        followers: 0,
      },
    ],
    market: {
      held: 0,
      wageReserve: 0,
      arrears: 0,
      profit: 0,
      verdict: 'running',
      tools: false,
      openSource: true,
      rivals: [],
      offers: [],
      contracts: [],
      reports: [],
      paused: [],
    },
    commerce: {
      hosting: initialHosting(),
      promotions: initialPromotions(),
      shop: { licenses: [], tried: [], installed: false, supported: false },
    },
  };
  const { hosting } = w.commerce;
  const host = 'album.top';
  hosting.domains.push({ host, lease: 2, since: 3, until: 10 });
  hosting.versions.push({ day: 3, version: 1, project: 1, title: '青柠相册', body: '公开产品页' });
  hosting.live.push({ project: 1, version: 1, since: 3 });
  return { w, host };
}

test('官网发布即能直达，保留期内地址栏仍能提示停用，域名释放后按关键词查询', () => {
  const { w, host } = publishedCompany();
  const visit = (value: string) => navigate(value, new Set(), browserHosts(w));
  assert.equal(visit('https://studio.pages.world/').web, 'studio.pages.world');
  assert.equal(visit(host).web, host);
  for (const day of [10, 11]) {
    w.day = day;
    assert.equal(visit(host).web, host);
    assert.ok(!commerceHosts(w).includes(host));
    assert.ok(!publicCommerce(w).some((site) => site.host === host));
  }
  w.day = 12;
  assert.deepEqual(visit(host), { site: 'edge', query: host });
  assert.equal(visit('studio.pages.world').web, 'studio.pages.world');
});

test('官网次日才收录，搜索合并原站，推广按有效项目、官网版本和租期筛选', () => {
  const { w, host } = publishedCompany();
  const { promotions } = w.commerce;
  assert.ok(commerceHosts(w).includes(host));
  assert.ok(!publicCommerce(w).some((s) => s.host === host));
  w.day++;
  const pages = publicCommerce(w);
  assert.match(pages.find((s) => s.host === host)!.body, /公开产品页/);
  assert.ok(!JSON.stringify(pages).includes('内部计划'));
  const original = {
    ...pages.find((p) => p.host === 'job.world')!,
    name: '人才网',
    body: '旧站文章',
    residents: ['老吴'],
  };
  const jobs = mergeSites([original], pages).filter((s) => s.host === original.host);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.name, original.name);
  assert.deepEqual(jobs[0]!.residents, original.residents);
  assert.ok(jobs[0]!.body.endsWith(original.body));
  const ad: Placement = {
    kind: 'search',
    title: '青柠相册',
    keyword: 'AI',
    host,
    lease: 2,
    version: 1,
    project: 1,
    sponsor: w.company,
  };
  const campaign = {
    ...emptyReach(),
    id: 1,
    placement: ad,
    start: 3,
    end: 12,
    bid: 5,
    rank: 1,
    daily: 100,
    budget: 500,
    held: 100,
    accrued: 0,
    spent: 0,
  };
  promotions.campaigns.push(campaign, {
    ...campaign,
    id: 2,
    bid: 10,
    placement: { ...ad, kind: 'video', host: 'apps.world' },
  });
  assert.equal(querySponsor(visibleSponsors(w), 'ai 修图')?.host, host);
  assert.equal(querySponsor(visibleSponsors(w), '相册'), undefined);
  assert.equal(promotions.campaigns[0]!.held, 100);
  ad.version = 2;
  assert.equal(visibleSponsors(w).length, 1);
  ad.version = 1;
  ad.lease = 3;
  assert.equal(visibleSponsors(w).length, 1);
  ad.lease = 2;
  w.day = 10;
  assert.equal(visibleSponsors(w).length, 1);
  assert.ok(!commerceHosts(w).includes(host));
  w.market.paused.push(1);
  assert.equal(visibleSponsors(w).length, 0);
});

test('偏好只保留有限计数，五个游戏日减半，按局保存和清除', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k),
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  try {
    const topics = ['tide.world', 'topic:交通出行'];
    let prefs = loadInterests('A');
    for (let i = 0; i < 10; i++) prefs = record(prefs, topics, 3);
    saveInterests('A', prefs);
    assert.equal(affinity(loadInterests('A'), topics, 3), 1);
    assert.equal(affinity(loadInterests('A'), topics, 8), 0.5);
    assert.equal(affinity(loadInterests('A'), ['bike.world', 'topic:交通出行'], 3), 0.35);
    assert.equal(affinity(loadInterests('A'), ['video'], 3), 0);
    assert.equal(loadInterests('B').size, 0);
    saveInterests('B', record(new Map(), ['video'], 3));
    saveInterests('A', new Map());
    assert.equal(loadInterests('A').size, 0);
    assert.equal(loadInterests('B').size, 1);
    const [key] = store.keys();
    store.set(key!, 'bad-json');
    assert.equal(loadInterests('B').size, 0);
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

const pages = [
  { title: '幕后花絮', author: '剪辑师', body: 'DeepSeek 烤曲奇' },
  { title: 'DeepSeek 烤曲奇', author: '剧组', body: '第一集' },
  { title: 'DeepSeek 烤曲奇', author: '剧组', body: '第二集' },
  { title: 'DeepSeek 去赶海', author: '渔民', body: '今天不在家' },
];

function find(query: string) {
  return search(pages, query, (item) => ({
    title: item.title,
    siteName: '百渡贴吧',
    aliases: ['baidu', '百度贴吧'],
    labels: ['AI 公寓'],
    passages: [item],
  })).map(({ item }) => item);
}

test('标题和整句优先，同分沿用节目顺序，不改变原列表', () => {
  const before = [...pages];
  assert.deepEqual(find('ＤｅｅｐＳｅｅｋ曲奇'), [before[1], before[2], before[0]]);
  assert.deepEqual(find('曲奇  DeepSeek'), [before[1], before[2], before[0]]);
  assert.deepEqual(find('Deep Seek'), [before[1], before[2], before[3], before[0]]);
  assert.deepEqual(pages, before);
});

test('不同字段可以合并满足多个搜索词，站名别称只认完整词', () => {
  assert.deepEqual(find('百度贴吧  剧组  第二集 公寓'), [pages[2]]);
  assert.deepEqual(find('贴吧 幕后'), [pages[0]]);
  assert.deepEqual(find('ＢＡＩＤＵ ＡＩ公寓'), pages);
  assert.deepEqual(find('bai'), []);
  assert.deepEqual(find('剧组 没有的台词'), []);
  assert.deepEqual(find('   '), []);
});

test('取最相关的回答作为预览，重复字段不抬高分数，未公开字段不可搜索', () => {
  const first = { author: '一楼', body: '我也想知道' };
  const second = { author: '二楼', body: '原声里喊的是老吴' };
  const records = [
    { replies: [first, second], draft: '内部预算' },
    { replies: [second, second], draft: '' },
  ];
  const run = (q: string) =>
    search(records, q, (item) => ({
      title: 'Gemini 在说什么',
      labels: [],
      siteName: '知呼',
      aliases: [],
      passages: [first, ...item.replies],
    }));
  const hits = run('老吴 Gemini');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].score, hits[1].score);
  assert.equal(hits[0].preview, second);
  assert.deepEqual(run('内部预算'), []);
  records.pop();
  assert.equal(run('二楼').length, 1);
});

test('高亮保留原文字形、空格和表情，长文从命中位置附近开始', () => {
  const text = '🐱 ＡＩ 公寓 里的 Cafe\u0301 和 👩‍🎨';
  const parts = highlight(text, ['ai公寓', '公寓', 'café', '👩']);
  assert.equal(parts.map((part) => part.text).join(''), text);
  assert.deepEqual(
    parts.filter((p) => p.match).map((p) => p.text),
    ['ＡＩ 公寓', 'Cafe\u0301', '👩‍🎨'],
  );
  const snippet = highlight('👩‍🎨'.repeat(12) + '旧车站', ['车站'], true);
  assert.match(snippet.map((part) => part.text).join(''), /^…(👩‍🎨)+旧车站$/);
});

test('站名优先首页，作品的标题、作者和正文均可直达同一篇文章', () => {
  const front = { author: 'journal.world', body: '晚间读物' };
  const work = {
    article: 'night',
    title: '海边夜话',
    author: '小言',
    body: '在码头看一场露天电影',
  };
  const doc: SearchDocument = {
    title: 'AI 夜刊',
    siteName: 'journal.world',
    labels: [],
    aliases: [],
    passages: [front, work],
  };
  const find = (q: string) => search([doc], q, (x) => x)[0]?.preview;
  assert.ok(indexedText(doc).includes(work.title));
  const commentary = { ...doc, title: '再读海边夜话', passages: [front] as [typeof front] };
  assert.equal(search([commentary, doc], '海边夜话', (x) => x)[0]?.item, doc);
  assert.equal(find('AI夜刊'), front);
  assert.equal(find('海边夜话'), work);
  assert.equal(find('小言 露天电影'), work);
  assert.equal(find('AI 夜刊 码头'), work);
  assert.equal(find('没有的电影'), undefined);
});
