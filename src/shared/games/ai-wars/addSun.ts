import { isPartnerCard, onlinePartners } from './qwen.ts';
import type { Build, Spec, Context } from './types.ts';
import type { Card, Fighter, Device, Flow } from './engine.ts';

const validAttack = (c: Card) => c.kind === '攻击' && c.cost <= 2;
const branch = (ctx: Context, first: string, second: string, preferFirst: boolean) =>
  ctx.g.yes(ctx.i, ctx.c.title + ' · 分支', '由你选择一项。', first, second, preferFirst);
const active = (p: Fighter) => p.zone.filter((d) => !d.offline && d.hp > 0);
const element = (c: Card) => /^Gemini-3[1-6]$/.test(c.id);
const byCost = (a: Card, b: Card) => a.cost - b.cost;
const info = (g: Context['g'], x: Device) => ({
  label: g.deviceLabel(x),
  info: x.hp + '/' + x.max + ' 耐久' + (x.guard ? ' · 护主' : ''),
});
function* chooseCard(
  ctx: Context,
  items: Card[],
  title: string,
  optional = false,
  preferSkip = false,
): Flow<Card | undefined> {
  if (!items.length) return;
  const choices = items.map((x) => ({ label: x.title, info: x.cost + ' 费 · ' + x.effect }));
  if (optional) choices.push({ label: '保留手牌', info: '不把元素放回牌库，按基础伤害结算。' });
  if (choices.length === 1) return items[0];
  const [index] = yield* ctx.g.choose(ctx.i, ctx.c.title + ' · ' + title, choices, [
    preferSkip && optional ? items.length : 0,
  ]);
  return items[index];
}
function* recall(ctx: Context): Flow<Device> {
  const { g, p, i, c } = ctx;
  const team = onlinePartners(p).sort(
    (a, b) => a.hp - b.hp + 3 * (Number(a.card.id === 'Qwen-52') - Number(b.card.id === 'Qwen-52')),
  );
  const [idx = 0] =
    team.length > 1
      ? yield* g.choose(
          i,
          c.title + ' · 选择回手的伙伴',
          team.map((d) => info(g, d)),
          [0],
        )
      : [0];
  const d = team[idx]!;
  p.zone.splice(p.zone.indexOf(d), 1);
  p.hand.push(d.card);
  g.log(i, c.title + ' · 「' + d.card.title + '」回到手牌');
  return d;
}
function take(p: Fighter, source: Card[], card: Card) {
  source.splice(source.indexOf(card), 1);
  p.hand.push(card);
}
export const cards: Spec[] = [
  {
    id: 'Claude-51',
    title: '温馨提醒',
    cost: 1,
    kind: '技巧',
    effect: '【分支】对手下回合首张主动牌多付 1 费（不叠加），或你回复 1 点生命并摸 1 张牌。',
    detail: '若对方已经加费，直接执行回复和摸牌。技能和普攻不受加费影响。',
    score: (p, q) =>
      !q.penalty && p.hand.some((c) => ['Claude-33', 'Claude-53'].includes(c.id))
        ? 93
        : p.hp < 16
          ? 52
          : 31,
    *resolve(ctx) {
      const { q, p, g, i, c } = ctx;
      if (
        !q.penalty &&
        (yield* branch(
          ctx,
          '给对方首张主动牌加 1 费',
          '回复 1 点并摸 1 张',
          p.hp > 5 || p.hand.some((x) => x.id === 'Claude-53'),
        ))
      ) {
        q.penalty = 1;
        g.log(i, '温馨提醒 · 对手下回合首张主动牌加 1 费');
      } else {
        yield* g.heal(i, 1, c.title);
        yield* g.draw(i);
      }
    },
  },
  {
    id: 'Claude-52',
    title: '吊销设备权限',
    cost: 2,
    kind: '攻击',
    effect:
      '打 2 点，对设备改打 3 点。【拆机】对手下回合首张主动牌多付 1 费，若已加费则改为你摸 1 张。',
    damage: 2,
    score: (_, q) => (q.zone.length ? 84 : 30),
    *resolve({ g, i, o, q, c, target, extra }) {
      yield* g.strike(o, (target ? 3 : 2) + extra, c.title, target);
      if (g.winner !== null || !target || target.hp > 0) return;
      if (q.penalty) yield* g.draw(i);
      else {
        q.penalty = 1;
        g.log(i, c.title + ' · 拆机，下回合首张主动牌加 1 费');
      }
    },
  },
  {
    id: 'Claude-53',
    title: '撤销处罚',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。若对手下回合首张主动牌已加费，解除该加费并改打 4 点。',
    detail: '解除现有首张牌加费，之后仍能重新施加。监听产生的费用不受影响。',
    damage: (_, q) => (q.penalty ? 4 : 1),
    score: (p, q) =>
      q.penalty ? (p.hand.some((c) => c.id === 'Claude-33') && p.energy >= 3 ? 70 : 89) : 8,
    *resolve({ g, i, o, q, c, extra, target }) {
      const n = q.penalty ? 4 : 1;
      if (q.penalty) {
        q.penalty = 0;
        g.log(i, c.title + ' · 解除首张牌加费');
      }
      yield* g.strike(o, n + extra, c.title, target);
    },
  },
  {
    id: 'Claude-54',
    title: '申诉窗口',
    cost: 2,
    kind: 'Agent',
    effect: '【限次 3】【监听 2】若对手有至少 6 张手牌，对其角色打 2 点，否则你摸 1 张牌。',
    detail: '按对手第二张主动牌结算完毕时的手牌数量判定。',
    uses: 3,
    score: (_, q) => (q.hand.length >= 6 ? 78 : 46),
    *watch({ g, i, o, q, c, self }) {
      const crowded = q.hand.length >= 6;
      g.use(i, self, crowded ? ' · 申诉积压' : ' · 处理完毕');
      if (crowded) yield* g.damage(o, 2, c.title);
      else yield* g.draw(i);
    },
  },
  {
    id: 'Claude-55',
    title: '请确认已读',
    cost: 2,
    kind: '攻击',
    effect: '【连发 2】每段打 1 点。第一段后，若对手本轮已应对，第二段改打 3 点。',
    detail: '第一段引出的应对也算。若对方等到第二段才应对，伤害已确定。',
    damage: (_, q) => (q.guarded ? 4 : 2),
    score: (_, q) => (q.guarded ? 92 : 52),
    *resolve({ g, o, q, c, extra, target }) {
      yield* g.strike(o, 1 + extra, c.title + ' · 1/2', target);
      if (g.winner === null && (!target || q.zone.includes(target)))
        yield* g.strike(o, q.guarded ? 3 : 1, c.title + ' · 2/2', target);
    },
  },
  {
    id: 'Claude-56',
    title: '重发草稿',
    cost: 1,
    kind: '技巧',
    effect: '取回弃牌堆里 1 张原费不超过 2 的攻击牌，下个自己回合起能打。【追问】本回合就能打。',
    can: (p) => (p.bin.some(validAttack) ? '' : '弃牌堆没有 2 费以内的攻击牌'),
    score: (_, q) => (q.guarded ? 74 : 25),
    *resolve(ctx) {
      const { g, p, q, i, c } = ctx;
      const priority = (x: Card) =>
        x.id === 'Claude-53' && q.penalty ? 6 : x.id === 'Claude-55' && q.guarded ? 5 : x.cost;
      const a = yield* chooseCard(
        ctx,
        p.bin.filter(validAttack).sort((a, b) => priority(b) - priority(a)),
        '取回攻击牌',
      );
      if (!a) return;
      take(p, p.bin, a);
      a.readyTurn = p.turn + Number(!q.guarded);
      g.log(
        i,
        c.title + ' · 取回「' + a.title + '」' + (q.guarded ? '，立即可用' : '，下个自己回合可用'),
      );
    },
  },
  {
    id: 'Qwen-51',
    title: '支付宝',
    cost: 1,
    kind: '产品',
    effect: '【上线】【分支】本机获得【护主】，或千问回复 2 点生命。',
    detail: '回手再部署时重新选择，之前获得的护主不会保留。',
    score: (p) => (p.hp <= 18 || !onlinePartners(p).length ? 83 : 49),
    *enter(ctx) {
      const { p, g, i, c, self } = ctx;
      if (
        yield* branch(
          ctx,
          '本机获得护主',
          '千问回复 2 点生命',
          p.hp > 18 || (!active(p).some((d) => d.guard) && p.hp <= 6),
        )
      ) {
        self.guard = true;
        g.log(i, c.title + ' · 获得护主');
      } else yield* g.heal(i, 2, c.title);
    },
  },
  {
    id: 'Qwen-52',
    title: '天猫',
    cost: 2,
    kind: '产品',
    effect: '【独占】【闲时 1】对敌方角色打 2 点。',
    detail: '己方运行区只能有本机。把同伴收回手中也能满足条件。',
    score: (p) => (p.zone.length === 0 ? 88 : 35),
    *idle({ p, g, o, c }) {
      if (p.zone.length === 1 && p.ap >= 1) yield* g.damage(o, 2, c.title);
    },
  },
  {
    id: 'Qwen-53',
    title: '轮到你休息',
    cost: 0,
    kind: '技巧',
    effect: '将一位己方在线伙伴收回手牌。若它受损，摸 1 张牌。每回合限一次。',
    detail: '回手不触发报废，不重置本回合部署次数。重新部署可再次触发上线。',
    can: (p) => (onlinePartners(p).length ? '' : '没有可回手的在线伙伴'),
    score: (p) =>
      onlinePartners(p).some((d) => d.hp < d.max && d.card.id !== 'Qwen-52')
        ? 68
        : p.zone.length === 2 &&
            onlinePartners(p).length === 2 &&
            onlinePartners(p).some((d) => d.card.id === 'Qwen-52') &&
            p.cool > 0
          ? 46
          : 0,
    *resolve(ctx) {
      const d = yield* recall(ctx);
      if (d.hp < d.max) yield* ctx.g.draw(ctx.i);
    },
  },
  {
    id: 'Qwen-54',
    title: '顺路揽件',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点，有在线伙伴改打 3 点。【拆机】从牌库取 1 张与己方场上不同名的伙伴。',
    detail: '取牌库中最靠前的合适伙伴，断电中的同名伙伴也算在场。找不到就不取。',
    damage: (p) => (onlinePartners(p).length ? 3 : 2),
    score: (p, q) => (onlinePartners(p).length ? (q.zone.length ? 86 : 62) : 25),
    *resolve({ p, g, i, o, c, extra, target }) {
      yield* g.strike(o, (onlinePartners(p).length ? 3 : 2) + extra, c.title, target);
      if (g.winner !== null || !target || target.hp > 0) return;
      const next = p.pile.find(
        (card) => isPartnerCard(card) && !p.zone.some((d) => d.card.id === card.id),
      );
      if (next) take(p, p.pile, next);
      g.log(i, c.title + (next ? ' · 取到一张伙伴' : ' · 没有可取的伙伴'));
    },
  },
  {
    id: 'Qwen-55',
    title: '交班奶茶',
    cost: 2,
    kind: '技巧',
    effect:
      '【分支】收回一位己方在线伙伴并回复 3 点生命，或对敌方角色打 2 点且本回合下一张技巧少花 1 费。',
    detail: '没有在线伙伴时只执行第二项。回手不会触发报废或重置部署次数。',
    score: (p, q) => (q.hp <= 2 ? 158 : p.hp <= 15 && onlinePartners(p).length ? 84 : 54),
    *resolve(ctx) {
      const { p, q, g, i, o, c } = ctx;
      if (
        onlinePartners(p).length &&
        (yield* branch(
          ctx,
          '收回一位伙伴，回复 3 点',
          '打 2 点，下一张技巧减 1 费',
          q.hp > 2 && p.hp <= 15,
        ))
      ) {
        yield* recall(ctx);
        yield* g.heal(i, 3, c.title);
      } else {
        p.discount++;
        g.log(i, c.title + ' · 下一张技巧少花 1 费');
        yield* g.damage(o, 2, c.title);
      }
    },
  },
  {
    id: 'Gemini-51',
    title: '我再查一下',
    cost: 1,
    kind: '技巧',
    effect:
      '【分支】从弃牌堆取回 1 张元素牌，或摸 1 张牌。若这是本回合第 3 张主动牌，第二项改为摸 2 张。',
    detail: '没有可取的元素牌时直接摸牌。取回不会再次点亮元素。',
    score: (p) => (p.actions === 2 ? 77 : p.bin.some(element) ? 62 : 28),
    *resolve(ctx) {
      const { p, g, i, c } = ctx;
      const list = p.bin.filter(element).sort(byCost);
      const n = p.actions === 3 ? 2 : 1;
      if (
        list.length &&
        (yield* branch(ctx, '从弃牌堆取回一张元素牌', '摸 ' + n + ' 张牌', n === 1))
      ) {
        const x = yield* chooseCard(ctx, list, '选择元素牌');
        if (x) {
          take(p, p.bin, x);
          g.log(i, c.title + ' · 取回「' + x.title + '」');
        }
      } else yield* g.draw(i, n);
    },
  },
  {
    id: 'Gemini-52',
    title: '投一份样本',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。可将手里 1 张元素牌放回牌库底，改打 3 点。',
    detail: '放回的元素不算打出，不会点亮新元素，也不会熄灭已点亮的元素。双盲实验可以找回它。',
    damage: (p) => (p.hand.some(element) ? 3 : 1),
    score: (p) => (p.hand.some(element) ? 75 : 11),
    *resolve(ctx) {
      const { g, o, p, i, c, extra, target } = ctx;
      const x = yield* chooseCard(
        ctx,
        p.hand.filter(element).sort((a, b) => b.cost - a.cost),
        '选择放回牌库底的元素牌',
        true,
      );
      if (x) {
        p.hand.splice(p.hand.indexOf(x), 1);
        p.pile.push(x);
        g.log(i, c.title + ' · 将一张元素牌放到牌库底');
      }
      yield* g.strike(o, (x ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Gemini-53',
    title: '双盲实验',
    cost: 1,
    kind: '任务',
    effect: '【倒计时 2】从牌库取出原费最低与最高的元素牌各 1 张。',
    detail:
      '先取最低费，再从剩余元素中取最高费。同费取靠前的。只剩一张就只拿一张，不会直接点亮元素。',
    countdown: 2,
    score: (p) => (p.hand.length <= 8 ? 72 : 32),
    complete({ p, g, i, c }) {
      const low = p.pile.filter(element).sort(byCost)[0];
      if (low) take(p, p.pile, low);
      const high = p.pile.filter(element).sort((a, b) => b.cost - a.cost)[0];
      if (high) take(p, p.pile, high);
      g.log(i, c.title + ' · 取得 ' + (Number(!!low) + Number(!!high)) + ' 张元素牌');
    },
  },
  {
    id: 'Gemini-54',
    title: '快问快答',
    cost: 2,
    kind: '攻击',
    effect: '【分支】打 2 点且本回合下一张技巧少花 1 费，或【连发 3】每段打 1 点。',
    detail: '连发能把剩余伤害分散开，第一项则有助于凑齐第三张主动牌。',
    damage: 3,
    score: (p) =>
      p.actions === 1 && p.hand.some((x) => x.kind === '技巧' && x.cost > 0) ? 82 : 58,
    *resolve(ctx) {
      const { g, p, q, i, o, c, extra, target } = ctx;
      const canChain = p.actions === 2 && p.hand.some((x) => x.kind === '技巧' && x.cost > 0);
      const plan = canChain && (target ? target.hp <= 2 + extra : q.hp > 3 + extra);
      if (yield* branch(ctx, '打 2 点，下一张技巧减 1 费', '连发 3 段，每段打 1 点', plan)) {
        p.discount++;
        g.log(i, c.title + ' · 下一张技巧少花 1 费');
        yield* g.strike(o, 2 + extra, c.title, target);
      } else
        for (let k = 0; k < 3 && g.winner === null; k++) {
          if (target && !q.zone.includes(target)) break;
          yield* g.strike(o, 1 + (k === 0 ? extra : 0), c.title + ' · ' + (k + 1) + '/3', target);
        }
    },
  },
  {
    id: 'Gemini-55',
    title: '拆开看看！',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点，对设备改打 3 点。【拆机】获得 1 点临时算力。',
    damage: 2,
    score: (_, q) => (q.zone.length ? 84 : 26),
    *resolve({ g, i, o, p, c, extra, target }) {
      yield* g.strike(o, (target ? 3 : 2) + extra, c.title, target);
      if (g.winner === null && target && target.hp === 0) {
        p.bonus++;
        g.log(i, c.title + ' · 拆机，临时算力 +1');
      }
    },
  },
  {
    id: 'Gemini-56',
    title: '实验室炸了！',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。可移除一台己方在线设备改打 5 点，移除任务则改打 7 点。',
    detail: '先选攻击目标，再决定要不要移除。移除的卡进入弃牌堆，不触发报废，也不结算倒计时。',
    damage: (p) => (active(p).some((d) => d.card.kind === '任务') ? 7 : active(p).length ? 5 : 3),
    score: (p) => (active(p).some((d) => d.card.kind === '任务') ? 93 : active(p).length ? 72 : 34),
    *resolve({ g, i, o, p, q, c, extra, target }) {
      const devices = active(p).sort(
        (a, b) =>
          4 * (Number(b.card.kind === '任务') - Number(a.card.kind === '任务')) + a.hp - b.hp,
      );
      let amount = 3;
      if (devices.length) {
        const choices = devices.map((d) => ({
          label: '移除「' + d.card.title + '」',
          info: (d.card.kind === '任务' ? '打 7 点' : '打 5 点') + '，不触发报废',
        }));
        choices.push({ label: '保留设备', info: '打 3 点' });
        const enough = (target?.hp ?? q.hp) <= 3 + extra;
        const [j] = yield* g.choose(i, c.title + ' · 选择移除的设备', choices, [
          enough ? devices.length : 0,
        ]);
        const d = devices[j];
        if (d) {
          amount = d.card.kind === '任务' ? 7 : 5;
          g.remove(i, d, '被实验消耗');
        }
      }
      yield* g.strike(o, amount + extra, c.title, target);
    },
  },
];

export const builds: Build[] = [
  {
    hero: 'Claude',
    name: '撤销处罚',
    style: '加费换伤',
    plan: '先给首张牌加费。想拖慢连招就保留处罚，想抢血则先打「非常抱歉」，最后用「撤销处罚」把加费换成伤害。',
    mulligan: '留「温馨提醒」「请亲启」「撤销处罚」。对方依赖设备时留「吊销设备权限」。',
    combo:
      '4 费打「温馨提醒」选加费。「非常抱歉」打 4 点，再用「撤销处罚」打 4 点，合计 8 点。对手下回合不再多付这笔费用。',
    counter:
      '用「请求超时」打断温馨提醒，或者用护主挡住后两张攻击。如果对方主动撤罚，抓住下回合重新铺场。',
    core: ['Claude-51', 'Claude-33', 'Claude-53'],
    own: [31, 31, 33, 33, 35, 35, 36, 36, 43, 43, 45, 45, 51, 51, 52, 53, 53, 54, 55, 56],
    neutral: [1, 1, 12, 12, 15, 34, 55, 62, 63, 66],
  },
  {
    hero: 'Qwen',
    name: '弹性排班',
    style: '回手换班',
    plan: '用支付宝回血或用夸克补牌，再收回手牌，让天猫独占运行区。需要挡刀时留下 Qwen4-35B，下一轮改为集体攻击。',
    mulligan: '留「天猫」「支付宝」「轮到你休息」。遇到护主和任务多的对手，留「顺路揽件」。',
    combo:
      '场上仅有天猫，自己损失至少 2 血。有 5 费时花 1 费部署支付宝选回血，3 费「您的外卖到了」打 5。用 0 费「轮到你休息」收回支付宝，留 1 费让独占的天猫再打 2，共 7 点。',
    counter: '直接拆掉天猫，或在对手回收伙伴时打出「请求超时」。护主挡不住你对另一台设备的攻击。',
    core: ['Qwen-51', 'Qwen-52', 'Qwen-53'],
    own: [21, 21, 22, 22, 31, 31, 38, 40, 40, 44, 44, 51, 51, 52, 52, 53, 54, 54, 55, 55],
    neutral: [12, 12, 31, 34, 52, 57, 61, 61, 65, 69],
  },
  {
    hero: 'Gemini',
    name: '猫猫实验室',
    style: '样本转化',
    plan: '把多余的元素牌作为样本换伤害，再靠「双盲实验」补手牌。也可以在实验完成前把任务消耗掉，提前打出高伤害。',
    mulligan: '留「双盲实验」「投一份样本」和一张元素牌。有实验才考虑留「实验室炸了！」。',
    combo:
      '已有在线的双盲实验，手里有一张元素牌。花 1 费打「投一份样本」把元素放回牌库底，打 3 点。再用 3 费「实验室炸了！」移除任务打 7 点，合计 10 点，放弃本次实验的取牌。',
    counter:
      '提前拆实验或让它断电。断电期间对方不能消耗它，但倒计时也会暂停，记得留意恢复运行的时机。',
    core: ['Gemini-52', 'Gemini-53', 'Gemini-56'],
    own: [31, 31, 32, 32, 33, 33, 34, 34, 35, 36, 37, 51, 52, 52, 53, 53, 54, 55, 56, 56],
    neutral: [1, 1, 7, 12, 12, 19, 52, 53, 63, 67],
  },
];
