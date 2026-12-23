import type { WorldTransfer } from '../../ports/game-store.ts';
import type { Project, Channel } from '../../../shared/games/limea-world/world.ts';
import { monthDays, monthStart } from '../../../shared/games/limea-world/calendar.ts';
import { judgementImpact, type Judgement } from '../../../shared/games/limea-world/judgements.ts';
import { topicOf } from '../../../shared/games/limea-world/promotions.ts';
import { nextRandom } from '../kernel/rng.ts';
import type { Traffic } from './promotions.ts';

type RivalId = 'rivalA' | 'rivalB';
type CreatorId = 'blogA' | 'blogB';
type Topic = ReturnType<typeof topicOf>;
type News = {
  author: RivalId | CreatorId | 'forum' | 'video' | 'press';
  channel: Channel;
  text: string;
};
type Sale = {
  project: number;
  reach: number;
  orders: number;
  refunds: number;
  refundIds: string[];
  income: number;
  followers: number;
};
interface Rival {
  id: RivalId;
  cash: number;
  active: boolean;
  price: number;
  score: number;
  // 只保留两天的受限货款，需退款的原单另存付款方与金额。
  pending: {
    due: number;
    gross: number;
    refunds: Pick<WorldTransfer, 'id' | 'from' | 'amount'>[];
  }[];
}
interface Creator {
  id: CreatorId;
  cash: number;
  published: number;
}
export interface DemandState {
  rivals: Rival[];
  creators: Creator[];
  adBudget: number;
}
interface DemandInput {
  day: number;
  seed: number;
  listings: readonly Project[];
  /** 本局曾发布的项目，包含暂停推广的作品。仅用于认定首发日期。 */
  allPublished?: readonly Project[];
  /** 新规则把广告和官网访问并入同一次比价，不在成交后额外生成顾客。 */
  traffic?: Traffic;
  /** 已按版本、有效期和事件核验的档位，一项只影响项目所属的一个环节。 */
  effects?: ReadonlyMap<number, Judgement['level']>;
}

const monthlyAdBudget = 45000;

export function initialDemand(): DemandState {
  return {
    rivals: [
      { id: 'rivalA', cash: 14000, active: true, price: 59, score: 85, pending: [] },
      { id: 'rivalB', cash: 5400, active: true, price: 19, score: 55, pending: [] },
    ],
    creators: [
      { id: 'blogA', cash: 4200, published: 0 },
      { id: 'blogB', cash: 3100, published: 0 },
    ],
    adBudget: monthlyAdBudget,
  };
}

// 按用途和业务标识独立取样。多一条留言、换一个商品遍历顺序都不会推进别人的随机序列。
function draw(seed: number, key: string) {
  for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
  return nextRandom({ seed });
}

function transfer(
  day: number,
  kind: string,
  from: string,
  to: string,
  yuan: number,
  key: string,
): WorldTransfer {
  return { id: `${kind}:${day}:${key}`, day, kind, from, to, amount: yuan * 100 };
}

export function photoDemand(absoluteDay: number) {
  if (absoluteDay < 1) return 0;
  const day = absoluteDay - monthStart(absoluteDay) + 1;
  const [start, length, total] =
    day <= 7
      ? ([1, 7, 1200] as const)
      : day <= 20
        ? ([8, 13, 1500] as const)
        : ([21, 10, 300] as const);
  return Math.floor(total / length) + Number(day - start < total % length);
}

/** 一局内摄影客群聚集的渠道保持不变，平台热度仍逐日波动。 */
export function photoChannel(seed: number): Channel {
  return draw(seed, 'photo:audience') < 0.3 ? 'video' : 'forum';
}

interface Product {
  owner: RivalId | 'company';
  topic: Topic;
  channel: Channel;
  price: number;
  cost: number;
  group: boolean;
  batch: boolean;
  level?: Judgement['level'];
  sale: Sale;
}

function emptySale(project: number): Sale {
  return { project, reach: 0, orders: 0, refunds: 0, refundIds: [], income: 0, followers: 0 };
}

