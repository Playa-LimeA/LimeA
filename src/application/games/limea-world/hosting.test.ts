import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import {
  bodyLimit,
  defaultHost,
  domainQuote,
  domainRates,
  hostedSites,
  hostingCapacity,
  hostingCommand,
  normalizeDomain,
  trialCapacity,
  type HostingCommand,
} from '../../../shared/games/limea-world/hosting.ts';
import { publicCommerce } from '../../../shared/games/limea-world/commerce.ts';
import { readHostingCopy } from '../../../ui/default/features/game-center/games/limea-world/internet/hosting-import.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { initialCommerce } from './commerce.ts';
import { advanceBusiness, openBusiness } from './economy.ts';
import { manageHosting, openHostingDay } from './hosting.ts';
import { initial } from './rules.ts';

function company() {
  const s = { ...openBusiness(initial('青柠', [], 1)), commerce: initialCommerce() };
  const transfers: WorldTransfer[] = [];
  const h = s.commerce.hosting;
  function run(action: HostingCommand['action']) {
    manageHosting(s, hostingCommand.parse({ kind: 'hosting', action }), transfers);
  }
  function day(value: number) {
    s.day = value;
    openHostingDay(s, transfers);
  }
  const sites = () => hostedSites(h, s.day);
  return { s, h, transfers, run, day, sites };
}

const first = {
  op: 'publish',
  project: 1,
  title: '毕业季',
  body: '保留照片里的每一个笑脸',
} as const;
const register = { op: 'register', host: 'QingNing.TOP.', price: 10 } as const;

test('只接受局内域名和报价，统一末尾点、大小写、国际化域名与租约', () => {
  const { s, h, run, transfers } = company();
  assert.equal(Object.keys(domainRates).length, 16);
  for (const name of [
    'abc.world',
    defaultHost,
    'example.org/path',
    'studio@name.top',
    'https://name.com',
    '-a.cn',
    'a-.cn',
    'a.b.dev',
    'a.com:80',
    'a.constructor',
    'a.com..',
    'a'.repeat(64) + '.io',
  ]) {
    assert.equal(normalizeDomain(name), '');
    assert.throws(() => run({ ...register, host: name }), /game-rule/);
  }
  assert.equal(domainQuote(h, 'GOOGLE.com.')?.taken, true);
  const name = normalizeDomain('青柠。cn');
  assert.ok(name.startsWith('xn--'));
  assert.equal(normalizeDomain(name), name);
  assert.throws(() => run({ ...register, price: 1 }), /game-rule/);
  assert.equal(transfers.length, 0);
  run({ ...register, host: '青柠.cn', price: 29 });
  assert.throws(() => run({ ...register, host: name, price: 29 }), /game-rule/);
  run(register);
  assert.throws(() => run({ ...register, host: 'qingning.top', price: 199 }), /game-rule/);
  assert.equal(domainQuote(h, 'another.top')?.price, 199);
  assert.equal(domainQuote(h, 'another.online')?.price, 10);
  assert.deepEqual(
    transfers.map((t) => t.amount),
    [2900, 1000],
  );
  s.market.held = s.cash - 48;
  const before = structuredClone(h);
  assert.throws(() => run({ ...register, host: 'a.com', price: 49 }), /game-rule/);
  assert.deepEqual(h, before);
  assert.equal(transfers.length, 2);
  assert.ok(
    !hostingCommand.safeParse({ kind: 'hosting', action: { ...register, until: 999 } }).success,
  );
});

test('免费站保留，独立域名开市停用、原租户补缴恢复，释放后新租约不能接手旧推广', () => {
  const { s, h, run, sites, day, transfers } = company();
  s.projects[0]!.status = 'sold';
  run(first);
  run(register);
  assert.deepEqual(
    sites().map((p) => p.indexed),
    [false, false],
  );
  day(7);
  assert.ok(sites().every((p) => p.indexed));
  day(8);
  assert.deepEqual(
    sites().map((p) => p.host),
    [defaultHost],
  );
  assert.equal(domainQuote(h, register.host)?.taken, true);
  day(9);
  assert.throws(() => run({ op: 'renew', lease: 1, price: 10 }), /game-rule/);
  run({ op: 'renew', lease: 1, price: 199 });
  assert.equal(h.domains[0]!.until, 15);
  assert.deepEqual(
    sites().map((p) => p.indexed),
    [true, false],
  );
  day(10);
  assert.ok(sites().every((p) => p.indexed));
  day(17);
  assert.equal(h.domains.length, 0);
  assert.throws(() => run(register), /game-rule/);
  run({ ...register, price: 199 });
  assert.notEqual(sites().find((p) => p.host === 'qingning.top')?.lease, 1);
  assert.throws(() => run({ op: 'renew', lease: 1, price: 199 }), /game-rule/);
  assert.deepEqual(
    transfers.map((t) => t.kind),
    ['domain', 'renew', 'domain'],
  );
  assert.equal(new Set(transfers.map((t) => t.id)).size, 3);
});

