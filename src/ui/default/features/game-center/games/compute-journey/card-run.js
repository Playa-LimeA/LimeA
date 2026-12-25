import {
  next,
  ask,
  option,
  sample,
  roll,
  companies,
  cards,
  take,
  note,
  produce,
  power,
  construct,
  callFee,
  give,
} from './card-ledger.js';
import { visit } from './card-effects.js';

function* movement(s, chooseMode) {
  const e = s.effects,
    has = (...keys) => keys.some((k) => e.has(k)),
    p = s.me;
  const simple = has('C58-07', 'C47-06', 'C70-09');
  const surcharge =
    (has('C70-07') ? 180 : 0) + (has('C53-08') ? 200 : 0) + (has('C32-06') ? 200 : 0);
  const freeThink = has('C70-05', 'C16-02'),
    freeDeep = has('C53-10', 'C26-02', 'C16-10');
  const think = freeThink ? 0 : 100 + surcharge;
  const deep = freeDeep ? 0 : has('C58-04') ? 100 + surcharge : 500 + surcharge;
  const mode = (name, value, price, blocked) =>
    option(
      name + (blocked ? ' · 已禁用' : price ? ' · −' + price + ' T' : ' · 免费'),
      value,
      blocked || price >= p.t,
    );
  const numbers = Array.from({ length: 6 }, (_, i) => option(i + 1 + ' 点', i + 1));
  let n,
    modified = false;
  s.mode = chooseMode
    ? yield* ask(
        s,
        '选择推理模式',
        [
          option('普通 · 随机 1～6 点', 'normal'),
          mode('思考 · 两枚选一', 'think', think, simple),
          mode('深度思考 · 指定点数', 'deep', deep, simple || has('C26-07', 'C36-09')),
        ],
        '本轮产出已结算，主动支付后须留有余额。',
        'mode',
      )
    : 'normal';
  if (s.mode !== 'normal') {
    const price = s.mode === 'deep' ? deep : think;
    if (price) {
      give(s, p, -price, '推理消耗');
      for (const key of ['C70-07', 'C53-08', 'C32-06']) take(s, key);
    }
    if (s.mode === 'deep') {
      if (!freeDeep) take(s, 'C58-04');
      n = yield* ask(s, '指定行动点数', numbers, '', 'steps');
    } else {
      if (!take(s, 'C70-05')) take(s, 'C16-02');
      const pair = [roll(s), roll(s)];
      n = yield* ask(
        s,
        '选一枚行动 Token',
        pair.map((v) => numbers[v - 1]),
        '',
        'steps',
      );
    }
  } else {
    n = roll(s);
    if (!s.lockMove) {
      const opts = [option('照常走 ' + n + ' 格', n)];
      const add = (v, key, price = 0) => {
        if (v > 0 && v <= 7 && v !== n)
          opts.push(
            option(
              cards.get(key).title + ' · ' + v + ' 格' + (price ? ' −' + price + ' T' : ''),
              { v, key, price },
              price >= p.t,
            ),
          );
      };
      if (has('C58-03')) add(roll(s), 'C58-03');
      if (has('C47-04')) add(7 - n, 'C47-04');
      if (has('C64-02')) for (let i = 0; i < 2; i++) add(roll(s), 'C64-02');
      if (has('C53-02')) {
        add(n + 1, 'C53-02');
        add(n - 1, 'C53-02');
      }
      if (has('C26-04')) {
        add(n - 2, 'C26-04');
        if (n <= 4) add(n + 2, 'C26-04');
      }
      if (has('C70-10')) add(6, 'C70-10');
      if (has('C43-02')) add(e.get('C43-02').count, 'C43-02');
      if (has('C76-05')) for (const v of [1, 3, 5]) add(v, 'C76-05');
      if (has('C26-09')) for (const v of [1, 2, 3, 4, 5, 6]) add(v, 'C26-09', 260);
      if (has('C32-02') && s.lots.some((t) => t.id === next(s, n) && t.owner && t.owner !== p))
        add(n - 1, 'C32-02');
      if (has('C16-09')) {
        const hit = e.get('C16-09').parity === n % 2;
        take(s, 'C16-09');
        if (hit) {
          give(s, p, 350, '猜中奇偶');
          add(n + 1, 'C16-09');
        } else {
          n = Math.max(1, n - 1);
          opts.splice(0, opts.length, option('预测失误', n));
        }
      }
      if (opts.length > 1) {
        const choice = yield* ask(s, '普通行动 · ' + n + ' 点', opts, '最多选择一项修正', 'steps');
        if (choice.key) {
          modified = true;
          take(s, choice.key);
          n = choice.v;
          if (choice.price) give(s, p, -choice.price, '改点');
        }
      }
      // Optional corrections expire on the next eligible normal draw even if declined.
      for (const id of ['C58-03', 'C32-02', 'C26-04', 'C53-02']) take(s, id);
      if (take(s, 'C16-07') && n >= 5) n -= 2;
    }
    if (has('C10-08')) n = Math.min(3, n);
  }
  if (
    !s.lockMove &&
    !modified &&
    has('C43-10') &&
    p.t > 180 &&
    n <= 6 &&
    (yield* ask(s, '再走一步？', [
      option('保留 ' + n + ' 点', false),
      option('多走 1 格 · −180 T', true),
    ]))
  ) {
    n++;
    give(s, p, -180, '加走');
  }
  if (!s.lockMove && has('C64-05'))
    n = yield* ask(s, '选择移动方向', [
      option('前进 ' + n + ' 格', n),
      option('后退 ' + n + ' 格', -n),
    ]);
  return n;
}

