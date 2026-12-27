import type { Card, Device, Fighter, Flow } from './engine.ts';
import type { Context, Spec } from './types.ts';

// 在结算时决定分支，此时技巧牌已经通过了「请求超时」。
function* branch({ g, i, c }: Context, a: string, b: string, preferA: boolean): Flow<boolean> {
  const first = yield* g.yes(i, c.title + ' · 分支', '请选择其中一种效果。', a, b, preferA);
  g.log(i, c.title + ' · ' + (first ? a : b));
  return first;
}
function* pick(
  { g, i, c }: Context,
  zone: Device[],
  instruction: string,
  score: (d: Device) => number,
): Flow<Device> {
  if (zone.length === 1) return zone[0]!;
  const best = zone.reduce((index, d, j) => (score(d) > score(zone[index]!) ? j : index), 0);
  const [j] = yield* g.choose(
    i,
    c.title + ' · ' + instruction,
    zone.map((d) => ({
      label: g.deviceLabel(d),
      info: [
        d.hp + '/' + d.max + ' 耐久',
        d.offline ? '断电' : '在线',
        d.guard ? '护主' : '',
        d.left > 0 ? '剩 ' + d.left + ' 次' : '',
        d.countdown ? '倒计时 ' + d.countdown : d.card.kind === '任务' ? '进度 ' + d.progress : '',
      ]
        .filter(Boolean)
        .join(' · '),
    })),
    [best],
  );
  return zone[j]!;
}
const gear = (c: Card) => !['技巧', '应对', '攻击'].includes(c.kind);
const recent = (p: Fighter) => p.bin.slice().reverse().find(gear);
const canRepair = (d: Device) => d.offline || d.hp < d.max;
const danger = (p: Fighter) => p.zone.filter((d) => d.hp <= 2).length;
const ownOne = (p: Fighter) => p.zone.length === 1;
const more = (p: Fighter, q: Fighter) => q.zone.length > p.zone.length;
const safeToSell = (p: Fighter) =>
  p.zone.some(
    (d) =>
      !d.guard &&
      (d.offline || d.hp === 1 || d.card.id === 'Neutral-33' || d.card.id === 'DeepSeek-33'),
  );