test('按日结算只在开市扣一次续费，连续解析不掉索引，限价、授权次数与现金底线都生效', () => {
  const { s, h, run, sites, transfers } = company();
  s.projects[0]!.status = 'sold';
  run(first);
  run(register);
  run({ ...register, host: 'a.com', price: 49 });
  run({ ...register, host: 'b.cn', price: 29 });
  const policy = { cap: 199, count: 1, floor: 1000 };
  run({ op: 'automatic', lease: 1, policy });
  run({ op: 'automatic', lease: 2, policy: { ...policy, cap: 58 } });
  run({ op: 'automatic', lease: 3, policy: { ...policy, floor: 999999 } });
  while (s.day < 8) advanceBusiness(s, transfers);
  openHostingDay(s, transfers);
  assert.deepEqual(
    h.domains.map((d) => d.until),
    [15, 8, 8],
  );
  assert.equal(h.domains[0]!.policy, undefined);
  assert.equal(sites().find((p) => p.lease === 1)?.indexed, true);
  while (s.day < 15) advanceBusiness(s, transfers);
  assert.deepEqual(
    sites().map((p) => p.host),
    [defaultHost],
  );
  assert.deepEqual(
    transfers.filter((t) => t.kind === 'renew').map((t) => [t.day, t.amount]),
    [[8, 19900]],
  );
});

test('跨月自动续费不中断，次月还能续域名与托管', () => {
  const { h, run, day, transfers } = company();
  day(24);
  run(register);
  run({ op: 'automatic', lease: 1, policy: { cap: 199, count: 1, floor: 0 } });
  run({ op: 'plan', plan: 'basic', price: 100 });
  day(31);
  day(31);
  assert.equal(h.domains[0]!.until, 38);
  run({ op: 'renew', lease: 1, price: 199 });
  run({ op: 'plan', plan: 'basic', price: 100 });
  assert.equal(h.domains[0]!.until, 45);
  assert.equal(h.until, 38);
  assert.deepEqual(
    transfers.filter((row) => row.kind === 'renew').map((row) => row.day),
    [31, 31],
  );
});

test('托管套餐共享容量，到期停止访问，切换免费托管保留原版本和域名', () => {
  const { s, h, run, day, sites, transfers } = company();
  s.projects[0]!.status = 'sold';
  run(first);
  const limits = () => [hostingCapacity(h, s.day), trialCapacity(h, s.day)];
  assert.deepEqual(limits(), [100, 30]);
  assert.throws(() => run({ op: 'plan', plan: 'event', price: 100 }), /game-rule/);
  run({ op: 'plan', plan: 'basic', price: 100 });
  assert.deepEqual(limits(), [500, 150]);
  run({ op: 'plan', plan: 'event', price: 249 });
  day(6);
  run(register);
  assert.deepEqual(limits(), [1800, 600]);
  day(8);
  assert.deepEqual(limits(), [0, 0]);
  assert.deepEqual(sites(), []);
  run({ op: 'plan', plan: 'free', price: 0 });
  assert.deepEqual(limits(), [100, 30]);
  assert.deepEqual(
    sites().map((p) => p.version),
    [1, 1],
  );
  assert.deepEqual(
    transfers.map((t) => t.amount),
    [10000, 24900, 1000],
  );
});

test('只允许在售产品发布，回滚不改旧稿，搜索按天收录并随在售价更新', () => {
  const { s, h, run, day, sites } = company();
  const software = s.projects[0]!;
  assert.throws(() => run(first), /game-rule/);
  software.status = 'sold';
  s.projects.push({ ...software, id: 3, title: '旅行日历' });
  for (const body of ['旧价 ¥99', '只需 9.9 元', '<img src=x>']) {
    assert.throws(() => run({ ...first, body }), /game-rule/);
  }
  assert.ok(
    !hostingCommand.safeParse({
      kind: 'hosting',
      action: { ...first, body: '甲'.repeat(bodyLimit + 1) },
    }).success,
  );
  run(first);
  run({ ...first, project: 3, title: '出门吧' });
  const search = () => publicCommerce(s).find((p) => p.host === defaultHost)?.body;
  assert.equal(search(), undefined);
  day(2);
  assert.match(search()!, /毕业季/);
  run({ ...first, body: '新版说明' });
  assert.doesNotMatch(search()!, /毕业季/);
  assert.match(search()!, /出门吧/);
  assert.equal(sites().find((p) => p.project === 1)?.body, '新版说明');
  run({ op: 'restore', version: 1 });
  software.price = 68;
  day(3);
  assert.match(search()!, /68 元/);
  assert.match(search()!, /保留照片/);
  assert.equal(h.versions.length, 3);
  assert.equal(h.versions[2]?.body, '新版说明');
  run({ op: 'unpublish', project: 1 });
  assert.deepEqual(
    sites().map((p) => p.project),
    [3],
  );
  s.market.paused.push(1);
  assert.throws(() => run({ op: 'restore', version: 3 }), /game-rule/);
});

test('导入仅取得静态文案，脚本、图片、表单和隐藏内容不进入页面或命令', async () => {
  const dom = new JSDOM('<main>保留</main>');
  const owner = dom.window.document;
  const file = (source: string, name = 'about.html') =>
    readHostingCopy(new File([source], name), owner);
  try {
    const result = await file(
      '<title>标签</title><h1>青柠</h1><script>bad()</script><p>第一句<img src="https://example.org"></p><form>私有信息</form><style>bad</style><a href="https://example.org">第二句</a><aside hidden>隐藏</aside><p style="display: none;">不可见</p>',
    );
    assert.deepEqual(result, { title: '青柠', body: '第一句\n第二句', truncated: false });
    assert.equal(owner.body.innerHTML, '<main>保留</main>');
    assert.equal((await file('甲'.repeat(bodyLimit + 1), 'a.txt')).truncated, true);
    await assert.rejects(file('<script>bad()</script>'), /empty/);
    await assert.rejects(file('源文件', 'a.js'), /file/);
    await assert.rejects(file('A'.repeat(65537)), /file/);
    await assert.rejects(file('二进制\u0000内容'), /encoding/);
  } finally {
    dom.window.close();
  }
});