function* travel(s, count, extra = false) {
  const from = s.me.pos;
  yield { kind: 'move', from, count, extra };
  s.me.pos = next(s, count);
  if (from + count >= s.route.length) give(s, s.me, 500, '经过起点');
  if (!extra && s.effects.get('C70-09')?.born < s.turn) give(s, s.me, 550, '加急订单');
  if (!s.passed && count > 1) {
    const target = Array.from({ length: count - 1 }, (_, i) => (from + i + 1) % s.route.length)
      .map((id) => s.lots.find((t) => t.id === id && t.owner === s.me && t.level < 3))
      .find(Boolean);
    if (target) {
      s.passed = true;
      yield* construct(s, [target], 0, '路过即可', '路过自己的节点');
    }
  }
}

function* landing(s, extra = false) {
  const tile = s.route[s.me.pos],
    t = s.lots.find((a) => a.id === tile.id);
  if (t) {
    if (t.owner && t.owner !== s.me) s.transfer = callFee(s, s.me, t);
    else if (t.level < 3)
      yield* construct(
        s,
        [t],
        0,
        '这次不建',
        '第 ' + (t.id + 1) + ' 格 · ' + (t.owner ? '升级节点' : '建造节点'),
      );
  } else if (tile.company && !extra) {
    s.before = s.me.t;
    const cardLine = s.report.length;
    yield* visit(s, tile.company.key);
    if (s.extra) note(s, '接下来前进 ' + s.extra + ' 格');
    yield {
      kind: 'receipt',
      card: s.current,
      lines: s.report.slice(cardLine).filter((line) => !line.startsWith('抽到「')),
      delta: s.me.t - s.before,
    };
    s.current = null;
  } else if (tile.kind === 'fund' || tile.kind === 'power')
    give(s, s.me, tile.kind === 'power' ? 300 : 500, '补给');
  else if (tile.kind === 'luck') for (const p of [s.me, ...s.bots]) give(s, p, 100, '全员补给');
  else if (tile.kind === 'speed' && !extra && !s.lockMove)
    s.extra = yield* ask(
      s,
      '加速格',
      [0, 1, 2, 3].map((n) => option(n ? '前进 ' + n + ' 格' : '留在这里', n)),
      '',
      'boost',
    );
  if (!extra && s.extra && !s.limited) {
    yield* travel(s, s.extra, true);
    yield* landing(s, true);
  }
}

