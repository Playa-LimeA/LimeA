import { z } from 'zod';
import { domainRates, hostedSites, hostingPlans, type Hosting } from './hosting.ts';
import { creators, type Promotions } from './promotions.ts';
import type { World } from './world.ts';
import type { PublicSite } from './web-directory.ts';
import type { MarketView } from './market.ts';

export const shopCommand = z.strictObject({
  kind: z.literal('shop'),
  action: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('try'), vendor: z.enum(['rivalA', 'rivalB']) }),
    z.strictObject({
      op: z.literal('buy'),
      vendor: z.enum(['rivalA', 'rivalB']),
      price: z.number().int().min(1).max(999),
    }),
    z.strictObject({ op: z.literal('refund'), order: z.number().int().min(1).max(60) }),
    z.strictObject({ op: z.literal('install') }),
    z.strictObject({ op: z.literal('support') }),
  ]),
});
export type ShopCommand = z.infer<typeof shopCommand>;
export const vendors = {
  rivalA: { index: 0, name: '向岛修图专业版', saving: 100, days: 3 },
  rivalB: { index: 1, name: '拾光修图轻量版', saving: 50, days: 4 },
} as const;
export type Vendor = keyof typeof vendors;
export const shopVendors = Object.keys(vendors) as Vendor[];
export const contribution = 50;
export interface License {
  id: number;
  vendor: Vendor;
  day: number;
  price: number;
  used: boolean;
  status: 'pending' | 'owned' | 'returned';
}
export interface Commerce {
  hosting: Hosting;
  promotions: Promotions;
  shop: { licenses: License[]; tried: Vendor[]; installed: boolean; supported: boolean };
}
export type ShopWorld = Pick<
  World,
  'company' | 'day' | 'cash' | 'projects' | 'closed' | 'followers'
> & { market: MarketView; commerce: Commerce };
export function effectiveLicense(c: Commerce) {
  return (
    c.shop.licenses.find((l) => l.status !== 'returned' && l.vendor === 'rivalA') ??
    c.shop.licenses.find((l) => l.status !== 'returned')
  );
}
export function serviceTerms(c: Commerce | undefined, batch: boolean) {
  const license = c && effectiveLicense(c);
  const selected = license && vendors[license.vendor];
  return {
    days: batch ? 2 : (selected?.days ?? 4),
    cost: 400 - (selected?.saving ?? (c?.shop.installed ? 20 : 0)),
  };
}
export function listed(w: Pick<ShopWorld, 'market' | 'projects'>) {
  return w.projects.filter(
    (p) => p.kind === 'product' && p.status === 'sold' && !w.market.paused.includes(p.id),
  );
}
export const serviceHosts = [
  'apps.world',
  'job.world',
  'codeharbor.world',
  'names.world',
  'cloud.world',
  'ads.world',
  'creators.world',
] as const;
export function commerceHosts(w: ShopWorld): string[] {
  return [
    ...new Set([...serviceHosts, ...hostedSites(w.commerce.hosting, w.day).map((p) => p.host)]),
  ];
}

// 仅投影顾客能访问的正文。不要展开经营对象，商单出价、授权和本地草稿都不对外公开。
export function publicCommerce(
  w: Pick<ShopWorld, 'market' | 'commerce' | 'company' | 'projects' | 'day'>,
): PublicSite[] {
  const result: PublicSite[] = [];
  function add(host: string, name: string, description: string, body: string, labels: string[]) {
    result.push({ host, name, category: '商业服务', description, title: name, body, labels });
  }
  const market = w.market;
  const software = listed(w);
  const catalog = shopVendors.flatMap((v) => {
    const item = vendors[v],
      offer = market.rivals[item.index];
    return offer?.active ? [item.name + ' · ' + offer.price + ' 元'] : [];
  });
  add(
    'apps.world',
    '澄湾软件市场',
    '购买软件、试用修图工具，查询离线授权和两天退款政策。',
    [
      ...catalog,
      ...software.map((p) => w.company + '《' + p.title + '》' + p.price + ' 元。' + p.description),
    ].join('\n'),
    ['软件商城', '合影', '批量修图', '授权'],
  );
  add(
    'job.world',
    '澄湾人才网',
    '本期委托与品牌商单，密封报价，交付后结款。',
    market.offers
      .map((o) => o.title + ' · 预算 ' + o.budget + ' 元，第 ' + o.deadline + ' 天截标。')
      .join('\n') || '本月招标已结束。',
    ['委托', '外包', '招标'],
  );
  add(
    'codeharbor.world',
    'Codeharbor',
    '开源项目 · 单张修复插件',
    market.openSource
      ? '单张修复 1.0 已发布，免费离线使用。尚不支持整批导出和合影多帧合成。'
      : '单张修复正在测试，暂未开放安装。',
    ['开源', '单张修复', '插件'],
  );
  add(
    'names.world',
    '澄湾域名服务',
    '查询域名与续费价格。每期 7 天，过期保留两天。',
    Object.entries(domainRates)
      .map(
        ([suffix, [intro, renew]]) =>
          '.' + suffix + ' 首期 ' + intro + ' 元，续费 ' + renew + ' 元',
      )
      .join('。'),
    ['域名注册', '续费'],
  );
  add(
    'cloud.world',
    '澄湾云服务',
    '搭建公司官网，托管软件产品页。',
    Object.values(hostingPlans)
      .map(
        (p) =>
          p.name + ' 每期 ' + p.cost + ' 元，每天 ' + p.visits + ' 次访问、' + p.trials + ' 次试用',
      )
      .join('。'),
    ['建站', '免费托管', '官网'],
  );
  add(
    'ads.world',
    '澄湾广告',
    'Google 搜索广告与 Blibili 推广',
    '为已发行的软件购买关键词或视频站展示。搜索按有效点击计费，视频按展示计费。每天冻结当日可用预算，未花部分在关账时释放。',
    ['投放', '搜索推广'],
  );
  add(
    'creators.world',
    '创作者合作',
    '预约测评博主和视频博主的商业合作档期',
    Object.values(creators)
      .map(
        (a) =>
          a.name +
          ' · ' +
          a.days +
          ' 天档期，制作费 ' +
          a.fee +
          ' 元，未退订单佣金 ' +
          a.commission +
          '%',
      )
      .join('。'),
    ['推广', '商单', '测评'],
  );
  const pages = new Map<string, string[]>();
  for (const page of hostedSites(w.commerce.hosting, w.day)) {
    if (!page.indexed) continue;
    const p = software.find((item) => item.id === page.project);
    if (!p) continue;
    const lines = pages.get(page.host) ?? [];
    lines.push(page.title + ' · ' + p.title + ' ' + p.price + ' 元\n' + page.body);
    pages.set(page.host, lines);
  }
  for (const [host, lines] of pages)
    add(host, w.company + ' 官网', lines[0]!.slice(0, 160), lines.join('\n'), [
      '公司官网',
      ...software.map((p) => p.title).filter((name) => lines.some((line) => line.includes(name))),
    ]);
  return result;
}
