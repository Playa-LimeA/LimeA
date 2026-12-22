import { listed, shopVendors, vendors } from '../../../shared/games/limea-world/commerce.ts';
import {
  domainQuote,
  domainRates,
  hostingPlans,
  type Hosting,
} from '../../../shared/games/limea-world/hosting.ts';
import type { MarketView } from '../../../shared/games/limea-world/market.ts';
import { creators } from '../../../shared/games/limea-world/promotions.ts';
import { platformDomain } from '../../../shared/games/limea-world/web-directory.ts';
import type { World } from '../../../shared/games/limea-world/world.ts';
import { postRequest } from './publications.ts';
import type { Turn } from './rules.ts';

function domainPrices(text: string, hosting: Hosting) {
  // 仅查询本次点名的域名，不向模型发送持有清单、续费策略或其他注册记录。
  const requested = [...new Set(text.match(/[a-z0-9-]*\.[a-z]+/g) ?? [])]
    .filter((name) => !name.endsWith('.world'))
    .slice(0, 6);
  const names = requested.length ? requested : ['.cn', '.com', '.top', '.xyz'];
  const rows = names.map((name) => {
    const suffix = name.slice(name.indexOf('.') + 1);
    if (!Object.hasOwn(domainRates, suffix)) return { text: name + ' 暂不支持' };
    const suffixOnly = name.startsWith('.');
    const quote = domainQuote(hosting, suffixOnly ? 'example' + name : name);
    if (!quote) return { text: name + ' 格式不正确' };
    if (!suffixOnly && quote.taken)
      return { text: name + ' 已被占用，续期 ' + quote.renewal + ' 元' };
    const total = quote.price + quote.renewal;
    return {
      total,
      name,
      text: `${name} 注册 ${quote.price} 元，续期 ${quote.renewal} 元，两期 ${total} 元`,
    };
  });
  const ranked = rows.filter((r) => r.total !== undefined).sort((a, b) => a.total! - b.total!);
  const result = ranked.length > 1 ? '。按 14 天比价，' + ranked[0]!.name + ' 最省' : '';
  return 'names.world · 每期 7 天。' + rows.map((r) => r.text).join('；') + result + '。';
}

function software(market: MarketView, projects: World['projects']) {
  const prices = shopVendors
    .flatMap((vendor) => {
      const product = vendors[vendor];
      const offer = market.rivals[product.index];
      return offer?.active ? [{ name: product.name, price: offer.price }] : [];
    })
    .sort((a, b) => a.price - b.price);
  const catalog = prices.map((p) => p.name + ' ' + p.price + ' 元');
  const own = listed({ market, projects })
    .sort((a, b) => a.price - b.price)
    .slice(0, 3)
    .map((p) => '《' + p.title + '》' + p.price + ' 元');
  const gap = prices.length > 1 ? '，差价 ' + (prices[1]!.price - prices[0]!.price) + ' 元' : '';
  return [
    'apps.world · ' + (catalog.join('、') || '两家修图店均已停业') + gap + '。',
    own.length ? '本店在售 ' + own.join('、') + '。' : '',
    market.openSource
      ? 'codeharbor.world · 免费插件可修单张，合影和批量仍需其他工具。'
      : 'codeharbor.world · 免费单张插件尚在测试，暂不能安装。',
  ]
    .filter(Boolean)
    .join('\n');
}

function hostingOffers() {
  const offers = Object.values(hostingPlans).map(
    (p) => `${p.name} ${p.cost} 元，每日可访问 ${p.visits} 次、试用 ${p.trials} 次`,
  );
  return 'cloud.world · 每期 7 天。' + offers.join('；') + '。';
}

function advertising() {
  return [
    'ads.world · 搜索按有效点击、视频按展示计费，当日未花预算关账时释放。',
    'creators.world · ' +
      Object.values(creators)
        .map((p) => `${p.name} ${p.days} 天，制作费 ${p.fee} 元，未退订单佣金 ${p.commission}%`)
        .join('；') +
      '。',
  ].join('\n');
}

