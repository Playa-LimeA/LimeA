import pools from './card-pools.json' with { type: 'json' };

export const companies = new Map(pools.map((g) => [g.key, g]));
export const cards = new Map(
  pools.flatMap((g) => g.items.map((c) => [c.id, { ...c, company: g.key }])),
);
export const roll = (s) => 1 + Math.floor(s.random() * 6);
export const sample = (s, list) => list[Math.floor(s.random() * list.length)];
export const next = (s, n) => (s.me.pos + n + s.route.length) % s.route.length;
export const sign = (n) => (n > 0 ? '+' + n : String(n));
export const fee = [0, 160, 350, 650];
const cost = [600, 900, 1200];
export const owns = (s, p = s.me) => s.lots.filter((t) => t.owner === p);
export const districtCount = (s, p) => new Set(owns(s, p).map((t) => t.district)).size;
export const equipment = (p) => p.gear.reduce((n, c) => n + c.output, 0);
export const nodes = (s, p) => owns(s, p).reduce((n, t) => n + [0, 40, 90, 160][t.level], 0);
export const power = (s, p = s.me) => 200 + nodes(s, p) + equipment(p);
export const option = (label, value, disabled = false) => ({ label, value, disabled });
export function* ask(s, title, options, hint = '', purpose = 'decision') {
  const index = yield { kind: 'choice', title, options, hint, card: s.current, purpose };
  return options[index].value;
}
export function note(s, text) {
  (s.inbox && !s.playing ? s.inbox : s.report).push(text);
}
export function give(s, p, amount, why) {
  const before = p.t;
  p.t = Math.max(0, Math.min(10000, before + amount));
  if (p !== s.me && s.contexts && p.t !== before)
    note(s.contexts.get(p), (why || s.me.name + ' 的卡牌') + ' ' + sign(p.t - before) + ' T');
  if (p === s.me) {
    note(s, why + ' ' + sign(p.t - before) + ' T');
    if (!p.t && !s.limited) {
      s.limited = true;
      note(s, '触发限流，下回合恢复额度');
    }
  }
  return p.t - before;
}
export function reward(s, amount, why = '卡牌奖励') {
  const got = give(s, s.me, amount, why);
  if (got > 0) s.lastPrize = got;
}
export function take(s, id) {
  const e = s.effects.get(id);
  if (!e) return false;
  if (--e.left <= 0) s.effects.delete(id);
  return true;
}
export function grant(s, id, left = 1, extra = {}) {
  s.effects.delete(id);
  s.effects.set(id, { id, left, born: s.turn, ...extra });
  note(s, cards.get(id).title + ' · ' + (extra.label || (left > 1 ? left + ' 次' : '已生效')));
}
export function charge(s, amount) {
  if (s.current?.type === '负面' && take(s, 'C82-03')) {
    amount = Math.floor(amount / 2);
    note(s, '轻笑抵扣一半');
  }
  give(s, s.me, -amount, '消耗');
}
export function estimate(s, t, cut = 0) {
  const build = !t.owner;
  const discounts = [
    ['C58-06', -200],
    ['C47-10', 400],
    ['C32-05', 220],
    ['C36-08', 200],
    ...(build
      ? [
          ['C10-06', -180],
          ['C26-10', 200],
        ]
      : [
          ['C32-04', owns(s).length === 1 ? 600 : 450],
          ['C32-09', 300],
        ]),
  ].filter(([id]) => s.effects.has(id));
  const base = cost[t.level],
    before = base + discounts.reduce((n, [, v]) => n + Math.max(0, -v), 0);
  const price = Math.max(
    0,
    Math.floor(before * (cut === 'half' ? 0.5 : 1)) -
      (cut === 'half' ? 0 : cut) -
      discounts.reduce((n, [, v]) => n + Math.max(0, v), 0),
  );
  return { price, discounts };
}
export function improve(s, t, cut = 0) {
  const { price, discounts } = estimate(s, t, cut);
  if (price >= s.me.t || t.level >= 3 || (t.owner && t.owner !== s.me)) return false;
  for (const [id] of discounts) take(s, id);
  s.built++;
  s.lastBuild = price;
  t.owner = s.me;
  t.level++;
  give(s, s.me, -price, '第 ' + (t.id + 1) + ' 格升至 ' + t.level + ' 级');
  const e = s.effects.get('C43-04');
  if (e && !e.ready) {
    e.ready = true;
    e.label = '下笔调用费减免 150 T';
    reward(s, 250);
  }
  return true;
}
export function* construct(s, targets, cut, pass, title = '选择节点') {
  const choice = yield* ask(
    s,
    title,
    [
      ...targets.map((t) => {
        const { price } = estimate(s, t, cut);
        return option(
          '第 ' +
            (t.id + 1) +
            ' 格 · ' +
            (t.level ? '升至 ' + (t.level + 1) + ' 级' : '建站') +
            ' −' +
            price +
            ' T',
          t,
          price >= s.me.t,
        );
      }),
      option(pass, null),
    ],
    targets.length ? '主动支付后须留有余额' : '暂无符合条件的地块',
    'build',
  );
  return choice && improve(s, choice, cut) ? choice : null;
}
export function callFee(s, p, t) {
  const owner = t.owner;
  if (!owner || owner === p) return;
  let due = fee[t.level];
  if (p === s.me) {
    if (s.effects.get('C16-05')?.target === t.id) {
      due = 0;
      take(s, 'C16-05');
    }
    if (due && take(s, 'C70-03')) due -= Math.min(300, Math.floor(due / 2));
    for (const [key, n] of [
      ['C26-01', 600],
      ['C16-03', 400],
      ['C43-04', 150],
    ]) {
      if (key === 'C43-04' && !s.effects.get(key)?.ready) continue;
      if (due > 0 && take(s, key)) due = Math.max(0, due - n);
    }
  }
  const paid = Math.min(p.t, due);
  give(s, p, -paid, '向 ' + owner.name + ' 支付调用费');
  if (p === s.me) s.lastFee = paid;
  let net = paid + fee[t.level] - due;
  const recipient = owner === s.me ? s : s.contexts?.get(owner);
  if (recipient) {
    if (take(recipient, 'C82-07')) net = Math.max(0, net - 300);
    if (net && take(recipient, 'C82-02')) net += Math.min(500, net);
  }
  const received = give(s, owner, net, p.name + ' 支付调用费');
  return { tile: t.id, owner: owner.name, paid, received };
}
export function* install(s, card) {
  const { gear, t } = s.me;
  const full = gear.length === 2;
  const price =
    card.cost + (s.effects.has('C20-09') ? 150 : 0) + (s.effects.has('C10-06') ? 180 : 0);
  const slot = yield* ask(
    s,
    full ? '选择要替换的旧卡' : '装入计算卡',
    [
      ...(full ? gear : [null]).map((old, i) =>
        option(
          (old ? '替换 ' + old.title : '装入槽位 ' + (gear.length + 1)) + ' · −' + price + ' T',
          old ? i : gear.length,
          price >= t,
        ),
      ),
      option('放弃装机，领取 100 T', -1),
    ],
    price >= t
      ? '余额不足，付款后至少保留 1 T'
      : full
        ? '原有产出将被替换'
        : '从下回合起每回合 +' + card.output + ' T',
    'gear',
  );
  if (slot < 0) {
    reward(s, 100, '测试补贴');
    return;
  }
  take(s, 'C20-09');
  take(s, 'C10-06');
  give(s, s.me, -price, '装机');
  if (gear[slot] && take(s, 'C20-07')) reward(s, Math.min(450, gear[slot].cost / 2), '以旧换新');
  s.installed = card;
  gear[slot] = card;
  note(s, '常驻算力 ' + power(s) + ' T / 回合');
}
export function produce(s) {
  const { me: p, effects: e } = s;
  for (const entry of s.deferred.filter((a) => a.turn === s.turn))
    give(s, p, entry.amount, entry.reason);
  s.deferred = s.deferred.filter((a) => a.turn > s.turn);
  if (s.limited) {
    s.limited = false;
    e.delete('C47-08');
    give(s, p, Math.max(0, 800 - p.t), '限流恢复');
    note(s, '跳过本次行动');
    return false;
  }
  let gear = equipment(p),
    land = nodes(s, p),
    extra = 0;
  const high = Math.max(0, ...p.gear.map((c) => c.output));
  // The same one-turn effect also grants a free deep action after production.
  if (e.has('C16-10')) gear = 0;
  if (take(s, 'C05-10')) gear = Math.max(0, gear - high);
  if (take(s, 'C64-08')) gear = Math.max(0, gear - 400);
  if (take(s, 'C32-08')) land -= Math.min(360, Math.floor(land / 2));
  if (take(s, 'C05-08')) extra += Math.max(300, high);
  if (take(s, 'C64-03')) extra += 300 + 100 * p.gear.length;
  if (take(s, 'C26-05')) extra += Math.max(80, (2 - p.gear.length) * 100);
  for (const [id, n] of [
    ['C05-07', 250],
    ['C53-04', owns(s).length >= 3 ? 180 : 120],
    ['C82-10', 160],
    ['C53-07', -140],
    ['C82-08', -90],
    ['C16-06', -120],
  ]) {
    if (take(s, id)) extra += n;
  }
  let income = Math.max(0, 200 + land + gear + extra);
  for (const [id, n, delay] of [
    ['C76-08', Math.min(land, 300), 2],
    ['C70-08', 400, 1],
  ]) {
    if (!take(s, id)) continue;
    const amount = Math.min(n, income);
    s.deferred.push({ amount, turn: s.turn + delay, reason: '补发产出' });
    income -= amount;
    note(s, '延发 ' + amount + ' T');
  }
  give(s, p, income, '本轮产出');
  if (take(s, 'C43-08')) give(s, p, -120, '雷霆大思考');
  if (take(s, 'C47-08')) {
    note(s, '账号封禁，跳过行动后解封');
    return false;
  }
  return !s.limited;
}
