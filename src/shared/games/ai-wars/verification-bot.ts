import { HERO, type Card, type Device, type Duel, type Fighter, type Option } from './engine.ts';

// 「我再验一遍」面对回血时要集中伤害。只识别自己的预组和对方公开的角色。
export function playsVerification(p: Fighter, rival: Fighter) {
  return p.id === 'GLM' && rival.id === 'DeepSeek' && !!p.list?.includes('GLM-39');
}

const copy = 'GLM-03',
  finish = 'GLM-05',
  idea = 'GLM-32',
  cross = 'GLM-37',
  dismantle = 'GLM-38',
  reverse = 'GLM-39',
  peak = 'Neutral-38';
const keep = new Set([copy, finish, idea, peak]);
export function redrawVerification(hand: Card[]) {
  return hand.flatMap((c, j) => (keep.has(c.id) ? [] : [j]));
}

// 保留高伤害的复算目标。第二张同回合不能用的复算可以换走。
export function verificationRank(hand: Card[]) {
  const values: Record<string, number> = {
    [finish]: 17,
    [copy]: hand.filter((c) => c.id === copy).length > 1 ? 6 : 16,
    [peak]: 15,
    [idea]: 14,
    'Bonus-01': 15,
    'Neutral-12': 13,
    'GLM-02': 11,
    'GLM-01': 10,
    'GLM-04': 9,
    'Neutral-01': 8,
    [reverse]: 3,
    'GLM-07': 3,
    'GLM-08': 2,
  };
  return (c: Card) => values[c.id] ?? 5;
}

function guard(d: Device) {
  return d.guard && !d.offline && d.hp > 0;
}

function dismantleIndex(p: Fighter, q: Fighter) {
  if (p.copy || p.attacked || q.hp <= 3) return -1;
  return q.zone.findIndex((d) => d.hp <= 3);
}

// 没有护主时，第 0 项是本体。有护主时先清掉它，防止复算落在其他设备上。
export function verificationTarget(p: Fighter, q: Fighter, card?: Card) {
  const wall = q.zone.findIndex(guard);
  if (wall >= 0) return wall;
  if (card?.id === dismantle) return 1 + dismantleIndex(p, q);
  return 0;
}

// 只看手中已有的伤害。用引擎的费用和伤害预估试排顺序，未知的摸牌和对方应对
// 不算入计划。限制每次决策的尝试次数，实际出牌后重新计算。
type Preview = Pick<Duel, 'predict' | 'price' | 'round'>;
function findFinish(g: Preview, p: Fighter, q: Fighter, hp: number) {
  const order = [
    'Bonus-01',
    idea,
    'skill',
    'Neutral-01',
    'GLM-04',
    reverse,
    copy,
    peak,
    cross,
    'GLM-07',
    'Neutral-04',
    dismantle,
    finish,
  ];
  let budget = 160;
  function search(current: Fighter, remaining: number): string | undefined {
    if (!current.basic && current.energy && remaining <= 1) return 'basic';
    for (const id of order) {
      if (budget <= 0) break;
      const skill = id === 'skill';
      const c = current.hand.find((card) => card.id === id);
      if (skill) {
        if (current.cool || current.stock !== 6) continue;
      } else {
        if (
          !c ||
          current.used.has(id) ||
          (c.readyTurn ?? 0) > current.turn ||
          g.price(current, c) > current.energy
        )
          continue;
        if ((id === copy || id === reverse) && current.copy) continue;
        if (id === reverse && current.stock < 2) continue;
        if (id === dismantle && verificationTarget(current, q, c) !== 0) continue;
      }
      budget--;
      // 预演只覆盖当前分支，不改动实际手牌、已用标记或临时算力。
      const next: Fighter = Object.create(current);
      if (skill) {
        next.stock = 0;
        next.cool = HERO(next.id).cooldown;
        next.ulted = true;
        next.bonus += 6;
      } else if (c) {
        next.hand = current.hand.filter((card) => card !== c);
        next.actions++;
        next.pay(g.price(current, c));
        if (id === 'Bonus-01') next.bonus++;
        if (id === copy || id === reverse) {
          next.copy = true;
          next.used = new Set(current.used).add(id);
          if (id === reverse) next.stock -= 2;
        }
      }
      const hit = c?.kind === '攻击' ? g.predict(current, q, c) : 0;
      if (hit >= remaining) return id;
      if (hit) {
        next.attacked = true;
        next.copy = false;
        if (id === cross) next.temp = { ...next.temp, 交叉验证: 1 };
        if (id === 'GLM-04' && !current.actions) next.stock = Math.min(6, current.stock + 1);
      }
      if (search(next, remaining - hit)) return id;
    }
    return undefined;
  }
  return search(p, hp);
}

