import type { Build, Context, Spec } from './types.ts';
import type { Fighter } from './engine.ts';

const credit = (p: Fighter) => p.marks.额度 ?? 0;
function grant({ g, i, p, c }: Context) {
  p.marks.额度 = Math.min(credit(p) + 1, 3);
  g.log(i, c.title + ' · 额度 ' + credit(p) + '/3');
}
const hasAgent = (p: Fighter) =>
  p.zone.some((d) => !d.offline && d.hp > 0 && d.card.kind === 'Agent');
const burning = (p: Fighter) => p.zone.some((d) => d.card.id === 'GPT-61' && !d.offline);
function spendEmber({ g, q, o, c }: Context) {
  q.ember--;
  g.log(o, c.title + ' · 余烬剩 ' + q.ember + ' 层');
}
const repairs = (p: Fighter) => p.zone.some((d) => d.hp < d.max);
const lastHit = (p: Fighter) =>
  p.bin
    .slice()
    .reverse()
    .find((c) => c.kind === '攻击' && c.cost === 1);
function repeat(ctx: Context) {
  const { p, g, i, c } = ctx;
  const hit = lastHit(p);
  if (!hit) return false;
  p.bin.splice(p.bin.indexOf(hit), 1);
  p.hand.push(hit);
  g.log(i, c.title + ' · 取回「' + hit.title + '」');
  return true;
}
const echoed = (p: Fighter) => p.bin.some((c) => c.id === 'Gemini-63');
const afterElement = (p: Fighter) => /^Gemini-3[1-6]$/.test(p.bin.at(-1)?.id ?? '');
const four = (n: number) => (n === 4 ? 2 : 1);