// 首期只识别公开简报里的当前能力。内部企划、未来计划和已注明的限制不产生额外市场。
function capabilities(p: Project) {
  const clauses = p.description
    .split(/[，,。！？；;\n]/)
    .filter(
      (clause) =>
        !/不支持|暂不|暂未|暂无|尚未|没有|不能|不含|不提供|无法|计划|未来|下一版|后续|暂缓|待开发|敬请期待/.test(
          clause,
        ),
    );
  return {
    group:
      /合影|合照|连拍|闭眼|多帧/.test(p.title) ||
      clauses.some((line) => /合影|合照|连拍|闭眼|多帧/.test(line)),
    batch: p.cost >= 6000 && clauses.some((line) => /批量|批处理/.test(line)),
  };
}

function rivalProduct(
  r: Rival,
  day: number,
  transfers: WorldTransfer[],
  news: News[],
): Product | undefined {
  if (!r.active) return;
  const premium = r.id === 'rivalA';
  const cost = premium ? 1000 : 660;
  if (r.cash < cost) {
    r.active = false;
    r.score = 0;
    news.push({ author: r.id, channel: 'forum', text: '本店暂停营业，已售版本的退款仍照常受理。' });
    return;
  }
  // 只根据上次关账前已知的销量、现金安排本日经营，不能用今天的新订单垫资。
  if (
    r.pending.length === 2 &&
    r.pending.every((batch) => batch.gross < cost) &&
    r.price > (premium ? 49 : 15)
  ) {
    r.price -= premium ? 5 : 2;
    news.push({
      author: r.id,
      channel: 'forum',
      text: `修图${premium ? '专业版' : '轻量版'}今日降至 ${r.price} 元。`,
    });
  }
  r.cash -= cost;
  transfers.push(transfer(day, 'operation', r.id, 'services', cost, r.id));
  return {
    owner: r.id,
    topic: 'photo',
    price: r.price,
    channel: premium ? 'forum' : 'video',
    cost: premium ? 10500 : 2400,
    group: premium,
    batch: premium,
    sale: emptySale(1),
  };
}

function closeRival(r: Rival, day: number, transfers: WorldTransfer[], sold?: Product) {
  for (const batch of r.pending) {
    if (batch.due !== day) continue;
    r.cash += batch.gross;
    for (const order of batch.refunds) {
      r.cash -= order.amount / 100;
      transfers.push({
        ...transfer(day, 'refund', r.id, order.from, order.amount / 100, order.id),
        reference: order.id,
      });
    }
  }
  r.pending = r.pending.filter((batch) => batch.due > day);
  if (!sold) return;
  const ids = new Set(sold.sale.refundIds);
  const refunds = transfers
    .filter((t) => ids.has(t.id))
    .map(({ id, from, amount }) => ({ id, from, amount }));
  r.pending.push({ due: day + 2, gross: sold.sale.income, refunds });
  // 只展示公开触达强度，不透出对手的私有订单转化率。
  r.score = Math.round((100 * sold.sale.reach) / photoDemand(day));
}

