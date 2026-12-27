import type { Build, Context, Spec } from './types.ts';
import type { Fighter } from './engine.ts';

function tickets({ g, i, p, c }: Context, n: number) {
  p.stock = Math.min(6, p.stock + n);
  g.log(i, c.title + ' · 饭票 ' + p.stock + '/6');
}
function cache({ g, i, p, c }: Context, n: number) {
  p.cache = Math.min(4, p.cache + n);
  g.log(i, c.title + ' · 缓存 ' + p.cache + '/4');
}
function thought({ g, i, p, c }: Context, n: number) {
  p.stock = Math.min(6, p.stock + n);
  g.log(i, c.title + ' · 思考 ' + p.stock + '/6');
}
const damaged = (p: Fighter) => p.zone.some((d) => d.hp < d.max);
const paidOff = (p: Fighter) => (p.healed && !p.stock ? 6 : 3);
const attackCount = (p: Fighter) => p.hand.filter((c) => c.kind === '攻击').length;

export const cards: Spec[] = [
  {
    id: 'DeepSeek-61',
    title: '食堂补贴',
    cost: 1,
    kind: '技巧',
    effect: '【分支】回复 1 点生命，或花 1 张饭票给己方所有设备各修复 2 点耐久并摸 1 张牌。',
    detail: '有饭票就能选修复，即使没有设备。修复不会恢复供电。只有选择第二项时才会扣票。',
    score: (p) => (p.stock && damaged(p) ? 83 : p.hp < 20 ? 58 : p.stock >= 5 ? 30 : 0),
    *resolve(ctx) {
      const { g, i, p, c } = ctx;
      const [mode] = yield* g.choose(
        i,
        c.title,
        [
          { label: '补贴自己', info: '回复 1 点生命。当前生命 ' + p.hp + '/20。' },
          {
            label: '补贴机房',
            info: '花 1 张饭票，全体设备各修复 2 点耐久，摸 1 张牌。',
            reason: p.stock ? '' : '需要 1 张饭票',
          },
        ],
        [p.stock && (p.hp === 20 || (!p.debt && p.hp > 7 && damaged(p))) ? 1 : 0],
      );
      if (!mode) {
        yield* g.heal(i, 1, c.title);
        return;
      }
      tickets(ctx, -1);
      for (const d of p.zone) g.repair(i, d, 2, c.title);
      yield* g.draw(i);
    },
  },
  {
    id: 'DeepSeek-62',
    title: '饭票换算力',
    cost: 0,
    kind: '技巧',
    effect: '花 2 张饭票，获得 2 点缓存。每回合限一次。',
    detail:
      '缓存已满 4 点时不能打出。若本回合还没用过缓存抵扣，可以立即用 1 点缓存给下一张技巧减 1 费。',
    can: (p) => (p.stock < 2 ? '需要 2 张饭票' : p.cache === 4 ? '缓存已满' : ''),
    score: (p) =>
      p.cache <= 2 &&
      (p.hand.some((c) => ['DeepSeek-12', 'DeepSeek-34', 'DeepSeek-67'].includes(c.id)) ||
        p.stock >= 5)
        ? 79
        : p.cache
          ? 6
          : 35,
    resolve(ctx) {
      tickets(ctx, -2);
      cache(ctx, 2);
    },
  },
  {
    id: 'DeepSeek-63',
    title: '流动早餐摊',
    cost: 1,
    kind: '设备',
    uses: 2,
    effect: '【限次 2】【监听 2】回复 1 点生命。若已满血，改为获得 1 张饭票。',
    detail: '在对方第二张主动牌结算后查看你的生命。直接拿到的饭票不能抵欠账。',
    score: (p, q) =>
      p.stock === 6 && p.hp === 20 ? 6 : q.id === 'GLM' || q.id === 'Gemini' ? 78 : 61,
    *watch(ctx) {
      const { g, i, p, c, self } = ctx;
      g.use(i, self, '出摊');
      if (p.hp === 20) tickets(ctx, 1);
      else yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'DeepSeek-64',
    title: '双拼盖饭',
    cost: 1,
    kind: '攻击',
    effect: '【分支】打 1 点并获得 1 张饭票，或花 1 张饭票打 3 点。',
    detail: '先选目标再点餐。第二项可以花掉最后一张饭票，接「结清尾款」。',
    damage: (p) => (p.stock ? 3 : 1),
    score: (p) => (p.stock ? 78 : p.hand.some((c) => c.id === 'DeepSeek-68') && p.healed ? 0 : 43),
    *resolve(ctx) {
      const { g, i, o, c, p, q, target, extra } = ctx;
      const hp = target?.hp ?? q.hp;
      const [mode] = yield* g.choose(
        i,
        c.title,
        [
          { label: '攒票', info: '打 1 点，获得 1 张饭票。' },
          { label: '加菜', info: '花 1 张饭票，打 3 点。', reason: p.stock ? '' : '需要 1 张饭票' },
        ],
        [p.stock && hp > 1 + extra ? 1 : 0],
      );
      if (mode) tickets(ctx, -1);
      yield* g.strike(o, (mode ? 3 : 1) + extra, c.title, target);
      if (!mode && g.winner === null) tickets(ctx, 1);
    },
  },
  {
    id: 'DeepSeek-65',
    title: '加厚保温桶',
    cost: 2,
    kind: '硬件',
    guard: true,
    effect: '【护主】【上线】可花 1 张饭票，让本机的耐久和耐久上限各增加 2 点。',
    detail: '不花票时是 3 耐久，花票后是 5 耐久。替换或退回手牌会失去加厚效果。',
    score: (p) => (p.hp <= 8 ? 103 : p.stock ? 86 : 49),
    *enter(ctx) {
      const { g, i, p, c, self } = ctx;
      if (
        !p.stock ||
        !(yield* g.yes(
          i,
          c.title,
          '花 1 张饭票将耐久从 3/3 提升到 5/5。',
          '加厚',
          '保留饭票',
          true,
        ))
      )
        return;
      tickets(ctx, -1);
      self.hp += 2;
      self.max += 2;
      g.log(i, c.title + ' · 耐久 5/5');
    },
  },
  {
    id: 'DeepSeek-66',
    title: '夜宵预订',
    cost: 2,
    kind: '任务',
    countdown: 1,
    effect: '【倒计时 1】回复 3 点生命。每溢出 1 点回复就获得 1 点缓存，最多获得 2 点。',
    detail: '例如完成前有 19 血，实际回 1，获得 1 张饭票和 2 点缓存。缓存总量上限 4 点。',
    score: (p) => (p.hp <= 17 || p.cache <= 2 ? 79 : 33),
    *complete(ctx) {
      const { g, i, p, c } = ctx;
      const spare = Math.min(2, Math.max(0, p.hp + 3 - 20));
      yield* g.heal(i, 3, c.title);
      if (spare) cache(ctx, spare);
    },
  },
  {
    id: 'DeepSeek-67',
    title: '拼单返现',
    cost: 2,
    kind: '攻击',
    effect: '打 3 点。若你本回合已用缓存抵扣过技巧费用，获得 1 点缓存并摸 1 张牌。',
    detail: '只看是否抵扣过费用，消耗缓存打出「成本击穿」不算。退回缓存不会恢复本回合的抵扣机会。',
    damage: 3,
    score: (p) => (p.cacheUsed ? 93 : p.cache && p.hand.some((c) => c.kind === '技巧') ? 17 : 46),
    *resolve(ctx) {
      const { g, i, o, c, p, target, extra } = ctx;
      yield* g.strike(o, 3 + extra, c.title, target);
      if (p.cacheUsed && g.winner === null) {
        cache(ctx, 1);
        yield* g.draw(i);
      }
    },
  },
  {
    id: 'DeepSeek-68',
    title: '结清尾款',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。若本回合你实际回复过生命，且现在没有饭票，改为打 6 点。',
    detail: '结算时检查余额。可以把回血赚来的最后一张票交给保温桶或双拼盖饭。',
    damage: paidOff,
    score: (p) => (paidOff(p) === 6 ? 115 : p.energy >= 4 && p.stock === 1 ? 12 : 35),
    *resolve({ g, o, c, p, target, extra }) {
      yield* g.strike(o, paidOff(p) + extra, c.title, target);
    },
  },
  {
    id: 'GLM-61',
    title: '正在输入…',
    cost: 0,
    kind: '技巧',
    effect: '只能作为【首发】打出。花 1 点思考，摸 1 张牌。',
    detail: '算作第一张主动牌。若被「请求超时」取消，仍占用首发，但不消耗思考。',
    can: (p) => (p.actions ? '需要作为首张主动牌' : !p.stock ? '需要 1 点思考' : ''),
    score: (p) =>
      p.stock === 6 && !p.cool
        ? 0
        : p.hand.some((c) => c.id === 'GLM-64')
          ? 99
          : p.hand.length <= 4
            ? 62
            : 26,
    *resolve(ctx) {
      thought(ctx, -1);
      yield* ctx.g.draw(ctx.i);
    },
  },
  {
    id: 'GLM-62',
    title: '草稿纸',
    cost: 1,
    kind: '设备',
    uses: 2,
    effect: '【限次 2】自己回合末，若本回合恰好打出 1 张主动牌，摸 1 张牌。',
    detail: '部署草稿纸本身也算一张。技能、普攻和额外结算不算。没触发时不扣次数。',
    score: (p) => (p.actions === 0 ? 75 : 32),
    *idle({ g, i, p, self }) {
      if (p.actions !== 1) return;
      g.use(i, self, '只写一行');
      yield* g.draw(i);
    },
  },
  {
    id: 'GLM-63',
    title: '划掉重写',
    cost: 1,
    kind: '技巧',
    effect: '将手中 1 张攻击牌放到牌库底，获得 2 点思考，再摸 1 张牌。',
    detail: '需持有攻击牌。思考上限 6 点。选择放回的牌不会进入弃牌堆。',
    can: (p) => (attackCount(p) ? '' : '手中需要一张攻击牌'),
    score: (p) =>
      p.stock === 4 && (attackCount(p) > 1 || !p.hand.some((c) => c.id === 'GLM-11'))
        ? 107
        : p.stock < 4 && attackCount(p) > 1
          ? 61
          : 0,
    *resolve(ctx) {
      const { g, i, c, p } = ctx;
      const attacks = p.hand.filter((x) => x.kind === '攻击');
      if (!attacks.length) return;
      const keep = (id: string) =>
        id === 'GLM-11' ? 3 : id === 'GLM-68' ? 2 : id === 'GLM-64' ? 1 : 0;
      const best = attacks.reduce((a, b) => (keep(a.id) <= keep(b.id) ? a : b));
      const [k] = yield* g.choose(
        i,
        c.title,
        attacks.map((x) => ({ label: x.title, info: x.effect })),
        [attacks.indexOf(best)],
        '选择放回牌库底的攻击牌。',
      );
      const put = attacks[k]!;
      p.pile.push(...p.hand.splice(p.hand.indexOf(put), 1));
      thought(ctx, 2);
      yield* g.draw(i);
    },
  },
  {
    id: 'GLM-64',
    title: '答非所问',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。若这是本回合第 2 张主动牌，改为打 4 点。',
    detail: '复算仍沿用同一序号。对方的监听在整张攻击结算后才触发。',
    damage: (p) => (p.actions === 1 ? 4 : 2),
    score: (p) => (p.actions === 1 ? 103 : 19),
    *resolve({ g, o, c, p, extra, target }) {
      yield* g.strike(o, (p.actions === 2 ? 4 : 2) + extra, c.title, target);
    },
  },
  {
    id: 'GLM-65',
    title: '定时发送',
    cost: 2,
    kind: '任务',
    countdown: 1,
    effect: '【倒计时 1】若有至少 4 点思考，本回合下一张攻击牌获得【复算】。否则获得 2 点思考。',
    detail: '完成时先检查思考，不扣思考。复算只在完成的回合有效，不能叠加。',
    score: (p) => (p.stock >= 4 && attackCount(p) ? 98 : 74),
    complete(ctx) {
      const { g, i, c, p } = ctx;
      if (p.stock < 4) {
        thought(ctx, 2);
        return;
      }
      p.copy = true;
      g.log(i, c.title + ' · 本回合下一张攻击牌复算');
    },
  },
  {
    id: 'GLM-66',
    title: '拉下眼罩',
    cost: 1,
    kind: '设备',
    guard: true,
    effect: '【护主】自己回合末，若本回合打出至少 2 张主动牌，撤下本机。',
    detail: '部署当天也要检查。普攻和技能不计数。撤下不触发报废，断电时不检查。',
    score: (p) => (p.actions ? 0 : p.hp < 10 ? 93 : 53),
    idle({ g, i, p, self }) {
      if (p.actions >= 2) g.remove(i, self, '被摘下');
    },
  },
  {
    id: 'GLM-67',
    title: '说重点',
    cost: 1,
    kind: '技巧',
    effect: '把弃牌堆最后一张攻击牌放回牌库顶。【首发】再摸 1 张牌。',
    detail: '必须有可放回的攻击牌。首发时摸到的恰好是刚放回的那张，可以立刻使用。',
    can: (p) => (p.bin.some((c) => c.kind === '攻击') ? '' : '弃牌堆没有攻击牌'),
    score: (p) => (p.actions === 0 ? 73 : p.hand.length < 4 ? 18 : 0),
    *resolve({ g, i, p, c }) {
      const last = [...p.bin].reverse().find((a) => a.kind === '攻击');
      if (!last) return;
      p.pile.unshift(...p.bin.splice(p.bin.indexOf(last), 1));
      g.log(i, c.title + ' · 「' + last.title + '」放回牌库顶');
      if (p.actions === 1) yield* g.draw(i);
    },
  },
  {
    id: 'GLM-68',
    title: '只回一个字',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。若手中没有其他攻击牌，改为打 5 点。',
    detail: '打出后检查手牌。可以先用「划掉重写」送走别的攻击牌，但也可能摸到新的攻击牌。',
    damage: (p) => (attackCount(p) <= 1 ? 5 : 3),
    score: (p) => (attackCount(p) <= 1 ? 90 : 32),
    *resolve({ g, p, c, o, extra, target }) {
      yield* g.strike(o, (attackCount(p) ? 3 : 5) + extra, c.title, target);
    },
  },
];
export const builds: Build[] = [
  {
    hero: 'DeepSeek',
    name: '饭票当零钱',
    style: '小额周转',
    plan: '用早餐摊和夜宵攒饭票。票多留给「光盘行动」，票少就把最后一张花在护主或加菜上，趁刚回过血结清尾款。',
    mulligan: '留「流动早餐摊」「双拼盖饭」和「夜宵预订」。对手爆发快时多留一张「加厚保温桶」。',
    combo:
      '19 血、没有饭票、5 费时，先用「食堂补贴」回满得 1 张票。再用「双拼盖饭」加菜打 3，花光饭票，最后「结清尾款」打 6，合计 9 点。',
    counter: '把「请求超时」留给回血技巧。提前拆夜宵或断电保温桶，别让她顺利过渡到 5 费。',
    core: ['DeepSeek-61', 'DeepSeek-64', 'DeepSeek-68'],
    own: [2, 5, 8, 10, 12, 34, 37, 61, 61, 62, 62, 63, 64, 64, 65, 66, 67, 67, 68, 68],
    neutral: [7, 12, 31, 34, 36, 52, 58, 71, 74, 76],
  },
  {
    hero: 'GLM',
    name: '只回一个字',
    style: '控制牌序',
    plan: '平时只打 1 张牌，留住眼罩、靠草稿纸补手牌。定时发送完成后，先想好哪张攻击要复算，再决定要不要打第二张。',
    mulligan: '先找「草稿纸」「拉下眼罩」「定时发送」。已有「答非所问」就留「正在输入…」。',
    combo:
      '完成「定时发送」时有 4 点思考，得到复算。花 1 思考首发「正在输入…」，再花 2 费打「答非所问」，作为第二张牌两次各打 4，合计 8 点。',
    counter:
      '在定时发送归零前断电或拆除。放一台护主接住复算，原目标离场后，第二次攻击不会改打角色。',
    core: ['GLM-65', 'GLM-61', 'GLM-64'],
    own: [3, 4, 4, 6, 10, 11, 11, 31, 61, 61, 62, 62, 63, 64, 64, 65, 65, 66, 67, 68],
    neutral: [7, 12, 12, 18, 34, 38, 51, 72, 74, 75],
  },
];