/** 每次行动后重新观察公开局面，未覆盖的选择沿用通用评分。 */
export function verificationMove(g: Preview, p: Fighter, q: Fighter, options: Option[]) {
  const moves = new Map<string, number>();
  options.forEach((o, index) => {
    const key = o.card?.id ?? o.action;
    if (!o.reason && key && !moves.has(key)) moves.set(key, index);
  });
  const can = (id: string) => moves.has(id);
  const play = (id: string) => moves.get(id);
  const wall = q.zone.find(guard);
  const hp =
    q.hp + Number(!q.hurtThisTurn && q.zone.some((d) => !d.offline && d.card.id === 'Neutral-19'));
  const attacks = p.hand.filter((c) => c.kind === '攻击');
  const energy = p.energy;
  const predict = (c: Card) => g.predict(p, q, c);
  if (!wall) {
    if (hp === 1 && can('basic')) return play('basic');
    const lethal = attacks.find((c) => can(c.id) && predict(c) >= hp);
    if (lethal) return play(lethal.id);
    // 两点思考就足够打完时，别先开大清空思考。
    if (!p.copy && can(reverse) && can(cross) && energy >= 2) {
      const pair = energy >= 3 && attacks.filter((c) => c.id === cross).length >= 2;
      if (hp <= (pair ? 7 : 4)) return play(reverse);
    }
    if (attacks.length && (can('skill') || hp <= 3 * (energy + Number(can('Bonus-01'))) + 1)) {
      const next = findFinish(g, p, q, hp);
      if (next && can(next)) return play(next);
    }
  }
  if (wall?.hp === 1 && can('basic')) return play('basic');
  if (!p.copy && can(dismantle) && (wall || dismantleIndex(p, q) >= 0)) return play(dismantle);
  if (wall && !p.copy) {
    if (can('GLM-04')) return play('GLM-04');
  }

  // 零碎伤害会送给 DeepSeek 回复、饭票和反击机会。安全期先部署、过牌，
  // 到算力上限、手牌快满或血量告急时主动出击。
  if (
    !p.attacked &&
    !p.copy &&
    !p.ulted &&
    !p.bonus &&
    p.actions < 2 &&
    p.hp >= 7 &&
    hp >= 9 &&
    g.round < 8
  ) {
    if (can('Neutral-17') && !p.zone.some((d) => d.card.id === 'Neutral-17'))
      return play('Neutral-17');
    if (p.stock === 5 && can('GLM-31')) return play('GLM-31');
    if (can('GLM-01')) return play('GLM-01');
    if (can('GLM-02')) return play('GLM-02');
    if (attacks.length < 7 && p.hand.length < 10) return play('end');
  }

  if (!wall && !p.copy) {
    // 先用思考加成，开大或逆向验证后就可能跌破 4 点。
    if (p.stock >= 4 && can(idea) && (can('skill') || energy >= 3)) return play(idea);
    if (
      can(reverse) &&
      can(cross) &&
      energy >= 2 &&
      !can(copy) &&
      (!can('skill') || (attacks.length === 1 && !p.temp['交叉验证']))
    )
      return play(reverse);
  }
  if (
    can('skill') &&
    attacks.length &&
    (attacks.some((c) => c.id === peak) ||
      attacks.reduce((sum, c) => sum + c.cost, 0) + (can(copy) && !p.copy ? 2 : 0) > energy)
  ) {
    return play('skill');
  }
  if (p.ulted && can('Bonus-01')) return play('Bonus-01');
  if (!wall && p.copy && can(finish) && p.actions >= 2) return play(finish);
  if (!wall && !p.copy && can(copy) && can(finish) && energy >= 5) {
    // 给复算和综上所述留五费，先用低费牌把伤害叠起来。
    if (p.actions < 3 && energy >= 6) {
      const setup = ['GLM-01', 'GLM-02', 'Neutral-01', 'Neutral-04', cross, 'GLM-07'].find(can);
      if (setup) return play(setup);
    }
    return play(copy);
  }
  if (
    !wall &&
    can(cross) &&
    (p.temp['交叉验证'] || (p.copy && !attacks.some((c) => can(c.id) && predict(c) > 4)))
  ) {
    return play(cross);
  }
  return undefined;
}