/** 每份任务最多选一款。候选共用同一客户的预算、渠道触达与对同一商家的偏好。 */
function trade(
  input: DemandInput,
  products: Product[],
  heat: Record<Channel, number>,
  release: number,
  transfers: WorldTransfer[],
) {
  const { seed, day } = input;
  const sizes = { photo: photoDemand(day), office: 44, desktop: 36, other: 28 };
  for (const [topic, size] of Object.entries(sizes)) {
    const offers = products.filter((p) => p.topic === topic);
    if (!offers.length) continue;
    const projects = offers.filter((p) => p.owner === 'company').map((p) => p.sale.project);
    const preferred = topic === 'photo' ? photoChannel(seed) : 'forum';
    for (let i = 0; i < size; i++) {
      const buyer = `customer:${topic}:${day}:${i}`;
      const pick = (key: string) => draw(seed, buyer + ':' + key);
      const budget = [0, 19, 29, 39, 49, 49, 49, 59, 69, 99][Math.floor(pick('wallet') * 10)]!;
      const task = topic === 'photo' ? pick('task') : 0;
      const batch = task >= 0.92;
      const group = task >= 0.4 && !batch;
      // 免费插件只处理单张。发布后靠自然传播逐步进入部分顾客的比较范围。
      const plugin =
        topic === 'photo' &&
        !group &&
        !batch &&
        day >= release &&
        pick('plugin') < Math.min(0.78, 0.16 + 0.12 * (day - release));
      let best = plugin ? 48 : 12 + 18 * pick('wait');
      let chosen: Product | undefined;
      const visits = input.traffic?.visit(projects, pick);
      for (const offer of offers) {
        const { owner, channel, price } = offer;
        if (
          !(owner === 'company' && visits?.has(offer.sale.project)) &&
          pick('visit:' + owner) > (channel === preferred ? 0.68 : 0.49) + heat[channel] / 300
        )
          continue;
        offer.sale.reach++;
        if (price > budget || (group && !offer.group) || (batch && !offer.batch)) continue;
        const quality = Math.min(42, 12 + Math.sqrt(offer.cost) / 4);
        // 预算和任务适配先行。分析只微调比较时的偏好，不能让不合格商品入选。
        const utility =
          quality -
          price * 0.35 +
          42 * pick('preference:' + owner) +
          judgementImpact.software * (offer.level ?? 0);
        if (utility < best) continue;
        if (
          utility === best &&
          (!chosen ||
            pick(`tie:${owner}:${offer.sale.project}`) <=
              pick(`tie:${chosen.owner}:${chosen.sale.project}`))
        )
          continue;
        best = utility;
        chosen = offer;
      }
      if (!chosen) continue;
      const { owner, price, cost, sale } = chosen;
      const order = transfer(
        day,
        'sale',
        buyer,
        owner,
        price,
        `${topic}:${i}:${owner}:${sale.project}`,
      );
      transfers.push(order);
      if (owner === 'company')
        input.traffic?.order(order.id, sale.project, price, visits?.get(sale.project));
      sale.orders++;
      sale.income += price;
      if (pick('fault') < Math.max(0.025, 0.13 - cost / 120000)) {
        sale.refunds++;
        sale.refundIds.push(order.id);
      } else if (pick('follow') < 0.15) sale.followers++;
    }
  }
}

interface Work {
  owner: CreatorId | 'company';
  subject: string;
  published: number;
  level?: Judgement['level'];
  cost: number;
  channel: Channel;
  sale: Sale;
}

function publish(
  creator: Creator,
  day: number,
  transfers: WorldTransfer[],
  news: News[],
): Work | undefined {
  const tutorial = creator.id === 'blogA';
  const cost = tutorial ? 2400 : 1600;
  if (day - creator.published >= (tutorial ? 8 : 6) || !creator.published) {
    if (creator.cash >= cost) {
      creator.cash -= cost;
      creator.published = day;
      transfers.push(transfer(day, 'production', creator.id, 'services', cost, creator.id));
      const series = tutorial
        ? [
            '新一期实测已发布，这次对照修图工具的导出效果。',
            '只救一张逆光照，免费插件够用吗？这期把修前修后的脸放大给你看。',
            '一张眨眼，一张笑得好。今天拿同一组连拍，演示怎么挑底片、换表情。',
            '交片前我会抽查第一张、中间一张和最后一张。这期演示批量导出后怎么查漏片。',
          ]
        : [
            '本期城市散步更新了，附沿线拍摄机位和末班车时间。',
            '从海湾站走到旧码头，沿途拍了三个合影机位。最后一个能把渡船也装进画面。',
            '这次在青柠咖啡歇脚。隔着玻璃拍街景，怎么避开自己的倒影？试给你看。',
            '坐一站慢车去看灯塔。视频最后留了张路线图，想赶落日的记得截屏。',
            '月底翻相册，最喜欢的还是旧码头那张。今天带大家沿原路走一遍，看看换个角度能拍到什么。',
          ];
      const episode = Math.floor((day - 1) / (tutorial ? 8 : 6));
      news.push({
        author: creator.id,
        channel: 'video',
        text:
          series[episode] ??
          (tutorial
            ? `修图实测第 ${episode + 1} 期 · 这回拿${['合影', '逆光人像', '证件照', '夜景'][episode % 4]}测试导出效果。欢迎带着样片来试。`
            : `澄湾散步第 ${episode + 1} 期 · 今天从${['青柠咖啡', '海湾站', '东屿岛', '旧码头'][episode % 4]}出发，沿海岸线找拍照机位。`),
      });
    }
  }
  if (creator.published)
    return {
      owner: creator.id,
      subject: tutorial ? 'photo' : 'life',
      published: creator.published,
      cost,
      channel: 'video',
      sale: emptySale(creator.published),
    };
}