function tenders(market: MarketView) {
  const open = market.offers
    .slice()
    .sort((a, b) => a.deadline - b.deadline)
    .slice(0, 4);
  return (
    'job.world · ' +
    (open
      .map((o) => `#${o.id} ${o.title}，预算 ${o.budget} 元，第 ${o.deadline} 天截标`)
      .join('；') || '目前没有公开招标') +
    '。'
  );
}

function news(s: Pick<World, 'day' | 'posts' | 'heat'>) {
  const lead = s.heat.forum - s.heat.video;
  const heat =
    `贴吧 ${s.heat.forum}，视频 ${s.heat.video}，` +
    (lead === 0 ? '两站持平' : (lead > 0 ? '贴吧' : '视频') + '高 ' + Math.abs(lead) + ' 点');
  const update = s.posts.findLast(
    (p) =>
      p.day <= s.day &&
      ['forum', 'video'].includes(p.channel) &&
      ['press', 'forum', 'video', 'rivalA', 'rivalB'].includes(p.author),
  );
  return [
    platformDomain('forum') + ' / ' + platformDomain('video') + ' · ' + heat + '。',
    update &&
      platformDomain(update.channel) +
        ' · 第 ' +
        update.day +
        ' 天公告\n' +
        update.text.slice(0, 140),
  ]
    .filter(Boolean)
    .join('\n');
}

export function isResearch(text: string) {
  return /调查|调研|比价|查价|询价|比较|对比|比一比|查[查询看找下一清]|帮我查|看[看下]|看一下|搜索一下|搜一下|了解|考察|摸底|分析|多少钱|多少元|贵不贵|哪[家个种款].{0,6}(省|便宜|划算)|价格如何|行情|有何变化|有什么变化/.test(
    text,
  );
}

/** 私聊中的公开市场询问只生成本次资料。正文既可直接给本地员工使用，也作为模型回答的可查证依据。 */
export function publicResearch(s: World, t: Turn): string | undefined {
  const cmd = t.command;
  if (
    !s.director ||
    !s.commerce ||
    !s.market ||
    cmd.kind !== 'ask' ||
    cmd.role === 'meeting' ||
    cmd.attachmentId ||
    postRequest(t)
  )
    return;
  const text = cmd.text.normalize('NFKC').trim().toLowerCase();
  // 涉及“市场调查”的提案标题本身不能把起草请求转为查询。
  if (
    !isResearch(text.replace(/《[^》]*》|「[^」]*」|“[^”]*”/g, '')) ||
    /^(?:请|帮我|给我|麻烦|你|直接)*(?:写|生成|起草|拟一|提交).*(?:提案|企划)/.test(text)
  )
    return;
  const lines: string[] = [];
  if (/域名|后缀|names\.world|\.(?!world\b)[a-z]+\b/.test(text))
    lines.push(domainPrices(text, s.commerce.hosting));
  if (/主机|托管|服务器|云服务|阿里云|腾讯云|cloudflare|cloud\.world/.test(text))
    lines.push(hostingOffers());
  if (
    /竞品|对手|店铺|软件|开源|插件|向岛|拾光|修图|轻量版|专业版|apps\.world|codeharbor/.test(text)
  )
    lines.push(software(s.market, s.projects));
  if (/投放|广告|博主|推流|推广|达人|ads\.world|creators\.world/.test(text))
    lines.push(advertising());
  if (/外包|委托|商单|招标|投标|人才网|接单|job\.world/.test(text)) lines.push(tenders(s.market));
  if (
    /热点|热度|行情|动向|动态|变化|新闻|市场调查|市场调研|调查市场|调研市场|贴吧|视频站|渠道/.test(
      text,
    )
  )
    lines.push(news(s));
  if (!lines.length) return;
  return ['**第 ' + s.day + ' 天 · 公开市场调查**', ...lines].join('\n\n');
}
