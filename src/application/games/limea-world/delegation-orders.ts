import {
  contribution,
  listed,
  shopVendors,
  vendors,
  type ShopWorld,
} from '../../../shared/games/limea-world/commerce.ts';
import {
  domainLimit,
  domainQuote,
  hostedSites,
  hostingPlans,
  type HostingPlan,
} from '../../../shared/games/limea-world/hosting.ts';
import { licensePrice, type MarketAction } from '../../../shared/games/limea-world/market.ts';
import {
  creators,
  keywordRelevance,
  marketplace,
  promotionCommand,
  promotionLimit,
  type Creator,
} from '../../../shared/games/limea-world/promotions.ts';
import { lastDay } from '../../../shared/games/limea-world/world.ts';
import type { CommercialAction } from './commerce.ts';

export interface Quote {
  title: string;
  summary: string;
  cap: number;
  command: MarketAction | CommercialAction;
  /** 限定在这次授权的标的、价格和版本，签发时与执行前都从游戏状态读取。 */
  version: string;
}
export type Clarification = { kind: 'clarify'; note: string };
export function clarify(note: string): Clarification {
  return { kind: 'clarify', note };
}

function order(
  command: Quote['command'],
  title: string,
  summary: string,
  cap: number,
  version: unknown = null,
) {
  return {
    kind: 'order' as const,
    quote: { title, summary, cap, command, version: JSON.stringify(version) },
  };
}

// 产品名、关键词或引用的文案不能变成动词、金额或第二个授权对象。
export function instructions(text: string) {
  return text.replace(/《[^》]+》|「[^」]+」|“[^”]+”|"[^"]+"/g, ' ');
}

