import type { Spec, Build, Context } from './types.ts';
import type { Device, Fighter } from './engine.ts';

const quota = (p: Fighter) => p.marks.额度 ?? 0;
const alone = (p: Fighter) => p.zone.length === 1;
const release = (p: Fighter, q: Fighter) =>
  !q.zone.length && p.zone.some((d) => d.card.kind === 'Agent' && !d.offline && d.hp > 0) ? 5 : 3;
const grantCache = ({ p, g, i, c }: Context) => {
  p.cache = Math.min(4, p.cache + 1);
  g.log(i, c.title + ' · 缓存 ' + p.cache + '/4');
};
function grantCredit({ p, g, i, c }: Context) {
  p.marks.额度 = Math.min(3, quota(p) + 1);
  g.log(i, c.title + ' · 额度 ' + quota(p) + '/3');
}
// Check the original target before the strike. Breaking another device as a
// side effect never earns a reward. Scrap resolves first, even on lethal.
function* salvage(ctx: Context, damage: number) {
  const { g, q, o, target, extra, c } = ctx;
  const present = target && target.hp > 0 && q.zone.includes(target);
  yield* g.strike(o, damage + extra, c.title, target);
  return !!(present && target.hp === 0 && !q.zone.includes(target) && g.winner === null);
}
function priority(d: Device) {
  return (
    (d.offline ? 0 : 4) + (d.guard ? 6 : 0) + (d.countdown === 1 ? 9 : 0) + 2 * d.progress + d.hp
  );
}
export const cards: Spec[] = [
  {
    id: 'DeepSeek-51',
    title: '堂食还是打包',
    cost: 1,
    kind: '技巧',
    effect: '【分支】回复 2 点生命，或获得 1 点缓存并摸 1 张牌。',
    detail: '缓存上限 4 点。可以先用缓存抵扣牌费，再选打包补回来。',
    score: (p) => (p.hp <= 15 || p.debt ? 84 : p.cache < 2 ? 71 : 32),
    *resolve(ctx) {
      const { g, p, i, c } = ctx;
      const hungry =
        p.hp < 20 && (p.hp <= 16 || p.debt > 0 || p.hand.some((x) => x.id === 'DeepSeek-08'));
      const [mode] = yield* g.choose(
        i,
        c.title,
        [
          { label: '堂食', info: '回复 2 点生命。当前生命 ' + p.hp + '/20。' },
          { label: '打包', info: '获得 1 点缓存并摸 1 张牌。当前缓存 ' + p.cache + '/4。' },
        ],
        [hungry ? 0 : 1],
        '选一项结算。',
      );
      if (mode === 0) {
        yield* g.heal(i, 2, c.title);
        return;
      }
      grantCache(ctx);
      yield* g.draw(i);
    },
  },
  {
    id: 'DeepSeek-52',
    title: '拆机煮饭',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点，目标是运行区单位时改为打 3 点。【拆机】回复 1 点生命，获得 1 点缓存。',
    detail: '先结算目标的报废效果。拆掉断电设备也能煮饭。缓存上限 4 点。',
    score: (_, q) => (q.zone.length ? 84 : 32),
    damage: 2,
    *resolve(ctx) {
      if (!(yield* salvage(ctx, ctx.target ? 3 : 2))) return;
      const { g, i, c } = ctx;
      yield* g.heal(i, 1, c.title);
      grantCache(ctx);
    },
  },
  {
    id: 'GLM-51',
    title: '换个角度',
    cost: 1,
    kind: '技巧',
    effect: '【分支】获得 1 点思考，或花 1 点思考摸 2 张牌。',
    detail: '思考上限 6 点。结算时没有思考只能选第一项。',
    score: (p) => (p.stock === 5 ? 112 : p.hand.length <= 5 ? 65 : p.stock < 4 ? 53 : 20),
    *resolve({ g, p, i, c }) {
      const spend = p.stock > 0 && (p.stock === 6 || (p.hand.length <= 3 && p.stock !== 5));
      const [mode] = yield* g.choose(
        i,
        c.title,
        [
          { label: '继续想', info: '获得 1 点思考。当前思考 ' + p.stock + '/6。' },
          {
            label: '翻资料',
            info: p.stock ? '花 1 点思考，摸 2 张牌。' : '需要 1 点思考。',
            reason: p.stock ? '' : '需要 1 点思考',
          },
        ],
        [spend ? 1 : 0],
        '选一项结算。',
      );
      p.stock = mode ? p.stock - 1 : Math.min(6, p.stock + 1);
      g.log(i, c.title + ' · 思考 ' + p.stock + '/6');
      if (mode) yield* g.draw(i, 2);
    },
  },
  {
    id: 'GLM-52',
    title: '交卷前五分钟',
    kind: '任务',
    cost: 2,
    countdown: 2,
    effect: '【倒计时 2】对敌方角色打 2 点。完成时每有 1 点思考，多打 1 点，最多多打 4 点。',
    detail: '不消耗思考。任务完成前用掉思考，会影响最后的伤害。',
    score: 86,
    *complete({ g, p, o, c }) {
      yield* g.damage(o, 2 + Math.min(4, p.stock), c.title);
    },
  },
  {
    id: 'GPT-51',
    title: '顺手清缓存',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。【拆机】获得 1 点额度并摸 1 张牌。',
    detail: '额度上限 3 点。适合在「全量推送」后收掉只剩 1 点耐久的设备。',
    score: (_, q) => (q.zone.some((d) => d.hp === 1) ? 96 : 18),
    damage: 1,
    *resolve(ctx) {
      if (!(yield* salvage(ctx, 1))) return;
      grantCredit(ctx);
      yield* ctx.g.draw(ctx.i);
    },
  },
  {
    id: 'GPT-52',
    title: '全量推送',
    cost: 3,
    kind: '任务',
    countdown: 2,
    effect: '【倒计时 2】对敌方运行区每个单位打 2 点，再给敌方角色附加 2 层余烬。',
    detail: '按对方运行区从左到右结算。没有设备也会附加余烬。',
    score: (_, q) => (q.zone.length >= 2 ? 93 : q.zone.length ? 68 : 22),
    *complete({ g, q, o, c }) {
      for (const d of [...q.zone]) {
        yield* g.strike(o, 2, c.title, d);
        if (g.winner !== null) return;
      }
      g.ignite(o, 2, c.title);
    },
  },
  {
    id: 'GPT-53',
    title: '灰度发布',
    kind: '技巧',
    cost: 1,
    effect: '【分支】获得 1 点额度，或花 1 点额度对一台敌方设备打 3 点。',
    detail: '额度上限 3 点。伙伴和任务也可以选，打掉设备照常结算报废。',
    score: (p, q) => (quota(p) && q.zone.length ? 86 : quota(p) < 3 ? 44 : 0),
    *resolve(ctx) {
      const { g, i, o, p, q, c } = ctx;
      let best = 0;
      const choices = q.zone.map((d, n) => {
        if (quota(p) > 0 && (!best || priority(d) > priority(q.zone[best - 1]!))) best = n + 1;
        return {
          label: '推送至「' + g.deviceLabel(d) + '」',
          info: quota(p)
            ? '花 1 点额度，打 3 点。当前耐久 ' + d.hp + '/' + d.max + '。'
            : '需要 1 点额度。',
          reason: quota(p) ? '' : '需要 1 点额度',
        };
      });
      if (!best) {
        grantCredit(ctx);
        return;
      }
      const [mode] = yield* g.choose(
        i,
        c.title,
        [{ label: '先领额度', info: '获得 1 点额度。当前额度 ' + quota(p) + '/3。' }, ...choices],
        [best],
        '领取额度或选择一个推送目标。',
      );
      if (!mode) {
        grantCredit(ctx);
        return;
      }
      p.marks.额度 = (p.marks.额度 ?? 1) - 1;
      g.log(i, c.title + ' · 消耗 1 点额度');
      yield* g.strike(o, 3, c.title, q.zone[mode - 1]);
    },
  },
  {
    id: 'GPT-54',
    title: '单人值班',
    kind: 'Agent',
    cost: 2,
    uses: 3,
    effect: '【限次 3】自己回合开始时，给敌方角色附加 1 层余烬。【独占】再摸 1 张牌。',
    detail: '触发时检查运行区。其他断电设备也占位置，最后一次先检查独占再离场。',
    score: (p) => (p.zone.length ? 51 : 77),
    *start({ g, p, i, o, c, self }) {
      const solo = alone(p);
      g.ignite(o, 1, c.title);
      g.use(i, self, '值班结束');
      if (solo) yield* g.draw(i);
    },
  },
  {
    id: 'GPT-55',
    title: '体验版护盾',
    kind: '设备',
    cost: 1,
    guard: true,
    effect: '【护主】【报废】对手摸 1 张牌。',
    detail: '可以低费挡住攻击。若被替换或断电后被击毁，对手摸不到牌。',
    score: (p) =>
      p.hp <= 8 ? 94 : p.zone.length === 1 && p.zone[0]!.card.id === 'GPT-54' ? 12 : 38,
    *broken({ g, o }) {
      yield* g.draw(o);
    },
  },
  {
    id: 'GPT-56',
    title: '直接上生产',
    kind: '攻击',
    cost: 3,
    effect: '打 3 点。若敌方运行区为空且己方有在线 Agent，改为打 5 点。',
    detail: '对方断电的设备仍占位置。空场时，已有的余烬还能触发角色被动。',
    damage: release,
    score: (p, q) => (release(p, q) === 5 ? 91 : q.zone.length ? 26 : 49),
    *resolve({ g, p, q, o, c, extra, target }) {
      yield* g.strike(o, release(p, q) + extra, c.title, target);
    },
  },
];