function recommend(works: Work[], day: number) {
  // 一个账号的同题材作品共享一个推荐位置。旧作仍有搜索流量。
  const slots = new Map<string, { work: Work; weight: number }>();
  for (const work of works) {
    const key = work.owner + ':' + work.subject;
    const age = day - work.published;
    const freshness = 0.55 + 0.45 / (1 + age / 6);
    const weight = Math.sqrt(work.cost) * freshness * (work.channel === 'video' ? 1 : 0.58);
    if (weight > (slots.get(key)?.weight ?? 0)) slots.set(key, { work, weight });
  }
  return [...slots.values()];
}

function shareAds(
  state: DemandState,
  day: number,
  heat: Record<Channel, number>,
  works: Work[],
  transfers: WorldTransfer[],
) {
  const slots = recommend(works, day);
  const total = slots.reduce((sum, slot) => sum + slot.weight, 0);
  const audience = 22000 + 240 * heat.video;
  const views = slots.map(({ work: { sale, cost, level }, weight }) => {
    sale.reach = Math.floor((audience * weight) / total);
    // 只影响看完比例，保留原有上限。推荐流量和广告预算完全由平台计算。
    const rate = Math.min(0.68, 0.32 + cost / 20000);
    const qualified = Math.floor(
      sale.reach * Math.min(0.68, rate + (judgementImpact.content / 100) * (level ?? 0)),
    );
    sale.followers = Math.floor(qualified / 60);
    return qualified;
  });
  const watched = views.reduce((a, b) => a + b, 0);
  const paid = Math.min(state.adBudget, Math.floor(watched / 12));
  if (!paid) return;
  state.adBudget -= paid;
  const fee = transfer(day, 'advertising', 'advertisers', 'platform', paid, 'platform');
  transfers.push(fee);
  for (const [i, { work }] of slots.entries()) {
    const { owner, sale } = work;
    sale.income = Math.floor((paid * 0.75 * views[i]!) / watched);
    if (!sale.income) continue;
    transfers.push({
      ...transfer(day, 'share', 'platform', owner, sale.income, `${owner}:${sale.project}`),
      reference: fee.id,
    });
    const creator = state.creators.find((c) => c.id === owner);
    if (creator) creator.cash += sale.income;
  }
}

export function workKey(p: Project) {
  return (
    'work:' +
    p.description
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, '')
  );
}

export function workSubject(text: string) {
  return /散步|探店|旅行|路线|租房|生活/.test(text) ? 'life' : topicOf(text);
}

function addListings(
  { listings, allPublished = listings, effects }: DemandInput,
  products: Product[],
  works: Work[],
) {
  const firstPublished = new Map<string, number>();
  for (const p of allPublished) {
    if (p.kind !== 'content') continue;
    const key = workKey(p);
    firstPublished.set(key, Math.min(p.due, firstPublished.get(key) ?? p.due));
  }
  const copies = new Set<string>();
  const sorted = [...listings].sort((a, b) => a.due - b.due || a.id - b.id);
  return sorted.map((p) => {
    const sale = emptySale(p.id);
    const item = {
      owner: 'company' as const,
      cost: p.cost,
      channel: p.channel,
      sale,
      level: effects?.get(p.id) ?? 0,
    };
    const text = p.title + ' ' + p.description;
    if (p.kind === 'content') {
      // 跨平台重发同一稿不重置首发日期。
      const key = workKey(p);
      if (copies.has(key)) return sale;
      copies.add(key);
      const subject = workSubject(text);
      works.push({ ...item, published: firstPublished.get(key) ?? p.due, subject });
    } else {
      const topic = topicOf(text);
      const { group, batch } = capabilities(p);
      const key = [topic, group, batch, p.price, p.cost].join(':');
      if (copies.has(key)) return sale;
      copies.add(key);
      products.push({ ...item, topic, group, batch, price: p.price });
    }
    return sale;
  });
}