function* dismantle({ g, q, c, o, target, extra }: Context, n: number): Flow<boolean> {
  const live = target && target.hp > 0 && q.zone.includes(target);
  yield* g.strike(o, n + extra, c.title, target);
  return !!(live && target.hp === 0 && g.winner === null);
}
export const cards: Spec[] = [
  {
    id: 'Neutral-51',
    title: '值班热线',
    cost: 1,
    kind: '技巧',
    effect: '【分支】回复 1 点生命并摸 1 张牌，或使一台己方设备恢复供电并修复 2 点耐久。',
    detail: '只可选断电或受损的设备。恢复供电不触发上线。',
    score: (p) =>
      p.zone.some((d) => d.offline || (d.hp === 1 && d.guard)) ? 86 : p.hp < 20 ? 54 : 23,
    *resolve(ctx) {
      const { g, i, c, p } = ctx;
      const pool = p.zone.filter(canRepair);
      if (
        !pool.length ||
        (yield* branch(
          ctx,
          '回复 1 点生命，摸 1 张牌',
          '恢复一台设备供电，修复 2 点耐久',
          !pool.some((d) => d.offline || (d.hp === 1 && d.guard)),
        ))
      ) {
        yield* g.heal(i, 1, c.title);
        if (g.winner === null) yield* g.draw(i);
        return;
      }
      const chosen = yield* pick(
        ctx,
        pool,
        '选择修复对象',
        (d) => Number(d.offline) * 10 + Number(d.guard) * 2 - d.hp,
      );
      if (chosen.offline) {
        chosen.offline = false;
        g.log(i, c.title + ' · ' + chosen.card.title + ' 恢复供电');
      }
      g.repair(i, chosen, 2, c.title);
    },
  },
  {
    id: 'Neutral-52',
    title: '二手市场',
    cost: 0,
    kind: '技巧',
    effect: '撤下己方一台设备，不触发报废。【分支】摸 1 张牌或获得 1 点临时算力。每回合限一次。',
    detail: '设备进入弃牌堆。此技巧被取消时保留设备。',
    can: (p) => (p.zone.length ? '' : '需要一台己方设备'),
    score: (p) => (safeToSell(p) ? (p.energy === 0 ? 62 : 33) : 0),
    *resolve(ctx) {
      const { g, i, p, c } = ctx;
      if (!p.zone.length) return;
      const d = yield* pick(
        ctx,
        p.zone,
        '选择撤下的设备',
        (d) =>
          Number(d.offline) * 5 +
          Number(d.card.id === 'Neutral-33' || d.card.id === 'DeepSeek-33') * 4 -
          d.hp -
          Number(d.guard) * 6 -
          Number(d.card.kind === '任务') * 3,
      );
      g.remove(i, d, '由二手市场撤下');
      const need = p.hand.some(
        (x) => x.kind !== '应对' && g.price(p, x) === p.energy + 1 && (!p.deployed || !gear(x)),
      );
      if (yield* branch(ctx, '摸 1 张牌', '获得 1 点临时算力', !need)) yield* g.draw(i);
      else {
        p.bonus++;
        yield { stage: 'effect', seat: i, title: c.title + ' · 临时算力 +1' };
      }
    },
  },
  {
    id: 'Neutral-53',
    title: '弹性扩容',
    cost: 2,
    kind: '技巧',
    effect: '【分支】从牌库拿第一张攻击牌或第一张运行区牌。找不到则摸 1 张牌。',
    detail: '运行区牌包括伙伴、Agent、任务、设备、硬件和架构。拿牌不改变其余牌的顺序。',
    score: (p) =>
      !p.hand.some((c) => c.kind === '攻击') || (!p.zone.length && !p.hand.some(gear)) ? 62 : 17,
    *resolve(ctx) {
      const { p, g, i, c } = ctx;
      const attack = yield* branch(
        ctx,
        '拿第一张攻击牌',
        '拿第一张运行区牌',
        p.zone.length > 0 || p.hand.some(gear),
      );
      const index = p.pile.findIndex((x) => (attack ? x.kind === '攻击' : gear(x)));
      if (index < 0) {
        yield* g.draw(i);
        return;
      }
      p.hand.push(...p.pile.splice(index, 1));
      g.log(i, c.title + ' · 拿到 1 张' + (attack ? '攻击牌' : '运行区牌'));
    },
  },
  {
    id: 'Neutral-54',
    title: '代码托管',
    cost: 2,
    kind: '技巧',
    effect: '取回最后进入己方弃牌堆的运行区牌。若是 Agent，再摸 1 张牌。',
    detail: '可以取回曾被替换、撤下或耗尽的运行区牌。再次部署要重新付费。',
    can: (p) => (recent(p) ? '' : '弃牌堆里没有运行区牌'),
    score: (p) => (recent(p)?.kind === 'Agent' ? 69 : p.zone.length < 2 ? 44 : 10),
    *resolve({ g, i, p, c }) {
      const x = recent(p);
      if (!x) return;
      p.bin.splice(p.bin.indexOf(x), 1);
      p.hand.push(x);
      g.log(i, c.title + ' · 取回「' + x.title + '」');
      if (x.kind === 'Agent') yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-55',
    title: '沙箱隔离',
    cost: 2,
    kind: '技巧',
    effect: '选一台敌方设备，将原牌退回对手手牌，不触发报废。',
    detail: '可以退回伙伴或任务。重新部署时耐久、进度和额外护主等均重置，上线效果也会重触发。',
    can: (_, q) => (q.zone.length ? '' : '需要一台敌方设备'),
    score: (_, q) =>
      q.zone.some((d) => (d.guard && !d.offline) || d.card.kind === '任务')
        ? 83
        : q.zone.length >= 2
          ? 50
          : 14,
    *resolve(ctx) {
      const { g, i, q, c } = ctx;
      if (!q.zone.length) return;
      const d = yield* pick(
        ctx,
        q.zone,
        '选择退回的敌方设备',
        (d) => g.value(d) + Number(d.card.kind === '任务') * 9 + d.hp - Number(d.offline) * 6,
      );
      q.zone.splice(q.zone.indexOf(d), 1);
      q.hand.push(d.card);
      g.log(i, c.title + ' · 「' + d.card.title + '」返回对手手牌');
    },
  },
  {
    id: 'Neutral-56',
    title: '全网检修',
    cost: 2,
    kind: '技巧',
    effect: '所有设备各受 2 点伤害。先己方后对方，各自从左往右结算。',
    detail: '每台设备受伤后先结算其报废。若有人生命归零，后续设备不再受伤。',
    can: (p, q) => (p.zone.length + q.zone.length ? '' : '场上没有设备'),
    score: (p, q) =>
      danger(q) > danger(p) && q.zone.length >= p.zone.length
        ? 80
        : q.zone.length > p.zone.length + 1
          ? 54
          : 0,
    *resolve({ g, i, o, p, q, c }) {
      for (const [seat, zone] of [
        [i, [...p.zone]],
        [o, [...q.zone]],
      ] as const) {
        for (const d of zone) {
          if (g.winner !== null) return;
          yield* g.strike(seat, 2, c.title, d);
        }
      }
    },
  },
  {
    id: 'Neutral-57',
    title: '反向扩容',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。若对方占用的运行位比你多，改为打 4 点。',
    detail: '断电设备仍占用运行位。',
    damage: (p, q) => (more(p, q) ? 4 : 2),
    score: (p, q) => (more(p, q) ? 81 : 26),
    *resolve({ g, p, q, o, c, target, extra }) {
      yield* g.strike(o, (more(p, q) ? 4 : 2) + extra, c.title, target);
    },
  },
  {
    id: 'Neutral-58',
    title: '拾荒脚本',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。【拆机】摸 2 张牌。',
    damage: 1,
    score: (_, q) => (q.zone.some((d) => d.hp === 1) ? 82 : 17),
    *resolve(ctx) {
      if (yield* dismantle(ctx, 1)) yield* ctx.g.draw(ctx.i, 2);
    },
  },
  {
    id: 'Neutral-59',
    title: '断路器',
    cost: 2,
    kind: '攻击',
    effect: '打 2 点。【拆机】获得 1 点临时算力并回复 1 点生命。',
    damage: 2,
    score: (_, q) => (danger(q) ? 83 : 23),
    *resolve(ctx) {
      if (!(yield* dismantle(ctx, 2))) return;
      const { p, g, i, c } = ctx;
      p.bonus++;
      g.log(i, c.title + ' · 拆机获得 1 点临时算力');
      yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'Neutral-60',
    title: '交叉火力',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点，再对敌方其他每台设备打 1 点。',
    detail: '指定角色时波及敌方所有设备。指定设备时其余设备从左往右受伤，不波及角色。',
    damage: 3,
    score: (_, q) => (q.zone.length >= 2 || q.zone.some((d) => d.hp === 1) ? 85 : 35),
    *resolve({ g, o, c, q, target, extra }) {
      const others = q.zone.filter((d) => d !== target);
      yield* g.strike(o, 3 + extra, c.title, target);
      for (const d of others) {
        if (g.winner !== null) return;
        yield* g.strike(o, 1, c.title, d);
      }
    },
  },
  {
    id: 'Neutral-61',
    title: '独享带宽',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。【独占】改为打 5 点。',
    detail: '己方只占用一个运行位时生效，断电设备也占位。',
    damage: (p) => (ownOne(p) ? 5 : 3),
    score: (p) => (ownOne(p) ? 80 : 30),
    *resolve({ g, o, c, p, target, extra }) {
      yield* g.strike(o, (ownOne(p) ? 5 : 3) + extra, c.title, target);
    },
  },
  {
    id: 'Neutral-62',
    title: '兜底协议',
    cost: 4,
    kind: '攻击',
    effect: '打 5 点。若本次攻击前你的生命低于对方，再回复 2 点生命。',
    detail: '先比较生命再造成伤害，复算时重新比较。',
    damage: 5,
    score: (p, q) => (p.hp < q.hp ? 87 : 48),
    *resolve({ g, i, o, c, p, q, target, extra }) {
      const lower = p.hp < q.hp;
      yield* g.strike(o, 5 + extra, c.title, target);
      if (lower && g.winner === null) yield* g.heal(i, 2, c.title);
    },
  },
  {
    id: 'Neutral-63',
    title: '动态路由',
    cost: 2,
    kind: '攻击',
    effect: '【分支】打 3 点，或打 1 点并摸 1 张牌。',
    detail: '选好目标后选择效果。复算时目标不变，可以重选分支。',
    damage: 3,
    score: (p) => (p.hand.length <= 3 ? 62 : 45),
    *resolve(ctx) {
      const { g, i, o, p, q, c, target, extra } = ctx;
      const hard = yield* branch(
        ctx,
        '打 3 点',
        '打 1 点并摸 1 张牌',
        target ? target.hp > 1 + extra : p.hand.length >= 3 || q.hp <= 6,
      );
      yield* g.strike(o, (hard ? 3 : 1) + extra, c.title, target);
      if (!hard && g.winner === null) yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-64',
    title: '备用机箱',
    cost: 1,
    kind: '硬件',
    effect: '【护主】【上线】这台设备失去 1 点耐久。',
    detail: '上线后为 2/3 耐久，可再修复到 3 点。',
    guard: true,
    score: (p) => (p.hp < 11 ? 93 : p.zone.length < 2 ? 61 : 17),
    *enter({ g, i, self, c }) {
      yield* g.strike(i, 1, c.title, self);
    },
  },
  {
    id: 'Neutral-65',
    title: '个人工作站',
    cost: 2,
    kind: '硬件',
    effect: '【限次 3】【独占】自己回合开始时，获得 1 点临时算力。',
    detail: '其他设备会占去独享资源。断电或不满足独占时不消耗次数。',
    uses: 3,
    score: (p) => (p.zone.length === 0 ? 77 : 9),
    start({ g, i, p, self }) {
      if (ownOne(p)) {
        p.bonus++;
        g.use(i, self, '独占 · 临时算力 +1');
      }
    },
  },
  {
    id: 'Neutral-66',
    title: '旁听席',
    cost: 2,
    kind: '架构',
    effect: '【限次 3】【监听 2】摸 1 张牌。',
    uses: 3,
    score: (p, q) => (p.hand.length > 7 ? 8 : q.id === 'Gemini' ? 66 : 42),
    *watch({ g, i, self }) {
      g.use(i, self, '监听 · 摸 1 张牌');
      yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-67',
    title: '离线训练',
    cost: 2,
    kind: '任务',
    effect: '【倒计时 2】【分支】摸 3 张牌，或回复 4 点生命。',
    detail: '在任务完成时再选择，满血时回血无收益。',
    countdown: 2,
    score: (p) => (p.hp <= 16 || p.hand.length < 6 ? 65 : 23),
    *complete(ctx) {
      const { g, i, p, c } = ctx;
      if (
        yield* branch(
          ctx,
          '摸 3 张牌',
          '回复 4 点生命',
          p.hp > 16 || (p.hp > 10 && p.hand.length <= 2 && p.pile.length >= 3),
        )
      )
        yield* g.draw(i, 3);
      else yield* g.heal(i, 4, c.title);
    },
  },
  {
    id: 'Neutral-68',
    title: '超算排队',
    cost: 3,
    kind: '任务',
    effect: '【倒计时 2】对敌方角色打 5 点。',
    detail: '自动伤害不受护主限制，可以使用应对。',
    countdown: 2,
    score: (p, q) => (p.hp > 8 && q.hp > 5 ? 74 : 26),
    *complete({ g, o, c }) {
      yield* g.damage(o, 5, c.title);
    },
  },
  {
    id: 'Neutral-69',
    title: '日志采样',
    cost: 2,
    kind: 'Agent',
    effect: '【闲时 1】对敌方耐久最低的设备打 1 点。没有设备时改为自己回复 1 点生命。',
    detail: '包括断电设备，耐久相同优先左侧。',
    score: (p, q) => (q.zone.length && danger(q) ? 76 : p.hp <= 15 ? 60 : 34),
    *idle({ g, i, o, p, q, c }) {
      if (p.ap < 1) return;
      const d = [...q.zone].sort((a, b) => a.hp - b.hp)[0];
      if (d) yield* g.strike(o, 1, c.title, d);
      else yield* g.heal(i, 1, c.title);
    },
  },
];