export const builds: Build[] = [
  {
    hero: 'DeepSeek',
    name: '废品换饭票',
    style: '拆机转资源',
    plan: '先打掉对方设备，靠拆机煮饭把一点回血变成饭票，再用缓存命中和趁热吃追击。对面不铺场时，堂食还是打包可以补齐缺少的那种资源。',
    mulligan: '先留「堂食还是打包」「压缩饭盒」。对手是千问时留「拆机煮饭」，再找一张低费追击。',
    combo:
      '19 血、1 缓存、4 费时，「拆机煮饭」打掉一台 3 耐久设备，回满并攒到 2 缓存。接「缓存命中」和「趁热吃」各打 3，合计再打角色 6 点。',
    counter: '少铺低耐久设备，必要时用二手市场提前撤下。没给拆机机会时，防住她首次回血后的追击。',
    core: ['DeepSeek-52', 'DeepSeek-34', 'DeepSeek-08'],
    own: [1, 2, 4, 5, 8, 8, 9, 10, 11, 12, 14, 33, 33, 34, 34, 36, 51, 51, 52, 52],
    neutral: [12, 31, 34, 51, 52, 54, 58, 59, 64, 69],
  },
  {
    hero: 'GLM',
    name: '交卷铃响之前',
    style: '错峰交卷',
    plan: '交卷前五分钟先挂，下一轮再排另一项任务，逼对手分配拆机火力。交卷前留足 4 点思考，结算后再决定换牌或开技能。',
    mulligan: '留「交卷前五分钟」「分步推导」「换个角度」。起手有任务时可再留「请勿打扰」。',
    combo:
      '带 4 点思考进入交卷的回合，「交卷前五分钟」打 6 点且不扣思考。花 1 费接「我有头绪了」再打 3，总计 9 点。',
    counter: '优先拆倒计时只剩 1 的任务，或迫使 GLM 用思考抵伤。护主挡不住交卷伤害。',
    core: ['GLM-52', 'GLM-51', 'GLM-32'],
    own: [3, 3, 4, 4, 5, 6, 7, 10, 11, 11, 32, 32, 33, 33, 37, 37, 51, 51, 52, 52],
    neutral: [7, 12, 15, 34, 51, 64, 66, 67, 68, 68],
  },
  {
    hero: 'GPT',
    name: '周五敢发版',
    style: '清场点火',
    plan: '用全量推送把一整排设备压到 1 耐久，给拆机牌收尾。场空后留下在线 Agent，用直接上生产打角色。对手不铺场时可让单人值班独占摸牌。',
    mulligan:
      '留「单人值班」或「Codex」，对铺场套牌留一张「全量推送」。先攒额度，等关键设备上线再用灰度发布。',
    combo:
      '己方有在线 Agent，对方只有一台 3 耐久设备。「全量推送」完成后，花 1 费「顺手清缓存」拆掉它，再花 3 费「直接上生产」，5 点基础伤害加余烬被动打 6。',
    counter:
      '在全量推送完成前拆掉任务，或拆 Agent 压低后续攻击。报废能反击的设备会让清场变得危险。',
    core: ['GPT-52', 'GPT-51', 'GPT-56'],
    own: [21, 21, 37, 37, 38, 39, 40, 44, 51, 51, 52, 52, 53, 53, 54, 54, 55, 55, 56, 56],
    neutral: [1, 1, 12, 12, 34, 55, 56, 58, 59, 60],
  },
];