function dailyNews(day: number, release: number, products: Product[], works: Work[]): News {
  if (day < release)
    return {
      author: 'forum',
      channel: 'forum',
      text:
        [
          '开源修图插件还在测试。有人想把几张连拍拼成一张合影，单张修复做不到。',
          '有人和我一样等着修毕业照吗？插件还没过测试，班长已经来催原图了。',
          '刚看了开源项目，还在测试。我只想修一张逆光照，打算再等等。',
        ][day - 2] ?? '开源修图插件还在测试，首版只支持单张修复。',
    };
  if (day === 8 || day === 21)
    return {
      author: 'press',
      channel: 'forum',
      text:
        day === 8
          ? '毕业照修图询价比首周少了。免费插件能修单张，影楼仍在找能整批交片的工具。'
          : '毕业合影高峰已过，个人修图询价明显回落。还在接活的工作室可以留意这几天的交片委托。',
    };
  const tools = products.filter((p) => p.topic === 'photo');
  if (day > monthDays) {
    if (day === monthStart(day)) {
      return {
        author: 'press',
        channel: 'forum',
        text: `第 ${day} 天，新一批影楼订单开始询价，澄湾人才网也已开放本月首批委托。`,
      };
    }
    if (day % 3 === 1 || (day % 3 === 0 && tools.length)) {
      const total = tools.length;
      const bulk = tools.filter((p) => p.batch).length;
      return {
        author: 'forum',
        channel: 'forum',
        text:
          day % 3 === 0
            ? `第 ${day} 天修图比价 · 在售 ${total} 款，最低 ${Math.min(...tools.map((p) => p.price))} 元，支持批处理的有 ${bulk} 款。`
            : `第 ${day} 天交片互助 · ${['婚礼跟拍', '同学会', '全家福', '演出合照'][day % 4]}拍了一大批，大家怎么挑出每个人都睁眼的那张？`,
      };
    }
  }
  if (day % 3 === 0 && tools.length) {
    const price = Math.min(...tools.map((p) => p.price));
    const quotes: Record<number, string> = {
      6: `付费修图工具最低 ${price} 元。只修一张的话，大家试过新出的免费插件了吗？`,
      9: `今天看到 ${tools.length} 款付费工具。挑合影软件时，记得带上同一机位的两张连拍去试。`,
      12: `修图软件 ${price} 元起。想省下这笔钱的同学，先看看免费插件能不能处理手里的照片。`,
      15: `月中过来比个价。现在有 ${tools.length} 款修图软件在卖，最便宜的 ${price} 元。哪款适合全班合影？`,
      18: `刚整理了在售的修图工具，${tools.filter((p) => p.batch).length} 款支持批量处理。赶交片的可以先看这项。`,
      24: `今天付费修图最低 ${price} 元。为了修一张照片，大家会买工具还是用免费的？`,
      27: `在售的 ${tools.length} 款修图工具里，${tools.filter((p) => p.group).length} 款能合成多人表情，单张插件帮不上这个忙。`,
      30: `月底最后看一眼价签，修图软件 ${price} 元起。毕业照都交完了，你们还会拿它修什么？`,
    };
    return {
      author: 'forum',
      channel: 'forum',
      text: quotes[day] ?? `今天在售的付费修图工具有 ${tools.length} 款，最低 ${price} 元。`,
    };
  }
  if (day % 3 === 1) {
    const questions = [
      '免费插件能修单张了。我们班长说手里有一整组连拍，哪款工具能挑出每个人最自然的表情？',
      '毕业照要冲印大幅的，预览看着清楚就够吗？想先看一张导出的原图。',
      '店里攒了一批毕业照要交。有没有用过批量导出的，文件名和原片能一一对上吗？',
      '免费插件修单张挺方便，轮到全班合影就卡住了。大家怎么处理前后排轮流眨眼？',
      '旧码头逆光那张我用免费插件修好了。剩下的连拍想拼成一张，有合影工具的教程吗？',
      '接到一批相册排版的活，最怕漏片。批量导出以后你们怎么核对张数？',
      '毕业照交完了，准备整理旅拍照。只挑几张修一修，免费插件够用吗？',
      '给沿街小店拍了一组商品照，想一次导出全套。有人拿修合影的工具做过批处理吗？',
      '月底整理相册，只想修一张海边的全家福。免费插件和付费软件的导出效果差在哪儿？',
    ];
    return {
      author: 'forum',
      channel: 'forum',
      text: questions[(day - 4) / 3] ?? '修一张照片可以用免费插件，整组合影大家用什么工具？',
    };
  }
  const reach = works.reduce((sum, w) => sum + w.sale.reach, 0);
  const active = works.filter((w) => w.sale.reach > 0);
  const summaries: Record<number, string> = {
    5: `今天的作品共触达 ${reach} 人次。新发布的单张修复插件，你最想看哪种实测？`,
    11: `今天有 ${active.length} 部作品获得推荐，合计触达 ${reach} 人次。你更想看合影教程还是单张修复实测？`,
    14: `本日推荐共触达 ${reach} 人次。周末打算出门拍照？先收藏一条澄湾散步路线吧。`,
    17: `创作区今天有 ${active.length} 部作品获得曝光，合计触达 ${reach} 人次。`,
    20: `今天的推荐里有 ${active.filter((w) => day - w.published >= 7).length} 部作品已上线至少一周。新老作品共触达 ${reach} 人次。`,
    23: `今日作品触达 ${reach} 人次。毕业季接近尾声，你还想看哪些修图技巧？`,
    26: `今天进入推荐的 ${active.length} 部作品共触达 ${reach} 人次。最近收藏的教程，跟着做过几次？`,
    29: `月末还有 ${active.length} 部作品在推荐里，今天合计触达 ${reach} 人次。下个月想看哪条城市路线？`,
  };
  return {
    author: 'video',
    channel: 'video',
    text: summaries[day] ?? `第 ${day} 天，创作区作品共触达 ${reach} 人次。`,
  };
}

