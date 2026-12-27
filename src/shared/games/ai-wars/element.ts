import type { Spec, Build, Context } from './types.ts';
import type { Fighter, Device } from './engine.ts';

const online = (p: Fighter) => p.zone.filter((d) => !d.offline && d.hp > 0);
const agents = (p: Fighter) => online(p).filter((d) => d.card.kind === 'Agent').length;
const lowest = (p: Fighter): Device | undefined => p.zone.slice().sort((a, b) => a.hp - b.hp)[0];
const quota = (p: Fighter) => p.marks.额度 || 0;
function grant({ g, i, p, c }: Context) {
  p.marks.额度 = Math.min(3, quota(p) + 1);
  g.log(i, c.title + ' · 额度 ' + quota(p) + '/3');
}
const claw = (_: Fighter, q: Fighter) => (q.ember >= 2 ? 4 : 2);
const merge = (p: Fighter) => 2 + 2 * agents(p);
const invoice = (p: Fighter) => 3 + 2 * quota(p);
const followUp = (p: Fighter) => (p.ulted ? 5 : 3);

// A symbol is lit by a successful resolution or a deployment from hand.
// Each symbol has its own public mark. Copies cannot inflate the collection.
const symbols: Record<string, string> = {
  'Gemini-31': '氢',
  'Gemini-32': '氦',
  'Gemini-33': '碳',
  'Gemini-34': '氖',
  'Gemini-35': '氩',
  'Gemini-36': '钛',
};
export const litElements = (p: Fighter) => Object.values(symbols).filter((k) => p.marks[k]);
const count = (p: Fighter) => litElements(p).length;
function light({ g, i, p, c }: Context) {
  const key = symbols[c.id]!;
  if (p.marks[key]) return;
  p.marks[key] = 1;
  g.log(i, '点亮' + key + ' · 元素周期表 ' + count(p) + '/6');
}
const spectrum = (p: Fighter) => (count(p) === 6 ? 10 : 2 + count(p));
const sample = (p: Fighter, id: string) => (p.marks[symbols[id]!] ? 30 : 62);
const workspaces = (p: Fighter) => (online(p).length === 3 ? 7 : 2 + online(p).length);
const elementHint = '每种元素只点亮一次，持续整局。元素牌正常结算或上线后才点亮。';
function* fetchCard({ g, i, p, c }: Context, accept: (id: string, kind: string) => boolean) {
  const index = p.pile.findIndex((card) => accept(card.id, card.kind));
  if (index < 0) {
    yield* g.draw(i);
    return;
  }
  const card = p.pile.splice(index, 1)[0]!;
  p.hand.push(card);
  g.logSearch(i, c.title, card);
}