export function selectedProduct(s: ShopWorld, text: string) {
  const ids = Array.from(
    instructions(text).matchAll(/(?:产品|项目|软件)\s*(?:编号|#)?\s*(\d+)/g),
    (m) => m[1],
  );
  const id = ids[0];
  const titles = Array.from(text.matchAll(/《([^》]+)》/g), (m) => m[1]);
  if (titles.length > 1 || ids.length > 1) return;
  const candidates = listed(s).filter(
    (p) =>
      (!id || p.id === Number(id)) &&
      (titles.length
        ? p.title.normalize('NFKC') === titles[0]
        : !!id || instructions(text).includes(p.title.normalize('NFKC'))),
  );
  if (candidates.length === 1) return candidates[0];
}

// 不截取子域、拼错后缀或网址中的一段去注册。
function domains(text: string) {
  return Array.from(text.matchAll(/[\p{L}\p{N}_./@-]+\.[a-z][a-z0-9_./-]*/giu), (m) =>
    m[0].replace(/^.*(?:注册|购买|续费|绑定|落地页|域名)(?=[\p{L}\p{N}-])/u, '').toLowerCase(),
  );
}

function prices(text: string) {
  return Array.from(
    text.matchAll(/(?:[¥￥]\s*(\d+)(?:\s*元)?|(?<![.\d+-])(\d+)\s*(?:元|块))/gu),
    (m) => Number(m[1] ?? m[2]),
  );
}
function exactFee(text: string, fee: number) {
  const amounts = prices(text);
  return amounts.length === 1 && amounts[0] === fee;
}

function hosting(s: ShopWorld, text: string) {
  const h = s.commerce.hosting;
  if (
    /(?:自动|每周|每天|按月|永久|一[个]?[月年]|\d+\s*(?:周|月|年))/.test(text) ||
    /(?:\d+|[零一二两三四五六七八九十])\s*(?:天|日|次)/.test(
      text.replace(/(?<![\d十])(?:7|七)\s*[天日]|(?<!\d)(?:1|一)\s*次/g, ''),
    )
  )
    return clarify('每笔委托只办一次，付费服务为 7 个游戏日。如需自动续费，请另设次数与保底余额。');
  const plans = (Object.keys(hostingPlans) as HostingPlan[]).filter((key) =>
    text.toLowerCase().includes(hostingPlans[key].name.toLowerCase()),
  );
  const names = domains(text);
  if (plans.length === 1 && !names.length) {
    if (/注册|域名/.test(text)) return clarify('托管与域名需分开办理，请先指明要注册的域名。');
    const plan = plans[0]!;
    const { name, cost: price } = hostingPlans[plan];
    if (price ? !exactFee(text, price) : prices(text).some((n) => n !== 0))
      return clarify(name + ' 本期为 ' + price + ' 元，请按此价格确认托管。');
    const same = plan === h.plan;
    if (same && (plan === 'free' || h.until > lastDay)) return clarify('现有托管已覆盖本局。');
    if ((/续费/.test(text) && !same) || (same && !/续费/.test(text)))
      return clarify('这不是当前托管方案。切换托管会替换原方案，请明确说明。');
    return order(
      { kind: 'hosting', action: { op: 'plan', plan, price } },
      (same ? '续费' : '切换') + '托管 · ' + name,
      (same ? '继续使用' : '立即替换 ' + hostingPlans[h.plan].name + '，原方案剩余时间不退。') +
        name +
        (price ? ' · 7 天 · ' + price + ' 元' : ' · 免费'),
      price,
      [h.plan, h.until],
    );
  }
  const quote = names.length === 1 && !plans.length ? domainQuote(h, names[0]!) : undefined;
  if (!quote || (/注册/.test(text) && /续费/.test(text)))
    return clarify('请一次指定一个完整域名和金额，例如“花 10 元注册 qimu.top”。');
  const { host, price, renewal } = quote;
  if (/续费/.test(text)) {
    const d = h.domains.find((row) => row.host === host);
    if (!d || s.day >= d.until + 2 || d.until > lastDay)
      return clarify('这个域名当前无法续费，请检查归属和到期日。');
    if (!exactFee(text, renewal))
      return clarify(host + ' 续费 7 天需 ' + renewal + ' 元，请按现价确认。');
    return order(
      { kind: 'hosting', action: { op: 'renew', lease: d.lease, price: renewal } },
      '续费 ' + host,
      '到期日从第 ' + d.until + ' 天延至第 ' + (d.until + 7) + ' 天，单次 ' + renewal + ' 元。',
      renewal,
      [d.until, d.policy],
    );
  }
  if (!/注册|购买|买/.test(text)) return clarify('如需注册域名，请写明完整域名和注册价格。');
  if (quote.taken || h.domains.length >= domainLimit)
    return clarify('域名已被占用，或本公司已达到域名上限。');
  if (!exactFee(text, price))
    return clarify(
      host + ' 注册 7 天需 ' + price + ' 元，续费 ' + renewal + ' 元。请写明本次注册金额。',
    );
  return order(
    { kind: 'hosting', action: { op: 'register', host, price } },
    '注册 ' + host,
    '注册 7 天 · ' + price + ' 元。续费 ' + renewal + ' 元，不开启自动续费。',
    price,
    renewal,
  );
}

function bid(s: ShopWorld, text: string) {
  const ids = Array.from(
    text.matchAll(/(?:委托|合同|订单|投标|竞标|报价)\s*(?:编号|#|第)\s*(\d+)|#\s*(\d+)/g),
    (m) => Number(m[1] ?? m[2]),
  );
  const o = ids.length === 1 ? s.market.offers.find((row) => row.id === ids[0]) : undefined;
  if (!o) return clarify('请写明一个仍在招标的委托编号及报价，例如“以 2900 元投标委托 #1”。');
  if (o.blocked || o.bid || o.deadline < s.day)
    return clarify('这单已报价或不满足档期、样片和资金要求，请先查看招标信息。');
  const [amount] = prices(text);
  if (!amount || !exactFee(text, amount) || amount < Math.ceil(o.budget / 2) || amount > o.budget)
    return clarify(
      '这单可报 ' + Math.ceil(o.budget / 2) + ' 至 ' + o.budget + ' 元，请指定一个金额。',
    );
  return order(
    { kind: 'bid', offer: o.id, amount },
    '投标 #' + o.id + ' · ' + o.title,
    '报价 ' +
      amount +
      ' 元，第 ' +
      o.deadline +
      ' 天截标。锁定成本 ' +
      o.cost +
      ' 元，中标后履约 ' +
      o.days +
      ' 天。',
    o.cost,
    o,
  );
}

// 合作只允许确认一份公开标准合同。校验完整条款，不从自由文本里截掉限制或附加条件。
function bookCreator(s: ShopWorld, raw: string) {
  const p = selectedProduct(s, raw);
  const title = p?.title ?? listed(s)[0]?.title ?? '在售产品全名';
  const keys = Object.keys(creators) as Creator[];
  const named = keys.filter((id) => instructions(raw).includes(creators[id].name));
  const terms = (id: Creator) => {
    const { fee, commission, days } = creators[id];
    return [
      '制作费 ' + fee + ' 元',
      '成交佣金 ' + commission + '%',
      '档期 ' + days + ' 天',
      '非独家',
      '无额外条款',
    ];
  };
  const example = (id: Creator) =>
    '请' + creators[id].name + '为《' + title + '》推广，' + terms(id).join('，') + '。';
  const details = () =>
    clarify(
      '仅支持应用商店推广，佣金按未退款成交另计。请核对后一次确认完整报价，例如\n' +
        (named.length === 1 ? named : keys).map(example).join('\n'),
    );
  if (named.length !== 1 || !p) return details();
  const creator = named[0]!;
  const { name, fee, commission, days } = creators[creator];
  const subject = '《' + p.title.normalize('NFKC') + '》';
  const [intro, ...conditions] = raw
    .replace(subject, '《商品》')
    .replace(/\s+/g, '')
    .replace(/[。!]$/, '')
    .split(/[,、]/);
  const expected = terms(creator).map((t) => t.replaceAll(' ', ''));
  if (
    !raw.includes(subject) ||
    !/^(?:帮我|请|预约|邀请|找|委托|请帮我|帮我请|帮我找)?博主为《商品》推广$/.test(
      intro!.replace(name, '博主'),
    ) ||
    conditions.length !== expected.length ||
    !expected.every((t) => conditions.includes(t))
  )
    return details();
  const end = s.day + days - 1;
  const { campaigns } = s.commerce.promotions;
  if (campaigns.length >= promotionLimit) return clarify('本局投放单已满。');
  if (end > lastDay || campaigns.some((c) => c.author === creator && !c.stopped && s.day <= c.end))
    return clarify(name + ' 没有从今天起连续 ' + days + ' 天的可用档期。');
  if (s.cash - s.market.held < fee) return clarify('可用余额不足，无法预留 ' + fee + ' 元制作费。');
  return order(
    { kind: 'promotion', action: 'book', project: p.id, host: marketplace, creator },
    name + '推广 · ' + p.title,
    '应用商店 · 第 ' +
      s.day +
      ' 至 ' +
      end +
      ' 天。' +
      terms(creator).join('，') +
      '。本次只占用制作费，佣金按未退款成交另计。',
    fee,
    [p.price, commission, days],
  );
}

function promotion(s: ShopWorld, text: string) {
  const campaigns = s.commerce.promotions.campaigns;
  if (campaigns.length >= promotionLimit) return clarify('本局投放单已满。');
  const p = selectedProduct(s, text);
  if (!p) return clarify('请用《产品全名》或项目编号指定一个在售商品。');
  const keyword = text.match(/关键词\s*[:为]?\s*[「“"]([^」”"]+)[」”"]/)?.[1]?.trim() ?? '';
  text = instructions(text);
  const names = domains(text);
  const host = names[0] ?? marketplace;
  const site = hostedSites(s.commerce.hosting, s.day).find(
    (row) => row.project === p.id && row.host === host,
  );
  if (names.length > 1 || (!site && (host !== marketplace || /官网/.test(text))))
    return clarify('请指定该产品可用的官网域名，或投放至应用商店。');
  const search = /搜索/.test(text);
  const bid = Number(text.match(/(?:出价|每次点击)\s*[:为]?\s*(\d+)\s*[元块]/)?.[1]);
  const daily = Number(
    text.match(/(?:每天|每日|单日|日预算|日限额)(?:预算|上限)?\s*[:为]?\s*(\d+)\s*[元块]/)?.[1],
  );
  const total = Number(text.match(/(?:总预算|总额|总限额)\s*[:为]?\s*(\d+)\s*[元块]/)?.[1]);
  const result = promotionCommand.safeParse({
    kind: 'promotion',
    action: 'create',
    channel: search ? 'search' : 'video',
    host,
    project: p.id,
    keyword,
    bid,
    daily,
    total,
  });
  if (
    !result.success ||
    search === /视频|推流/.test(text) ||
    (text.match(/关键词/g) ?? []).length !== Number(search) ||
    prices(text).length !== 3 ||
    bid > daily ||
    daily > total ||
    !(search ? keywordRelevance(p.title + ' ' + p.description, keyword) : !keyword) ||
    !/(?:到|至)(?:本?月[底末]|第?\s*30\s*天)/.test(text) ||
    /(?:\d+|[一二两三四五六七八九十])\s*(?:天|日|周|月)/.test(
      text.replace(/(?:到|至)第?\s*30\s*天/, ''),
    )
  )
    return clarify(
      '请注明投放渠道、出价、日限额、总预算和结束时间。例如“为《产品名》投放搜索广告，关键词「合影」，出价 2 元，每天 60 元，总预算 180 元，投到月底”。视频推流不用关键词。',
    );
  if (
    campaigns.some(
      (c) =>
        c.start === s.day &&
        !c.stopped &&
        c.placement.host === host &&
        c.placement.project === p.id &&
        c.placement.kind === (search ? 'search' : 'video') &&
        c.placement.keyword === keyword &&
        c.bid === bid &&
        c.daily === daily &&
        c.budget === total,
    )
  )
    return clarify('今天已创建相同的投放单，不能重复投放。');
  return order(
    result.data,
    (search ? '搜索广告' : '视频推流') + ' · ' + p.title,
    host +
      (keyword ? ' · 「' + keyword + '」' : '') +
      ' · 出价 ' +
      bid +
      ' 元，每日 ' +
      daily +
      ' 元，总计不超 ' +
      total +
      ' 元，最晚投至第 ' +
      lastDay +
      ' 天。',
    total,
    [p.price, site?.lease, site?.version],
  );
}

function procure(s: ShopWorld, text: string) {
  const shop = s.commerce.shop;
  const products = shopVendors.filter((v) => text.includes(vendors[v].name));
  const batch = /批量修图/.test(text);
  const plugin = /单张修复插件/.test(text);
  if (products.length + Number(batch) + Number(plugin) !== 1)
    return clarify('请指定一种软件和确切金额，例如“花 600 元购买批量修图授权”。');
  if (
    /租用|租赁|订阅|续费|[天日周月年]租|\d+\s*(?:天|日|月|年|份|套)/.test(text) ||
    [/买|采购/, /试用/, /安装/, /赞助/].filter((verb) => verb.test(text)).length !== 1
  )
    return clarify('每笔只办理一次买断、试用、安装或赞助。');
  if (batch) {
    if (s.market.tools) return clarify('我们已有批量修图授权。');
    if (!exactFee(text, licensePrice) || /试用|安装|赞助/.test(text))
      return clarify('批量修图授权需买断 ' + licensePrice + ' 元，请按现价确认。');
    return order(
      { kind: 'buy-license' },
      '购买批量修图授权',
      '一次买断 ' + licensePrice + ' 元，服务委托工期缩短至两天。',
      licensePrice,
    );
  }
  if (plugin) {
    if (!s.market.openSource) return clarify('单张修复插件尚未开源。');
    if (/安装/.test(text) && !shop.installed && !prices(text).length)
      return order(
        { kind: 'shop', action: { op: 'install' } },
        '安装单张修复插件',
        '使用开源版本，免费安装。',
        0,
      );
    if (/赞助/.test(text) && !shop.supported && exactFee(text, contribution))
      return order(
        { kind: 'shop', action: { op: 'support' } },
        '赞助单张修复插件',
        '向开源项目赞助 ' + contribution + ' 元。',
        contribution,
      );
    return clarify('请检查插件状态，免费安装与赞助 ' + contribution + ' 元需分开委托。');
  }
  const vendor = products[0]!;
  const tool = vendors[vendor];
  const rival = s.market.rivals[tool.index];
  if (!rival?.active) return clarify('当前没有可购买的版本。');
  if (/试用/.test(text)) {
    if (shop.tried.includes(vendor) || prices(text).length)
      return clarify('试用限一次，只支持免费试用。');
    return order(
      { kind: 'shop', action: { op: 'try', vendor } },
      '试用' + tool.name,
      '免费试用一次。',
      0,
      rival.price,
    );
  }
  if (!/买|采购/.test(text)) return clarify('请指定买断或试用。');
  if (
    shop.licenses.some((l) => l.vendor === vendor && (l.status !== 'returned' || l.day === s.day))
  )
    return clarify('已持有授权或今天刚退货，不能重复购买。');
  const price = rival.price;
  if (!exactFee(text, price))
    return clarify(tool.name + ' 售价 ' + price + ' 元，请按该金额确认买断。');
  return order(
    { kind: 'shop', action: { op: 'buy', vendor, price } },
    '购买' + tool.name,
    '一次买断 ' + price + ' 元。',
    price,
  );
}

// 只有完整且单一的委托进入专用任务，讨论、搜索、假设与否定仍按普通私聊处理。
export function orderRequest(s: ShopWorld, raw: string) {
  const text = instructions(raw);
  if (/博主|达人/.test(text) && /推广|合作|预约|邀请|委托|找|请|投放|制作费|佣金/.test(text))
    return bookCreator(s, raw);
  const jobs = [];
  if (
    /注册|续费|开通|切换|购买|买/.test(text) &&
    (/域名|托管|云主机|阿里云|腾讯云|cloudflare/i.test(text) || domains(text).length)
  )
    jobs.push(hosting);
  if (/投标|竞标|竞价委托|给委托.*报价/.test(text)) jobs.push(bid);
  if (/投放|推流|买量/.test(text) && /广告|推流|买量/.test(text)) jobs.push(promotion);
  if (/买|采购|试用|安装|赞助/.test(text) && /修图|单张修复插件/.test(text)) jobs.push(procure);
  if (!jobs.length) return;
  if (
    jobs.length !== 1 ||
    /明天|后天|下周|月底再|然后|同时|顺便|并且|分别|或者|分期|[;]|[-+.]?\d+\.\d+\s*元|[¥￥]?\d+,\d+\s*元/.test(
      text,
    )
  )
    return clarify('请一次只委托一件今天可办的事，金额按整元填写。');
  return jobs[0]!(s, jobs[0] === promotion ? raw : text);
}