// Companions move and trade in this trial. They never request a second player decision.
function practice(s) {
  const challenge = s.effects.get('C10-05');
  let hits = 0;
  for (const b of s.bots) {
    if (!b.t) {
      b.t = 800;
      continue;
    }
    give(s, b, power(s, b), '');
    let count = roll(s);
    if (b.deep) {
      count =
        [1, 2, 3, 4, 5, 6].find((n) => s.lots.some((t) => t.id === (b.pos + n) % 88 && !t.owner)) ||
        6;
      b.deep = false;
    }
    if (b.pos + count >= 88) give(s, b, 500, '');
    b.pos = (b.pos + count) % 88;
    const tile = s.route[b.pos],
      t = s.lots.find((a) => a.id === b.pos);
    if (challenge?.district === tile.district) hits++;
    if (t) {
      if (t.owner && t.owner !== b) callFee(s, b, t);
      else if (t.level < 3) {
        const discount = t.level ? 'upgrade' : 'build';
        const price = [600, 900, 1200][t.level] - (b[discount] ? (t.level ? 300 : 200) : 0);
        if (b.t > price) {
          t.owner = b;
          t.level++;
          b.t -= price;
          b[discount] = false;
        }
      }
    } else if (tile.company && !tile.company.avatar) {
      const offers = companies
        .get(tile.company.key)
        .items.filter((c) => c.type === '装机' && c.cost < b.t);
      if (b.gear.length < 2 && offers.length) {
        const card = sample(s, offers);
        b.t -= card.cost;
        b.gear.push({ ...card, company: tile.company.key });
      } else give(s, b, 100, '');
    }
  }
  if (challenge) {
    give(s, s.me, Math.max(100, hits * 200), '同款挑战');
    take(s, 'C10-05');
  }
}
function recordChallenge(s) {
  for (const [p, other] of s.contexts) {
    const challenge = other.effects.get('C10-05');
    if (p === s.me || !challenge || s.route[s.me.pos].district !== challenge.district) continue;
    if (!challenge.hits) challenge.hits = 0;
    if (challenge.hits < 3) {
      challenge.hits++;
      give(s, p, 200, '同款挑战');
      note(s, p.name + ' 同款挑战 +200 T');
    }
  }
}
function* action(s, cmd) {
  s.turn++;
  s.playing = true;
  s.report = s.inbox?.splice(0) ?? [];
  s.mode = null;
  s.drawn = null;
  s.transfer = null;
  s.installed = null;
  s.built = 0;
  s.redrawn = false;
  s.extra = 0;
  s.steps = 0;
  s.passed = false;
  s.current = null;
  const limited = s.limited;
  if (s.contexts && s.effects.has('C10-05')) {
    if (!s.effects.get('C10-05').hits) give(s, s.me, 100, '同款挑战保底');
    take(s, 'C10-05');
  }
  if (produce(s)) {
    s.lockMove = s.effects.has('C43-06');
    if (cmd.company) {
      const target = s.route.find((t) => t.company?.key === cmd.company);
      s.mode = 'visit';
      s.me.pos = target.id;
      note(s, '直达 ' + target.company.name);
    } else {
      s.steps = yield* movement(s, cmd.choose);
      yield* travel(s, s.steps);
    }
    yield* landing(s);
    if (s.contexts) recordChallenge(s);
  }
  if (!limited)
    for (const [key, e] of s.effects) {
      if (e.ttl && e.born < s.turn && --e.ttl === 0) {
        if (key === 'C32-06' && !s.limited) give(s, s.me, -100, '忘关直播到期');
        if (key === 'C16-05' && !s.limited) give(s, s.me, 120, '未抵达标记节点');
        s.effects.delete(key);
      }
    }
  if (!s.contexts) practice(s);
  s.playing = false;
  const stop = s.route[s.me.pos];
  s.log.unshift({
    turn: s.turn,
    place: '第 ' + (stop.id + 1) + ' 格 · ' + (stop.company?.name || stop.district),
    lines: s.report,
  });
  s.log.length = Math.min(s.log.length, 40);
}

// A suspended turn owns one decision or animation. Ignore stale replies from a prior view.
export function createCardRun(route, name = 'DeepSeek', random = Math.random, seat = null) {
  const player = (name, pos) => ({ name, pos, t: 2400, gear: [] });
  const s = {
    route,
    random,
    me: player(name, 0),
    bots: [
      player(name === 'Claude' ? 'DeepSeek' : 'Claude', 65),
      player(name === 'GPT' ? 'DeepSeek' : 'GPT', 32),
    ],
    turn: 0,
    effects: new Map(),
    deferred: [],
    limited: false,
    log: [],
    report: [],
    lots: route
      .filter((t) => t.kind === 'lot')
      .map(({ id, district }) => ({ id, district, owner: null, level: 0 })),
    ...seat,
  };
  let flow, pending;
  function step(index) {
    const event = flow.next(index);
    pending = event.value;
    if (event.done) flow = null;
    return pending;
  }
  return {
    state: s,
    get pending() {
      return pending;
    },
    start(cmd = {}) {
      if (
        flow ||
        (cmd.company && s.contexts) ||
        (cmd.company && !route.some((t) => t.company?.key === cmd.company))
      )
        return pending;
      flow = action(s, cmd);
      return step();
    },
    answer(event, index) {
      if (
        !flow ||
        event !== pending ||
        (event.options && (!event.options[index] || event.options[index].disabled))
      )
        return pending;
      return step(index);
    },
  };
}
