import {
  cards,
  companies,
  option,
  ask,
  grant,
  take,
  sign,
  sample,
  roll,
  next,
  construct,
  improve,
  install,
  owns,
  districtCount,
  power,
  equipment,
  note,
  give,
  charge,
  reward,
} from './card-ledger.js';

const timed = {
  'C58-07': 1,
  'C47-04': 1,
  'C47-06': 1,
  'C70-09': 1,
  'C70-10': 1,
  'C53-08': 1,
  'C53-10': 1,
  'C64-02': 1,
  'C64-05': 1,
  'C32-06': 3,
  'C26-02': 1,
  'C26-07': 1,
  'C26-09': 1,
  'C43-02': 1,
  'C43-06': 1,
  'C43-10': 1,
  'C76-05': 1,
  'C10-08': 1,
  'C16-05': 1,
  'C16-10': 1,
  'C36-08': 3,
  'C36-09': 1,
};
const repeating = {
  'C47-10': 2,
  'C70-03': 2,
  'C53-04': 3,
  'C53-07': 2,
  'C26-05': 2,
  'C43-08': 3,
  'C16-02': 2,
  'C16-06': 2,
  'C82-08': 3,
  'C82-10': 3,
  'C05-07': 2,
};
const passive = new Set([
  'C58-03',
  'C58-04',
  'C58-06',
  'C47-03',
  'C47-08',
  'C70-05',
  'C70-07',
  'C70-08',
  'C53-01',
  'C53-02',
  'C64-03',
  'C32-02',
  'C32-04',
  'C26-01',
  'C26-04',
  'C43-04',
  'C76-01',
  'C76-02',
  'C10-01',
  'C10-06',
  'C16-01',
  'C16-03',
  'C16-07',
  'C82-02',
  'C82-03',
  'C82-07',
  'C05-08',
  'C20-07',
  'C20-09',
]);
const discounts = new Set([
  'C58-04',
  'C47-10',
  'C70-03',
  'C70-05',
  'C53-10',
  'C32-04',
  'C32-05',
  'C32-09',
  'C26-01',
  'C26-02',
  'C26-10',
  'C16-02',
  'C16-03',
  'C36-08',
]);
const fixed = {
  'C47-07': -300,
  'C70-06': -260,
  'C64-01': 420,
  'C26-06': -240,
  'C76-06': -250,
  'C16-08': -220,
  'C82-06': -220,
  'C05-09': -350,
  'C20-10': -200,
  'C36-10': -120,
};
function* effect(s, card, extra) {
  const { id } = card,
    { me: p, bots, effects: e } = s;
  const mine = owns(s),
    up = mine.filter((t) => t.level < 3),
    enemy = s.lots.filter((t) => t.owner && t.owner !== p);
  const lowest = Math.min(...mine.map((t) => t.level)),
    weak = mine.filter((t) => t.level === lowest);
  const gain = (n) => reward(s, n),
    lose = (n) => charge(s, n);
  const add = (data = {}) => grant(s, id, repeating[id] || 1, { ttl: timed[id], ...data });
  const check = () => {
    const n = roll(s);
    note(s, '判定 ' + n + ' 点');
    return n;
  };
  const pick = (choices, title = '选一条路线') =>
    ask(
      s,
      title,
      choices.map((v, i) => (typeof v === 'string' ? option(v, i) : v)),
    );
  const pay = (msg, n) => option(msg, 1, p.t <= n);
  const later = (amount, delay) => {
    s.deferred.push({ amount, reason: card.title, turn: s.turn + delay });
    note(s, '第 ' + (s.turn + delay) + ' 回合领取 ' + amount + ' T');
  };
  const who = (list = bots) =>
    ask(
      s,
      '指定一名对手',
      list.map((b) => option(b.name + ' · ' + power(s, b) + ' 算力', b)),
    );
  const change = (v) => (v > 0 ? gain(v) : lose(-v));
  const benefit = (b, n) => {
    give(s, b, n, '');
    note(s, b.name + ' ' + sign(n) + ' T');
  };
  if (card.type === '装机') return yield* install(s, card);
  if (id in fixed) return change(fixed[id]);
  if (passive.has(id)) return add();
  switch (id) {
    case 'C58-01':
      return gain(s.lastFee == null ? 200 : Math.min(500, Math.floor(s.lastFee * 0.8)));
    case 'C58-02':
    case 'C32-03': {
      const home = id === 'C58-02';
      if (!(home ? mine : enemy).some((t) => t.level > lowest)) return gain(home ? 300 : 250);
      const t =
        weak.length === 1
          ? weak[0]
          : yield* ask(
              s,
              '免费升级一级',
              weak.map((t) => option('第 ' + (t.id + 1) + ' 格', t)),
            );
      t.level++;
      s.built++;
      return note(s, '第 ' + (t.id + 1) + ' 格已升至 ' + t.level + ' 级');
    }
    case 'C58-05':
      return gain(p.t < 800 ? 600 : 300);
    case 'C58-08':
      return lose(60 * check());
    case 'C58-09':
      if (yield* pick(['独享 180 T', '自己 +500 T，对手各 +200 T'])) {
        gain(500);
        for (const b of bots) benefit(b, 200);
      } else gain(180);
      return;
    case 'C58-10': {
      const t = yield* ask(s, '要降级节点吗？', [
        option('保留节点，领取 100 T', null),
        ...mine
          .filter((t) => t.level >= 2)
          .map((t) => option('第 ' + (t.id + 1) + ' 格降级 · +900 T', t)),
      ]);
      if (t) t.level--;
      return gain(t ? 900 : 100);
    }
    case 'C47-01':
    case 'C43-01':
    case 'C43-05': {
      const build = id === 'C43-05',
        fallback = build ? 180 : 200;
      const targets = build
        ? s.lots.filter((t) => !t.owner && [1, 2, 3, 4].some((n) => t.id === next(s, n)))
        : up;
      if (
        !(yield* construct(
          s,
          targets,
          build ? 250 : id === 'C47-01' ? 600 : 450,
          '放弃，领取 ' + fallback + ' T',
        ))
      )
        gain(fallback);
      return;
    }
    case 'C47-02':
      return gain(200 + 80 * Math.min(3, e.size));
    case 'C47-05':
      if (yield* pick(['留在原地 · +250 T', '传送到第 75 格'])) {
        p.pos = 74;
        note(s, '已传送到大学城');
      } else gain(250);
      return;
    case 'C47-09':
    case 'C10-09':
    case 'C82-09': {
      const n = id === 'C47-09' ? 100 : id === 'C10-09' ? 150 : 120;
      if (!(yield* pick(['稳拿 ' + n + ' T', '抽判定点数']))) return gain(n);
      const d = check();
      return change(
        n === 100
          ? d <= 2
            ? -250
            : 500
          : n === 150
            ? d <= 3
              ? -120
              : 650
            : d === 1
              ? -300
              : d === 6
                ? 900
                : 300,
      );
    }
    case 'C47-10':
    case 'C70-10':
    case 'C76-09': {
      const [base, cost, text] =
        id === 'C47-10'
          ? [80, 250, '两次减免']
          : id === 'C70-10'
            ? [150, 200, '存入 6 点']
            : [220, 100, '延迟收款'];
      if (yield* pick(['领取 ' + base + ' T', pay(text + ' · −' + cost + ' T', cost)])) {
        lose(cost);
        if (id === 'C76-09') later(650, 2);
        else add();
      } else gain(base);
      return;
    }
    case 'C70-01':
      return gain(180 + 60 * districtCount(s, p));
    case 'C70-02': {
      const first = yield* construct(s, up, 350, '不升级，领取 180 T');
      if (!first) return gain(180);
      if (up.length > 1)
        yield* construct(
          s,
          up.filter((t) => t !== first),
          350,
          '完成',
          '再升级一座？',
        );
      return;
    }
    case 'C70-04':
      return gain(200 + 100 * bots.filter((b) => owns(s, b).length > mine.length).length);
    case 'C70-09':
    case 'C26-09':
    case 'C43-10':
    case 'C82-10': {
      const [n, msg] = {
        'C70-09': [180, '下回合普通行动后 +550 T'],
        'C26-09': [100, '保留下回合改点机会'],
        'C43-10': [100, '保留下回合加走机会'],
        'C82-10': [220, '三回合各 +160 T'],
      }[id];
      return (yield* pick(['现在领取 ' + n + ' T', msg])) ? add() : gain(n);
    }
    case 'C53-03':
      return gain(mine.length && p.gear.length ? 500 : 250);
    case 'C53-05': {
      const moves = mine.flatMap((t) =>
        s.lots
          .filter((a) => !a.owner && [1, s.route.length - 1].includes(Math.abs(a.id - t.id)))
          .map((a) => option('第 ' + (t.id + 1) + ' 格 → 第 ' + (a.id + 1) + ' 格', [t, a])),
      );
      const move = yield* ask(s, '平移节点', [option('不移动，领取 220 T', null), ...moves]);
      if (!move) return gain(220);
      const [a, b] = move;
      b.level = a.level;
      b.owner = p;
      a.level = 0;
      a.owner = null;
      return note(s, '节点迁入第 ' + (b.id + 1) + ' 格');
    }
    case 'C53-06':
      return lose(100 + Math.min(240, 80 * mine.filter((t) => t.level === 3).length));
    case 'C53-09':
      return (yield* pick(['现在 +180 T', '第 3 回合 +550 T'])) ? later(550, 3) : gain(180);
    case 'C53-10':
      if (yield* pick(['自己 +200 T', '两人免费深度思考'])) {
        const other = yield* who();
        if (s.contexts) grant(s.contexts.get(other), id, 1, { ttl: 1 });
        else other.deep = true;
        add();
        note(s, other.name + ' 获得免费深度思考');
      } else gain(200);
      return;
    case 'C64-04':
      return gain(120 + check() * 60);
    case 'C64-06':
      return lose(bots.every((b) => power(s) >= power(s, b)) ? 400 : 180);
    case 'C64-07':
      return lose(check() % 2 ? 150 : 350);
    case 'C64-08':
    case 'C05-10':
      return p.gear.length ? add() : lose(id === 'C05-10' ? 150 : 100);
    case 'C64-09':
    case 'C16-09': {
      const x = id === 'C64-09';
      const guess = yield* pick(['不猜，领取 ' + (x ? 80 : 100) + ' T', '猜奇数', '猜偶数']);
      if (!guess) return gain(x ? 80 : 100);
      if (!x) return add({ parity: guess % 2, label: guess === 1 ? '猜奇数' : '猜偶数' });
      return change(check() % 2 === guess % 2 ? 700 : -300);
    }
    case 'C64-10': {
      if (!(yield* pick(['独享 150 T', '自己 +600 T，末位对手 +450 T']))) return gain(150);
      const low = bots.filter((b) => bots.every((o) => power(s, b) <= power(s, o)));
      benefit(low.length === 1 ? low[0] : yield* who(low), 450);
      return gain(600);
    }
    case 'C32-01':
      return gain(
        240 +
          80 *
            bots.filter((b) => owns(s, b).some((t) => !mine.some((a) => a.district === t.district)))
              .length,
      );
    case 'C32-05':
      gain(180);
      return add();
    case 'C32-07':
      return lose(Math.min(320, 120 + bots.length * 50));
    case 'C32-08':
    case 'C76-08':
      return mine.length ? add() : lose(120);
    case 'C32-09':
    case 'C26-10': {
      const upgrade = id === 'C32-09';
      if (
        !(yield* pick([
          '独享 200 T',
          upgrade ? '全员升级优惠，自己 +350 T' : '全员建造优惠，自己 +280 T',
        ]))
      )
        return gain(200);
      gain(upgrade ? 350 : 280);
      for (const b of bots) {
        if (s.contexts) grant(s.contexts.get(b), id);
        else b[upgrade ? 'upgrade' : 'build'] = true;
      }
      return add();
    }
    case 'C32-10': {
      if (!(yield* pick(['自己 +180 T', '互换产出奖励']))) return gain(180);
      const b = yield* who();
      benefit(b, Math.min(600, equipment(p)));
      return gain(Math.min(600, equipment(b)));
    }
    case 'C26-03':
      return gain(120 + 90 * districtCount(s, p));
    case 'C26-08': {
      const last = [...e.keys()].reverse().find((k) => discounts.has(k));
      if (!last) return lose(150);
      e.delete(last);
      return note(s, '失去「' + cards.get(last).title + '」');
    }
    case 'C43-02':
      return add({
        count: Math.min(6, Math.max(1, Math.abs(s.steps))),
        label: '可沿用 ' + Math.min(6, Math.max(1, Math.abs(s.steps))) + ' 点',
      });
    case 'C43-07':
      return lose(Math.ceil(check() / 2) * 100);
    case 'C76-07':
      return lose(Math.min(400, 100 + 60 * mine.length));
    case 'C43-03':
      return gain(s.lastBuild == null ? 150 : Math.min(400, Math.floor(0.4 * s.lastBuild)));
    case 'C43-09':
      if (!(yield* pick(['领取 150 T', '随机半价升级']))) return gain(150);
      if (!up.length || !improve(s, sample(s, up), 'half')) gain(100);
      return;
    case 'C76-03':
      return gain(120 + Math.min(5, mine.length) * 80);
    case 'C76-04':
      return gain(200 + new Set(p.gear.map((c) => c.company)).size * 150);
    case 'C76-10':
      if (extra || !(yield* pick(['领取 150 T', '再抽一张']))) return gain(150);
      return 'again';
    case 'C10-02':
      for (const b of bots) benefit(b, 100);
      return gain(500);
    case 'C10-03':
      return gain(s.mode === 'normal' ? 420 : 300);
    case 'C10-04': {
      const list = [...e.values()].filter((a) =>
        ['C05-07', 'C05-08', 'C64-03', 'C82-10', 'C26-05', 'C53-04'].includes(a.id),
      );
      if (!list.length) return gain(240);
      const chosen = yield* ask(
        s,
        '延长一次产出',
        list.map((a) => option(cards.get(a.id).title, a)),
      );
      chosen.left++;
      return note(s, cards.get(chosen.id).title + ' +1 次');
    }
    case 'C10-05': {
      const district = yield* ask(
        s,
        '标记一个街区',
        [...new Set(s.route.map((t) => t.district))].map((d) => option(d, d)),
      );
      return add({ district, label: district });
    }
    case 'C10-07':
      return lose(Math.min(320, bots.length * 80));
    case 'C10-10': {
      const count = yield* ask(s, '要叫车吗？', [
        option('领取 100 T', 0),
        ...[1, 2, 3].map((n) => option('前进 ' + n + ' 格 · −180 T', n, p.t <= 180 || s.lockMove)),
      ]);
      if (!count) return gain(100);
      lose(180);
      s.extra = count;
      return;
    }
    case 'C16-04':
      return gain(160 + (2 - p.gear.length) * 150);
    case 'C16-05': {
      const ahead = enemy.filter((t) => [1, 2, 3, 4, 5, 6].some((n) => t.id === next(s, n)));
      const highest = ahead.filter((t) => ahead.every((a) => a.level <= t.level));
      const target =
        highest.length > 1
          ? yield* ask(
              s,
              '标记对手节点',
              highest.map((t) => option('第 ' + (t.id + 1) + ' 格', t)),
            )
          : highest[0];
      return add({
        target: target?.id,
        label: target ? '第 ' + (target.id + 1) + ' 格全额代付' : '前方无目标，下轮 +120 T',
      });
    }
    case 'C16-10':
      return (yield* pick(['现在 +240 T', '装备停产，换免费深度思考'])) ? add() : gain(240);
    case 'C82-01':
      return gain(Math.min(450, s.lastPrize ?? 200));
    case 'C82-04': {
      const b = yield* who();
      benefit(b, 250 + (power(s, b) < power(s) ? 200 : 0));
      return gain(250 + (power(s) < power(s, b) ? 200 : 0));
    }
    case 'C82-05':
      return gain(Math.abs(s.steps) === 6 ? 480 : 240);
    case 'C20-08':
      return gain(300 + 80 * bots.filter((b) => b.gear.some((c) => c.company === 'AMD')).length);
    case 'C36-07':
      return gain(p.t < 800 ? 320 : 160);
    default:
      if (!timed[id] && !repeating[id]) throw Error('Unimplemented ' + id);
      add();
  }
}