export const cards: Spec[] = [
  {
    id: 'GPT-61',
    title: '白龙烧烤摊',
    kind: '任务',
    cost: 2,
    countdown: 1,
    effect: '【倒计时 1】若敌方角色还有余烬，对其打 3 点。否则只打 1 点，你获得 1 点额度。',
    detail:
      '检查的是出摊时的火候。对方回合末会先掉 1 层余烬，最好提前挂上 2 层。完成时不消耗余烬。',
    score: (p, q) =>
      q.ember >= 2 ? 95 : p.hand.some((c) => c.id === 'GPT-62') && p.energy >= 3 ? 71 : 26,
    *complete(ctx) {
      const { g, o, q, c } = ctx;
      const hot = q.ember > 0;
      yield* g.damage(o, hot ? 3 : 1, c.title);
      if (!hot && g.winner === null) grant(ctx);
    },
  },
  {
    id: 'GPT-62',
    title: '加炭还是收摊',
    kind: '技巧',
    cost: 1,
    effect: '【分支】给敌方角色附加 2 层余烬，或消耗其 1 层余烬，获得 1 点额度并摸 1 张牌。',
    detail: '没有余烬时只能加炭。额度上限 3 点，满额时仍可收摊摸牌。',
    score: (p, q) => (q.ember < 2 && burning(p) ? 98 : !q.ember ? 71 : credit(p) < 3 ? 56 : 13),
    *resolve(ctx) {
      const { g, p, q, i, o, c } = ctx;
      if (
        !q.ember ||
        (yield* g.yes(
          i,
          c.title,
          '当前余烬 ' + q.ember + '/3，额度 ' + credit(p) + '/3。',
          '加炭，附加 2 层余烬',
          '收摊，换额度并摸 1 张',
          q.ember < 3 && (burning(p) || credit(p) >= 3 || q.ember === 1),
        ))
      ) {
        g.ignite(o, 2, c.title);
        return;
      }
      spendEmber(ctx);
      grant(ctx);
      yield* g.draw(i);
    },
  },
  {
    id: 'GPT-63',
    title: '串起来烤',
    kind: '攻击',
    cost: 2,
    effect: '打 3 点。【拆机】若敌方角色有余烬，再对其打 1 点。',
    detail: '第二次伤害来自拆机，即使对方还有护主也能命中角色。不会消耗余烬。',
    damage: 3,
    score: (_, q) => (q.ember && q.zone.length ? 95 : 54),
    *resolve({ g, q, o, c, target, extra }) {
      yield* g.strike(o, 3 + extra, c.title, target);
      if (g.winner === null && target?.hp === 0 && q.ember)
        yield* g.damage(o, 1, c.title + ' · 拆机');
    },
  },
  {
    id: 'GPT-64',
    title: 'Tibo 来看火',
    kind: 'Agent',
    cost: 2,
    uses: 2,
    effect: '【限次 2】【监听 2】给敌方角色附加 1 层余烬。若此前已有余烬，你再获得 1 点额度。',
    detail:
      '对手可以只打一张主动牌，或把第二张用来拆掉 Tibo。只剩 1 层余烬时，这把火正好能续到下一回合。',
    score: (_, q) => (q.ember ? 84 : 74),
    watch(ctx) {
      const { g, i, o, q, c, self } = ctx;
      const hot = q.ember > 0;
      g.use(i, self, '添火');
      g.ignite(o, 1, c.title);
      if (hot) grant(ctx);
    },
  },
  {
    id: 'GPT-65',
    title: '上门送串',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若己方有在线 Agent，给敌方角色附加 1 层余烬并摸 1 张牌。',
    detail: '打设备也能给角色挂余烬。新附加的余烬不会追溯增加本次攻击的伤害。',
    damage: 1,
    score: (p) => (hasAgent(p) ? 79 : 14),
    *resolve({ g, p, o, i, c, target, extra }) {
      yield* g.strike(o, 1 + extra, c.title, target);
      if (g.winner !== null || !hasAgent(p)) return;
      g.ignite(o, 1, c.title);
      yield* g.draw(i);
    },
  },
  {
    id: 'GPT-66',
    title: '余热回收',
    kind: '技巧',
    cost: 0,
    effect:
      '消耗敌方角色 1 层余烬，己方每台设备各恢复 2 点耐久。若修复了设备，摸 1 张牌。每回合限一次。',
    detail: '须有余烬。可修复断电设备，不会恢复供电。若因此熄火，会影响白龙烧烤摊。',
    can: (_, q) => (q.ember ? '' : '敌方角色没有余烬'),
    score: (p, q) => (repairs(p) && (!burning(p) || q.ember === 3) ? 65 : 0),
    *resolve(ctx) {
      const { g, i, p, c } = ctx;
      const fixed = repairs(p);
      spendEmber(ctx);
      for (const d of p.zone) g.repair(i, d, 2, c.title);
      if (fixed) yield* g.draw(i);
    },
  },
  {
    id: 'GPT-67',
    title: '双倍加肉',
    kind: '攻击',
    cost: 3,
    effect: '打 3 点。若有额度，改为消耗 1 点额度并【连发 2】，第一段打 2 点，第二段打 3 点。',
    detail: '有额度时自动消耗。首段拆掉设备后，第二段停止，不会转打角色。',
    score: (p) => (credit(p) ? 85 : 28),
    damage: (p) => (credit(p) ? 5 : 3),
    *resolve({ g, p, i, o, c, target, extra }) {
      if (!credit(p)) {
        yield* g.strike(o, 3 + extra, c.title, target);
        return;
      }
      p.marks.额度 = (p.marks.额度 ?? 1) - 1;
      g.log(i, c.title + ' · 额度 −1');
      yield* g.strike(o, 2 + extra, c.title, target);
      if (g.winner === null && (!target || target.hp > 0)) yield* g.strike(o, 3, c.title, target);
    },
  },
  {
    id: 'GPT-68',
    title: '谁来买单',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。【两难】对手选择让你获得 1 点额度，或给自己的角色附加 2 层余烬。',
    detail: '目标为设备时，对手也要买单。你有 3 点额度时，对手可以选择送额度，让这笔账落空。',
    score: (p, q) => (credit(p) < 3 && q.ember < 2 ? 69 : 27),
    damage: 2,
    *resolve(ctx) {
      const { g, o, p, q, c, target, extra } = ctx;
      yield* g.strike(o, 2 + extra, c.title, target);
      if (g.winner !== null) return;
      if (
        yield* g.yes(
          o,
          c.title + ' · 两难',
          '你的余烬 ' + q.ember + '/3，对方额度 ' + credit(p) + '/3。',
          '让对方获得 1 点额度',
          '自己附加 2 层余烬',
          credit(p) >= 3 || (q.ember < 2 && (q.hp <= 7 || burning(p) || credit(p) === 0)),
        )
      )
        grant(ctx);
      else g.ignite(o, 2, c.title);
    },
  },
  {
    id: 'Gemini-61',
    title: '猫猫复读机',
    kind: '设备',
    cost: 2,
    uses: 2,
    effect:
      '【限次 2】自己回合末，恰好打出 2 张主动牌时，取回弃牌堆里最近的 1 费攻击。打出至少 4 张时，对敌方角色打 2 点并摸 1 张牌。',
    detail:
      '打出第 3 张会触发角色摸牌，却会错过复读机的回收机会。回收只认原费 1，找不到时不耗次数。两种效果共用次数。',
    score: (p) => (p.actions === 1 && lastHit(p) ? 90 : p.turn < 5 ? 77 : 42),
    *idle(ctx) {
      const { g, i, o, p, c, self } = ctx;
      if (p.actions === 2 && repeat(ctx)) g.use(i, self, '回放');
      else if (p.actions >= 4) {
        g.use(i, self, '连麦');
        yield* g.damage(o, 2, c.title);
        if (g.winner === null) yield* g.draw(i);
      }
    },
  },
  {
    id: 'Gemini-62',
    title: '我刚才说到哪了',
    kind: '技巧',
    cost: 1,
    effect:
      '取回弃牌堆里最近的 1 费攻击。若没有，改为摸 1 张牌。若这是第 2 张主动牌，本回合下一张技巧少花 1 费。',
    detail: '按原费检查。取回的是原牌，打出时仍需支付费用。第 2 张的减费在没有可回收的牌时也生效。',
    score: (p) => (p.actions === 1 ? 89 : lastHit(p) ? 52 : 21),
    *resolve(ctx) {
      const { g, i, p, c } = ctx;
      if (!repeat(ctx)) yield* g.draw(i);
      if (g.winner === null && p.actions === 2) {
        p.discount++;
        g.log(i, c.title + ' · 下一张技巧少花 1 费');
      }
    },
  },
  {
    id: 'Gemini-63',
    title: '这句我听过',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若己方弃牌堆中已有同名牌，改为打 3 点。',
    detail: '正在打出的这张牌还不在弃牌堆里。最好让一张留在弃牌堆，再反复拿回另一张。',
    damage: (p) => (echoed(p) ? 3 : 1),
    score: (p) => (echoed(p) ? 86 : p.actions === 0 ? 53 : 25),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, (echoed(p) ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-64',
    title: '四声喵',
    kind: '攻击',
    cost: 2,
    effect: '【连发 2】每段打 1 点。若这是第 4 张主动牌，每段改打 2 点。【追问】首段再多打 1 点。',
    detail: '出牌时对手须已应对才有首段加伤。正好第 4 张才会翻倍，第 5 张已错过时机。',
    damage: (p, q) => four(p.actions + 1) * 2 + Number(q.guarded),
    score: (p, q) => (p.actions === 3 ? 99 : q.guarded ? 62 : 18),
    *resolve({ g, o, p, q, c, extra, target }) {
      const hit = four(p.actions);
      yield* g.strike(o, hit + Number(q.guarded) + extra, c.title, target);
      if (g.winner === null && (!target || target.hp > 0)) yield* g.strike(o, hit, c.title, target);
    },
  },
  {
    id: 'Gemini-65',
    title: '老吴翻译器',
    kind: 'Agent',
    cost: 1,
    uses: 2,
    effect: '【限次 2】【监听 2】从牌库中拿第一张原费 1 的攻击牌。若没有，改为回复 1 点生命。',
    detail:
      '从牌库拿牌不会改变弃牌堆，适合找出第二张「这句我听过」。对手可以用第 2 张牌拆掉翻译器。',
    score: (p) => (p.turn <= 5 ? 82 : 52),
    *watch({ g, p, i, c, self }) {
      const index = p.pile.findIndex((x) => x.kind === '攻击' && x.cost === 1);
      g.use(i, self, '翻译');
      if (index < 0) {
        yield* g.heal(i, 1, c.title);
        return;
      }
      const hit = p.pile.splice(index, 1)[0]!;
      p.hand.push(hit);
      g.logSearch(i, c.title, hit);
    },
  },
  {
    id: 'Gemini-66',
    title: '安静两秒',
    kind: '技巧',
    cost: 0,
    effect: '只能作为第 2 张主动牌打出。【分支】回复 2 点生命，或本回合下一张技巧少花 1 费。',
    detail: '选回复时可以停在两张，等复读机收回第一张攻击。选减费时可以继续追到第 4 张。',
    can: (p) => (p.actions === 1 ? '' : '只能作为本回合第 2 张主动牌打出'),
    score: (p) => (p.hp <= 17 || p.hand.some((x) => x.cost > 0 && x.kind === '技巧') ? 89 : 43),
    *resolve({ g, i, p, c }) {
      if (
        yield* g.yes(
          i,
          c.title,
          '生命 ' + p.hp + '/20。减费最低至 0 费。',
          '先喘口气，回复 2 点',
          '接着说，下一张技巧少花 1 费',
          p.hp <= 14 || !p.hand.some((x) => x.kind === '技巧' && x.cost > 0),
        )
      )
        yield* g.heal(i, 2, c.title);
      else {
        p.discount++;
        g.log(i, c.title + ' · 下一张技巧少花 1 费');
      }
    },
  },
  {
    id: 'Gemini-67',
    title: '元素接龙',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若己方弃牌堆最上面是一张元素牌，改为打 3 点。',
    detail:
      '看最后进入弃牌堆的那张牌。氢、氦、碳、氖、氩和钛算元素牌。「元素周期表」本身不算。已部署的钛要先进入弃牌堆。',
    score: (p) => (afterElement(p) ? 96 : 18),
    damage: (p) => (afterElement(p) ? 3 : 1),
    *resolve({ g, o, p, c, target, extra }) {
      yield* g.strike(o, (afterElement(p) ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-68',
    title: '让我看看下一句',
    kind: '技巧',
    cost: 1,
    effect:
      '看牌库顶 2 张，选 1 张拿到手中，另一张留在牌库顶。若己方有在线 Agent，可换成从牌库底看 2 张。',
    detail:
      '从底部看时，未选的牌留在底部。牌库只剩一张就拿走它。空库则正常摸牌。能捞回先前放回牌库底的实验样本。',
    score: (p) => (hasAgent(p) ? 63 : p.actions === 2 ? 58 : 36),
    *resolve({ g, p, i, c }) {
      if (!p.pile.length) {
        yield* g.draw(i);
        return;
      }
      const bottom =
        p.pile.length > 2 &&
        hasAgent(p) &&
        (yield* g.yes(i, c.title, '未选中的牌留在原位。', '看牌库底 2 张', '看牌库顶 2 张', false));
      const choices = bottom ? p.pile.slice(-2).reverse() : p.pile.slice(0, 2);
      const [k = 0] =
        choices.length === 1
          ? [0]
          : yield* g.choose(
              i,
              c.title + (bottom ? ' · 从底部拿一张' : ' · 从顶部拿一张'),
              choices.map((x) => ({ label: x.title, info: x.cost + ' 费 · ' + x.effect })),
              [Number(choices[1]!.cost < choices[0]!.cost)],
            );
      p.pile.splice(p.pile.indexOf(choices[k]!), 1);
      p.hand.push(choices[k]!);
      g.log(i, c.title + (bottom ? ' · 从底部拿了 1 张牌' : ' · 从顶部拿了 1 张牌'));
    },
  },
];
export const builds: Build[] = [
  {
    hero: 'GPT',
    name: '白龙烧烤摊',
    style: '控火拆场',
    plan: '技能和加炭都能让余烬过夜。烧烤摊完成前留够火，出摊后再用剩火换额度。对手立护主就用串起来烤拆机。',
    mulligan: '留 Tibo 来看火、加炭还是收摊、串起来烤。手里有火源再留白龙烧烤摊。',
    combo:
      '3 费先部署白龙烧烤摊，再选加炭挂 2 层。对手回合末余烬打 1 点，留下 1 层，自己回合开始再打 3 点，共 4 点。',
    counter: '出摊前拆掉烧烤摊，或让它断电等余烬熄灭。Tibo 在场时，把第 2 张主动牌留给拆机。',
    core: ['GPT-61', 'GPT-62', 'GPT-63'],
    own: [31, 31, 34, 34, 36, 37, 43, 61, 61, 62, 62, 63, 63, 64, 64, 65, 65, 66, 67, 68],
    neutral: [1, 1, 7, 12, 12, 18, 35, 35, 76, 76],
  },
  {
    hero: 'Gemini',
    name: '猫猫复读机',
    style: '两拍回收 · 四拍爆发',
    plan: '用 1 费攻击起手，第二张安静两秒回血后停手，回合末收回攻击。手牌够了就连出四张，让复读机补刀。',
    mulligan: '留老吴翻译器、这句我听过、安静两秒。起手有 1 费攻击再留复读机。',
    combo:
      '复读机在线，净花 2 费依次打 Neon · 氖、安静两秒选减费、我还没说完！、四声喵。第三张返 1 点临时算力。氖打 1，四声喵打 4，回合末再打 2，共 7 点。',
    counter: '把监听设备放在对方出第 2 张之前。可等到四声喵第一段再交应对，避免提前触发追问。',
    core: ['Gemini-61', 'Gemini-66', 'Gemini-64'],
    own: [32, 33, 33, 34, 34, 39, 41, 61, 61, 62, 63, 63, 64, 64, 65, 65, 66, 66, 67, 68],
    neutral: [1, 7, 12, 12, 15, 18, 34, 38, 71, 71],
  },
];