export const cards: Spec[] = [
  {
    id: 'GPT-31',
    title: '打个火星',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。若目标是角色，再附加 2 层余烬。',
    score: (_, q) => (q.ember ? 43 : 69),
    damage: 2,
    *resolve({ g, o, c, target, extra }) {
      yield* g.strike(o, 2 + extra, c.title, target);
      if (!target && g.winner === null) g.ignite(o, 2, c.title);
    },
  },
  {
    id: 'GPT-32',
    title: '龙焰引爆',
    cost: 3,
    kind: '攻击',
    effect: '打 2 点。若目标是角色，消耗其全部余烬，每层多打 1 点。',
    detail: '先计算角色被动，再移除余烬。选设备时不消耗余烬，也没有这笔额外伤害。',
    score: (_, q) => (q.ember > 1 ? 91 : 26),
    damage: (_, q) => 2 + q.ember,
    *resolve({ g, o, q, c, target, extra }) {
      const n = target ? 0 : q.ember;
      if (n) {
        q.ember = 0;
        g.log(o, c.title + ' · 消耗 ' + n + ' 层余烬');
      }
      yield* g.strike(o, 2 + n + extra, c.title, target);
    },
  },
  {
    id: 'GPT-33',
    title: '预热上下文',
    cost: 1,
    kind: '技巧',
    effect: '给敌方角色附加 1 层余烬。摸 1 张牌。',
    score: (_, q) => (q.ember ? 31 : 70),
    *resolve({ g, o, i, c }) {
      g.ignite(o, 1, c.title);
      yield* g.draw(i);
    },
  },
  {
    id: 'GPT-34',
    title: '灼热龙爪',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。若敌方角色有至少 2 层余烬，改为打 4 点。',
    detail: '即使本次打的是设备，也看敌方角色身上的余烬层数。',
    score: (p, q) => (claw(p, q) === 4 ? 87 : 21),
    damage: claw,
    *resolve({ g, o, p, q, c, target, extra }) {
      yield* g.strike(o, claw(p, q) + extra, c.title, target);
    },
  },
  {
    id: 'GPT-35',
    title: '逆鳞',
    cost: 2,
    kind: '硬件',
    guard: true,
    effect: '【护主】【报废】给敌方角色附加 2 层余烬。',
    score: (p) => (p.hp <= 10 ? 84 : 48),
    broken({ g, o, c }) {
      g.ignite(o, 2, c.title);
    },
  },
  {
    id: 'GPT-36',
    title: '结对编程',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。若己方有在线 Agent，改为打 3 点。',
    damage: (p) => (agents(p) ? 3 : 1),
    score: (p) => (agents(p) ? 74 : 29),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, (agents(p) ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'GPT-37',
    title: 'Codex',
    cost: 1,
    kind: 'Agent',
    uses: 3,
    effect: '【限次 3】【闲时 1】打耐久最低的敌方设备 2 点。若没有，打敌方角色 1 点。',
    detail: '同耐久时优先选择运行区里靠前的设备。可以命中断电设备。',
    score: 82,
    *idle({ g, p, q, i, o, c, self }) {
      if (p.ap < 1) return;
      const d = lowest(q);
      g.use(i, self, '自动执行');
      yield* g.strike(o, d ? 2 : 1, c.title, d);
    },
  },
  {
    id: 'GPT-38',
    title: 'ChatGPT',
    cost: 2,
    kind: 'Agent',
    effect: '【上线】摸 1 张牌。【监听 2】你回复 1 点生命。',
    score: 64,
    *enter({ g, i }) {
      yield* g.draw(i);
    },
    *watch({ g, i, c }) {
      yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'GPT-39',
    title: '合并请求',
    cost: 3,
    kind: '攻击',
    effect: '打 2 点。每个己方在线 Agent 再加 2 点。',
    score: (p) => (agents(p) > 1 ? 93 : agents(p) ? 58 : 14),
    damage: merge,
    *resolve({ g, p, o, c, target, extra }) {
      yield* g.strike(o, merge(p) + extra, c.title, target);
    },
  },
  {
    id: 'GPT-40',
    title: '创建工作区',
    cost: 1,
    kind: '技巧',
    effect: '将牌库中第一张 Agent 加入手牌。若没有，改为摸 1 张牌。',
    score: (p) => (agents(p) ? 35 : 68),
    *resolve(ctx) {
      yield* fetchCard(ctx, (_, kind) => kind === 'Agent');
    },
  },
  {
    id: 'GPT-41',
    title: 'Tibo 发重置卡',
    cost: 1,
    kind: '技巧',
    effect: '清除技能冷却，获得 1 点临时算力。仅在技能冷却中可用。每回合限一次。',
    detail: '技能用完可在同一回合再次发动，仍需支付技能费用。没有重置角色被动或设备次数。',
    can: (p) => (p.cool ? '' : '技能尚未进入冷却'),
    score: (p) => (p.energy >= 1 ? 81 : 0),
    resolve({ g, i, p, c }) {
      p.cool = 0;
      p.bonus++;
      g.log(i, c.title + ' · 技能就绪，临时算力 +1');
    },
  },
  {
    id: 'GPT-42',
    title: 'Plus 月卡',
    cost: 1,
    kind: '设备',
    uses: 3,
    effect: '【限次 3】自己回合开始时，若额度未满，获得 1 点额度。上限 3 点。',
    score: (p) => (quota(p) < 2 ? 79 : 19),
    start(ctx) {
      if (quota(ctx.p) >= 3) return;
      grant(ctx);
      ctx.g.use(ctx.i, ctx.self, '发放额度');
    },
  },
  {
    id: 'GPT-43',
    title: '免费试用',
    cost: 1,
    kind: '技巧',
    effect: '获得 1 点额度，上限 3 点。摸 1 张牌。',
    detail: '额度不会在回合结束时清空，月卡被拆掉后也保留。',
    score: (p) => (quota(p) < 3 ? 61 : 22),
    *resolve(ctx) {
      grant(ctx);
      yield* ctx.g.draw(ctx.i);
    },
  },
  {
    id: 'GPT-44',
    title: '月底清账',
    cost: 4,
    kind: '攻击',
    effect: '消耗全部额度，打 3 点。每消耗 1 点额度，再加 2 点。',
    damage: invoice,
    score: (p) => (quota(p) === 3 ? 95 : quota(p) === 2 ? 66 : 19),
    *resolve({ g, i, p, o, c, target, extra }) {
      const hit = invoice(p);
      g.log(i, c.title + ' · 消耗 ' + quota(p) + ' 点额度');
      p.marks.额度 = 0;
      yield* g.strike(o, hit + extra, c.title, target);
    },
  },
  {
    id: 'GPT-45',
    title: '按量付费',
    cost: 0,
    kind: '技巧',
    effect: '消耗 1 点额度，获得 1 点临时算力并摸 1 张牌。每回合限一次。',
    can: (p) => (quota(p) ? '' : '需要 1 点额度'),
    score: (p) => (p.hand.some((c) => c.id === 'GPT-44') ? 0 : p.energy < 2 ? 51 : 17),
    *resolve({ g, i, p, c }) {
      p.marks.额度 = (p.marks.额度 ?? 1) - 1;
      p.bonus++;
      g.log(i, c.title + ' · 额度 −1，临时算力 +1');
      yield* g.draw(i);
    },
  },
  {
    id: 'GPT-46',
    title: '再吹一口',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。若本回合发动过技能，改为打 5 点。',
    damage: followUp,
    score: (p) => (p.ulted ? 84 : 25),
    *resolve({ g, p, o, c, target, extra }) {
      yield* g.strike(o, followUp(p) + extra, c.title, target);
    },
  },

  {
    id: 'Gemini-31',
    title: 'Hydrogen · 氢',
    cost: 2,
    kind: '攻击',
    effect: '点亮氢。打 2 点。若这是本回合第 3 张主动牌，改为打 4 点。',
    detail: elementHint,
    damage: (p) => (p.actions === 2 ? 4 : 2),
    score: (p) => (p.actions === 2 ? 88 : sample(p, 'Gemini-31')),
    *resolve(ctx) {
      const { g, o, p, c, target, extra } = ctx;
      light(ctx);
      yield* g.strike(o, (p.actions === 3 ? 4 : 2) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-32',
    title: 'Helium · 氦',
    cost: 1,
    kind: '技巧',
    effect: '点亮氦。摸 1 张牌。本回合下一张技巧少花 1 费，最低 0 费。',
    detail: elementHint,
    score: (p) =>
      p.hand.some((c) => c.kind === '技巧' && c.id !== 'Gemini-32') ? 72 : sample(p, 'Gemini-32'),
    *resolve(ctx) {
      light(ctx);
      ctx.p.discount++;
      ctx.g.log(ctx.i, '氦 · 下一张技巧少花 1 费');
      yield* ctx.g.draw(ctx.i);
    },
  },
  {
    id: 'Gemini-33',
    title: 'Carbon · 碳',
    cost: 1,
    kind: '攻击',
    effect: '点亮碳。打 1 点。若本回合此前打过主动牌，再摸 1 张。',
    detail: elementHint,
    score: (p) => (p.actions ? 63 : 24),
    damage: 1,
    *resolve(ctx) {
      const { g, o, p, i, c, target, extra } = ctx;
      light(ctx);
      yield* g.strike(o, 1 + extra, c.title, target);
      if (g.winner === null && p.actions > 1) yield* g.draw(i);
    },
  },
  {
    id: 'Gemini-34',
    title: 'Neon · 氖',
    cost: 1,
    kind: '技巧',
    effect: '点亮氖。对敌方角色打 1 点。【首发】摸 1 张牌。',
    detail: elementHint,
    score: (p) => (p.actions ? sample(p, 'Gemini-34') : 76),
    *resolve(ctx) {
      const { g, o, i, p, c } = ctx;
      light(ctx);
      yield* g.damage(o, 1, c.title);
      if (g.winner === null && p.actions === 1) yield* g.draw(i);
    },
  },
  {
    id: 'Gemini-35',
    title: 'Argon · 氩',
    cost: 1,
    kind: '技巧',
    effect: '点亮氩。回复 2 点生命。',
    detail: elementHint + '满血也可以点亮氩。',
    score: (p) => (p.hp <= 15 ? 76 : p.marks.氩 ? 10 : 52),
    *resolve(ctx) {
      light(ctx);
      yield* ctx.g.heal(ctx.i, 2, ctx.c.title);
    },
  },
  {
    id: 'Gemini-36',
    title: 'Titanium · 钛',
    cost: 2,
    kind: '硬件',
    guard: true,
    effect: '【上线】点亮钛。【护主】【报废】摸 1 张牌。',
    detail: elementHint + '钛离场后仍然亮着。',
    score: (p) => (!p.marks.钛 || p.hp < 11 ? 80 : 40),
    enter(ctx) {
      light(ctx);
    },
    *broken({ g, i }) {
      yield* g.draw(i);
    },
  },
  {
    id: 'Gemini-37',
    title: '元素周期表',
    cost: 3,
    kind: '攻击',
    effect: '打 2 点，每种已点亮的元素加 1 点。集齐 6 种时改为打 10 点。',
    detail: '氢、氦、碳、氖、氩、钛各计一次。攻击后保留全部已点亮的元素。',
    damage: spectrum,
    score: (p) => (count(p) === 6 ? 99 : count(p) >= 4 ? 63 : 10),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, spectrum(p) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-38',
    title: '补全周期表',
    cost: 1,
    kind: '技巧',
    effect: '从牌库拿到第一张未点亮的元素牌。若没有，改为摸 1 张。',
    detail: '加入手牌时不会点亮元素，要把它打出来才行。',
    score: (p) => (count(p) < 6 ? 67 : 23),
    *resolve(ctx) {
      yield* fetchCard(ctx, (id) => !!symbols[id] && !ctx.p.marks[symbols[id]!]);
    },
  },
  {
    id: 'Gemini-39',
    title: '插一句！',
    cost: 0,
    kind: '技巧',
    effect: '本回合已打过主动牌才能使用。摸 1 张牌。每回合限一次。',
    can: (p) => (p.actions ? '' : '请先打出其他主动牌'),
    score: (p) => (p.actions === 1 ? 82 : 69),
    *resolve({ g, i }) {
      yield* g.draw(i);
    },
  },
  {
    id: 'Gemini-40',
    title: '猫猫三连',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。若这是本回合第 3 张或更晚的主动牌，改为打 4 点。',
    damage: (p) => (p.actions >= 2 ? 4 : 2),
    score: (p) => (p.actions >= 2 ? 85 : 19),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, (p.actions >= 3 ? 4 : 2) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-41',
    title: '我还没说完！',
    cost: 1,
    kind: '技巧',
    effect: '摸 1 张牌。若这是本回合第 3 张主动牌，获得 1 点临时算力。',
    score: (p) => (p.actions === 2 ? 94 : 31),
    *resolve({ g, i, p, c }) {
      yield* g.draw(i);
      if (p.actions === 3 && g.winner === null) {
        p.bonus++;
        g.log(i, c.title + ' · 临时算力 +1');
      }
    },
  },
  {
    id: 'Gemini-42',
    title: '猫的底层代码',
    cost: 2,
    kind: '架构',
    effect: '自己回合结束时，若本回合打出至少 3 张主动牌，对敌方角色打 2 点。',
    score: 73,
    *idle({ g, o, p, c }) {
      if (p.actions >= 3) yield* g.damage(o, 2, c.title);
    },
  },
  {
    id: 'Gemini-43',
    title: 'Antigravity',
    cost: 2,
    kind: 'Agent',
    uses: 3,
    effect: '【限次 3】自己回合开始时，本回合下一张技巧少花 1 费，最低 0 费。',
    detail: '发放减费时消耗一次。若本回合没有打出技巧，折扣在回合末失效。',
    score: (p) => (p.turn <= 5 ? 75 : 43),
    start({ g, i, p, self }) {
      p.discount++;
      g.use(i, self, '下一张技巧少花 1 费');
    },
  },
  {
    id: 'Gemini-44',
    title: '工作区切换',
    cost: 1,
    kind: '技巧',
    effect: '摸 1 张牌。若己方有在线 Agent，改为摸 2 张。',
    score: (p) => (agents(p) ? 70 : 26),
    *resolve({ g, i, p }) {
      yield* g.draw(i, agents(p) ? 2 : 1);
    },
  },
  {
    id: 'Gemini-45',
    title: '自动构建',
    cost: 1,
    kind: '设备',
    effect: '【监听 2】打耐久最低的敌方设备 2 点。若没有，打敌方角色 1 点。',
    detail: '目标耐久相同时，优先处理运行区靠前的设备。可以命中断电设备。',
    score: (_, q) => (q.zone.length ? 83 : 48),
    *watch({ g, o, q, c }) {
      const d = lowest(q);
      if (d) yield* g.strike(o, 2, c.title, d);
      else yield* g.damage(o, 1, c.title);
    },
  },
  {
    id: 'Gemini-46',
    title: '多窗口协同',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。每有一个己方在线设备加 1 点。三台在线时改为打 7 点。',
    damage: workspaces,
    score: (p) => (online(p).length >= 2 ? 88 : 34),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, workspaces(p) + extra, c.title, target);
    },
  },
];

const pairs = (...ids: number[]) => ids.flatMap((id) => [id, id]);
export const builds: Build[] = [
  {
    hero: 'GPT',
    name: '白龙点火',
    style: '余烬快攻',
    plan: '用小火留住余烬，等灼热龙爪吃到加伤，再用龙焰引爆收尾。要抢伤害时先开技能。',
    mulligan: '留预热上下文、打个火星、灼热龙爪。遇到护主多的对手可留拆机回收。',
    combo: '4 费先发动「我就轻轻吹一下！」打 2 点并挂 2 层余烬，再用灼热龙爪打 4＋1 点，共 7 点。',
    counter: '先部署护主，挡住攻击牌的首段加伤。应对优先留给灼热龙爪或龙焰引爆。',
    core: ['GPT-33', 'GPT-34', 'GPT-32'],
    own: pairs(21, 22, 31, 32, 33, 34, 35, 38, 41, 46),
    neutral: [1, 1, 7, 7, 12, 12, 18, 18, 31, 34],
  },
  {
    hero: 'GPT',
    name: '双人编程',
    style: '机房控场',
    plan: '用创建工作区找 Agent，分两回合部署。Codex 留 1 费拆设备，ChatGPT 靠对方多出牌回血。',
    mulligan: '留创建工作区、结对编程和 Codex。有 Codex 时可留 ChatGPT，换走多余的设备。',
    combo: 'Codex 和 ChatGPT 都在线时，4 费打结对编程 3 点、合并请求 6 点，合计 9 点。',
    counter: '优先拆 Agent。让其中一台断电，就能把合并请求的基础伤害从 6 降到 4。',
    core: ['GPT-37', 'GPT-38', 'GPT-39'],
    own: pairs(21, 22, 31, 33, 35, 36, 37, 38, 39, 40),
    neutral: [7, 7, 12, 12, 19, 19, 31, 31, 33, 34],
  },
  {
    hero: 'GPT',
    name: 'Tibo 又发卡了',
    style: '额度爆发',
    plan: '用 Plus 月卡和免费试用攒满 3 点额度，留给月底清账。按量付费能应急，但会降低终结伤害。',
    mulligan: '优先留 Plus 月卡、免费试用和打个火星。没有攒额度的牌就先换走月底清账。',
    combo:
      '4 费先开技能打 2，花 1 费打 Tibo 发重置卡，获得 1 临时算力，再开技能打 2，挂满 3 层余烬。',
    counter: '尽早拆 Plus 月卡，或断电拖慢发放。看到 3 点额度时留护主，别让月底清账直击角色。',
    core: ['GPT-42', 'GPT-41', 'GPT-44'],
    own: pairs(21, 31, 32, 35, 41, 42, 43, 44, 45, 46),
    neutral: [7, 7, 12, 12, 15, 15, 35, 35, 38, 38],
  },
  {
    hero: 'Gemini',
    name: '猫猫抢答',
    style: '低费连击',
    plan: '先打「氖」，接「老吴！」占第 2 张，第 3 张用「氢」或「猫猫三连」打 4 点并摸牌。技能冷却时用「插一句！」过渡。',
    mulligan: '留我知道我知道！、插一句！、Hydrogen · 氢和猫猫三连。起手有攻击牌再留技巧。',
    combo: '后手第一回合打「临时算力」，接「老吴！」，再花 2 费打「猫猫三连」，打 4 点并摸 1 张。',
    counter: '监听 2 能提前拦截这套三连。把应对留到最后，避免提前触发哈——！的追问。',
    core: ['Gemini-21', 'Gemini-39', 'Gemini-40'],
    own: pairs(21, 22, 31, 32, 33, 34, 39, 40, 41, 42),
    neutral: [1, 1, 4, 4, 7, 7, 12, 12, 17, 34],
  },
  {
    hero: 'Gemini',
    name: '元素周期表',
    style: '收集终结',
    plan: '打出氢、氦、碳、氖、氩、钛，点亮的元素整局保留。先打手里的元素，再补全周期表找缺项。',
    mulligan: '保留不同元素，优先 Helium · 氦和 Neon · 氖，重复元素换掉。缺牌时留补全周期表。',
    combo: '已经亮了 5 种，只差氩时，花 1 费打 Argon · 氩回血，再花 3 费打元素周期表造成 10 点。',
    counter: '用请求超时阻止技巧点亮元素。看到对手集齐六种，优先用护主挡住终结攻击。',
    core: ['Gemini-32', 'Gemini-38', 'Gemini-37'],
    own: pairs(31, 32, 33, 34, 35, 36, 37, 38, 39, 43),
    neutral: [7, 7, 12, 12, 15, 15, 18, 18, 19, 19],
  },
  {
    hero: 'Gemini',
    name: '反重力工作台',
    style: '自动化控场',
    plan: '让 Antigravity 提供折扣，自动构建压制对手的设备，保持三格在线，等多窗口协同出手。',
    mulligan: '优先留自动构建、Antigravity 和一张 1 费攻击。已有 Agent 时可留工作区切换。',
    combo: '三台在线且有 Antigravity 折扣时，0 费工作区切换摸 2 张，再花 2 费打多窗口协同 7 点。',
    counter: '尽早拆掉 Antigravity，减少免费技巧。先用第二张牌处理自动构建，就能阻止监听。',
    core: ['Gemini-43', 'Gemini-45', 'Gemini-46'],
    own: pairs(21, 22, 33, 36, 41, 42, 43, 44, 45, 46),
    neutral: [1, 1, 4, 4, 12, 12, 17, 18, 19, 19],
  },
];