export function* visit(s, key) {
  const group = companies.get(key),
    home = group.avatar === s.me.name;
  const deck = group.items.map((c) => cards.get(c.id));
  let count = home ? 3 : 1;
  if (group.hw) {
    if (take(s, 'C76-01')) count = 3;
  } else if (!home) {
    const bonuses = ['C16-01', 'C10-01', 'C76-02'].filter((k) => s.effects.has(k));
    const boost =
      bonuses.length > 1
        ? yield* ask(
            s,
            '使用一项客场效果',
            bonuses.map((k) => option(cards.get(k).title, k)),
          )
        : bonuses[0];
    if (boost) {
      take(s, boost);
      if (boost === 'C76-02') {
        const ban = yield* ask(
          s,
          '排除一张客场卡',
          deck.map((c) => option(c.type + ' · ' + c.title, c)),
        );
        deck.splice(deck.indexOf(ban), 1);
      } else count = boost === 'C16-01' ? 3 : 2;
    }
  }
  const hand = [];
  while (hand.length < count) hand.push(deck.splice(Math.floor(s.random() * deck.length), 1)[0]);
  let card =
    count === 1
      ? hand[0]
      : hand[
          yield { kind: 'hand', home, group, hand, options: hand.map((c) => option(c.title, c)) }
        ];
  s.drawn = card;
  s.current = card;

  if (card.type === '负面') {
    const swaps = [option('接受这张卡', 'ok')];
    if (s.effects.has('C47-03')) swaps.push(option('使用检查点取消', 'C47-03'));
    if (s.effects.has('C53-01')) swaps.push(option('使用重绘改抽', 'C53-01'));
    if (swaps.length > 1) {
      const choice = yield* ask(s, '负面事件', swaps);
      if (choice !== 'ok') {
        take(s, choice);
        if (choice === 'C47-03') {
          note(s, '已取消「' + card.title + '」');
          return;
        }
        note(s, '已改抽「' + card.title + '」');
        card = sample(
          s,
          group.items.filter((c) => c.id !== card.id).map((c) => cards.get(c.id)),
        );
        s.drawn = card;
        s.current = card;
        s.redrawn = true;
      }
    }
  }
  note(s, '抽到「' + card.title + '」');
  if ((yield* effect(s, card, s.redrawn)) === 'again') {
    s.current = sample(
      s,
      group.items.filter((c) => c.id !== card.id).map((c) => cards.get(c.id)),
    );
    s.drawn = s.current;
    note(s, '追加「' + s.current.title + '」');
    yield* effect(s, s.current, true);
  }
}