/** 只更新本局私有市场状态，项目与公司账本由调用方根据当日结果登记。 */
export function settleDemand(state: DemandState, input: DemandInput) {
  const { day, seed } = input;
  const transfers: WorldTransfer[] = [];
  const news: News[] = [];
  const release = 3 + Math.floor(draw(seed, 'plugin:tests') * 3);
  const heat = {
    forum: 50 + Math.floor(draw(seed, 'forum:' + day) * 46),
    video: 50 + Math.floor(draw(seed, 'video:' + day) * 46),
  };
  const products: Product[] = [];
  state.rivals.sort((a, b) => a.id.localeCompare(b.id));
  state.creators.sort((a, b) => a.id.localeCompare(b.id));
  // 仅每月的需求节奏与平台预算更新。首发日、竞品余额、在途退款按绝对日延续。
  if (day > 1 && day === monthStart(day)) state.adBudget = monthlyAdBudget;
  if (day === release)
    news.push({
      author: 'press',
      channel: 'forum',
      text: '开源修图插件通过测试，单张修复现已免费。合影多帧合成和批处理仍需另找工具。',
    });
  for (const rival of state.rivals) {
    const product = rivalProduct(rival, day, transfers, news);
    if (product) products.push(product);
  }
  if (day === 1 && products.length === 2)
    news.push({
      author: 'press',
      channel: 'forum',
      text: '两款修图软件在售，开源插件正在测试单张修复。影楼还在找批量导出工具。',
    });
  const works: Work[] = [];
  for (const creator of state.creators) {
    const work = publish(creator, day, transfers, news);
    if (work) works.push(work);
  }
  const sales = addListings(input, products, works);
  trade(input, products, heat, release, transfers);
  shareAds(state, day, heat, works, transfers);
  if (!news.length) news.push(dailyNews(day, release, products, works));
  for (const rival of state.rivals) {
    closeRival(
      rival,
      day,
      transfers,
      products.find((p) => p.owner === rival.id),
    );
  }
  return {
    sales,
    transfers,
    heat,
    news: news.slice(0, 2),
    openSource: day >= release,
    rivals: state.rivals.map(({ active, price, score }) => ({ active, price, score })),
  };
}
