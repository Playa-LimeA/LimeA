import type { Spec } from './types.ts';
import type { Device, Fighter } from './engine.ts';

function salvageValue(d: Device) {
  if (d.hp === 1 && !d.offline && d.card.effect.includes('【报废】')) return 10;
  return d.hp - (d.guard ? 2 : 0) - (d.card.kind === '任务' ? 3 : 0);
}
function repairs(p: Fighter) {
  return p.zone.some((d, i) =>
    p.zone.some((x, j) => i !== j && x.hp < x.max && salvageValue(d) > 0),
  );
}

export const cards: Spec[] = [
  {
    id: 'Neutral-71',
    title: '版本比对',
    kind: '技巧',
    cost: 1,
    effect: '看牌库顶的 3 张牌，选 1 张加入手牌，其余按原顺序放回牌库底。',
    detail: '不足 3 张时只看现有的牌。牌库为空时无法使用。对手只知道你选了一张。',
    can: (p) => (p.pile.length ? '' : '牌库已空'),
    score: (p) => (p.hand.length < 4 ? 62 : p.energy >= 3 ? 48 : 30),
    *resolve({ p, g, i, c, q }) {
      const pool = p.pile.slice(0, 3);
      if (!pool.length) return;
      const values = pool.map((card) => {
        const needDefence = p.hp <= 8 && card.kind === '应对';
        const usable =
          g.price(p, card) <= p.energy &&
          (!p.deployed || ['技巧', '攻击', '应对'].includes(card.kind));
        return (
          Number(needDefence) * 9 +
          Number(usable) * 5 +
          Number(card.kind === '攻击') * (q.hp <= 6 ? 5 : 2) +
          Number(!p.hand.some((other) => other.id === card.id))
        );
      });
      const [index = 0] =
        pool.length > 1
          ? yield* g.choose(
              i,
              c.title + ' · 留下哪一张？',
              pool.map((card) => ({
                label: card.title,
                card,
                info: card.cost + ' 费 · ' + card.effect,
              })),
              [values.indexOf(Math.max(...values))],
              '其余牌按原顺序放回牌库底。',
            )
          : [0];
      p.pile.splice(0, pool.length);
      p.hand.push(pool.splice(index, 1)[0]!);
      p.pile.push(...pool);
      g.log(i, c.title + ' · 选取 1 张牌，另有 ' + pool.length + ' 张置底');
    },
  },
  {
    id: 'Neutral-72',
    title: '算力期货',
    kind: '任务',
    cost: 1,
    effect: '【倒计时 1】获得 2 点临时算力。',
    detail:
      '临时算力只在任务完成的回合有效，优先花掉，不能用来触发闲时。任务被提前拆掉则没有收益。',
    score: (p) =>
      p.hp > 5 && p.hand.length >= 3 && !p.zone.some((d) => d.card.id === 'Neutral-72') ? 68 : 15,
    countdown: 1,
    *complete({ p, g, i, c }) {
      p.bonus += 2;
      g.log(i, c.title + ' · 临时算力 +2');
      yield { seat: i, stage: 'effect', title: c.title + ' · 临时算力 +2' };
    },
  },
  {
    id: 'Neutral-73',
    title: '拆东补西',
    kind: '技巧',
    cost: 1,
    effect: '对一台己方设备打 1 点，其他己方设备各恢复 2 点耐久。摸 1 张牌。',
    detail: '可以只剩一台设备。若它因此报废，先结算报废，再维修和摸牌。修复耐久不会恢复供电。',
    can: (p) => (p.zone.length ? '' : '需要一台己方设备'),
    score: (p) => (p.zone.some((d) => salvageValue(d) === 10) ? 79 : repairs(p) ? 69 : 0),
    *resolve({ p, g, i, c }) {
      const targets = p.zone.slice();
      if (!targets.length) return;
      const values = targets.map(salvageValue);
      const [idx = 0] =
        targets.length === 1
          ? [0]
          : yield* g.choose(
              i,
              c.title + ' · 拆哪一台？',
              targets.map((d) => ({
                label: g.deviceLabel(d),
                info:
                  d.hp +
                  '/' +
                  d.max +
                  ' 耐久 · ' +
                  (d.hp === 1 ? '将被拆除' : '耐久 −1') +
                  (d.offline ? ' · 断电' : ''),
              })),
              [values.indexOf(Math.max(...values))],
              '其余设备各恢复 2 点耐久。',
            );
      const donor = targets[idx];
      yield* g.strike(i, 1, c.title, donor);
      if (g.winner !== null) return;
      for (const d of p.zone) if (d !== donor) g.repair(i, d, 2, c.title);
      yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-74',
    title: '蜜罐服务器',
    kind: '设备',
    cost: 2,
    guard: true,
    effect: '【护主】【报废】【两难】对手选择让自己的角色受 2 点伤害，或让你摸 2 张牌。',
    detail: '由对手做决定。即使你自己拆掉蜜罐，也由对手选。断电时拆除可避开两难。',
    score: (p) => (p.hp <= 9 ? 92 : p.zone.some((d) => d.guard && !d.offline) ? 28 : 65),
    *broken({ p, q, g, i, o, c }) {
      const dmg = yield* g.yes(
        o,
        c.title + ' · 两难',
        '对方的蜜罐已报废。你的生命 ' + q.hp + '，对方手牌 ' + p.hand.length + ' 张。',
        '我方角色受 2 点伤害',
        '对方摸 2 张牌',
        q.hp > 7 && p.hand.length <= 4 && p.pile.length >= 2,
      );
      g.log(o, c.title + (dmg ? ' · 选择承受 2 点伤害' : ' · 选择让对方摸 2 张牌'));
      if (dmg) yield* g.damage(o, 2, c.title);
      else yield* g.draw(i, 2);
    },
  },
  {
    id: 'Neutral-75',
    title: '抢跑测试',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点并摸 1 张牌。【首发】改为打 4 点，不摸牌。',
    detail: '普攻或使用技能后仍能首发。先用临时算力卡再打这张牌，则会摸牌。',
    damage: (p) => (p.actions === 0 ? 4 : 2),
    score: (p) => (p.actions === 0 ? 82 : p.hand.length <= 3 ? 68 : 37),
    *resolve({ g, p, i, o, c, target, extra }) {
      const first = p.actions === 1;
      yield* g.strike(o, (first ? 4 : 2) + extra, c.title, target);
      if (!first && g.winner === null) yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-76',
    title: '雪崩测试',
    kind: '攻击',
    cost: 3,
    effect: '打 3 点。若命中设备，超出其剩余耐久的伤害转给敌方角色。',
    detail:
      '例：打在 1 耐久的护主上，先处理报废，再对角色打 2 点。H100 的加伤计入溢出，溢出伤害可以应对。',
    damage: 3,
    score: (_, q) =>
      q.zone.some((d) => d.guard && !d.offline && d.hp < 3)
        ? 89
        : q.zone.some((d) => d.hp <= 2)
          ? 63
          : 25,
    *resolve({ g, o, q, c, target, extra }) {
      const amount = 3 + extra;
      const spill = target && q.zone.includes(target) ? Math.max(0, amount - target.hp) : 0;
      yield* g.strike(o, amount, c.title, target);
      if (g.winner === null && spill) yield* g.damage(o, spill, c.title + ' · 溢出');
    },
  },
];
