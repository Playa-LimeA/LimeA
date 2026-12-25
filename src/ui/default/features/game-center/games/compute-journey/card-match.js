import { createCardRun } from './card-run.js';
import { companies, fee, next, owns, power, sample } from './card-ledger.js';

export const rounds = 30;
export const roles = [...companies.values()].filter((g) => g.avatar);
export function drawSeats(name, random = Math.random) {
  const pool = roles.map((g) => g.avatar);
  if (!pool.includes(name)) throw Error('Unknown player');
  pool.splice(pool.indexOf(name), 1);
  const names = [name];
  while (names.length < 4) names.push(...pool.splice(Math.floor(random() * pool.length), 1));
  return names;
}
export function standings(s, players) {
  const rows = players
    .map((p, seat) => ({
      seat,
      name: p.name,
      t: p.t,
      power: power(s, p),
      gear: p.gear.map((c) => c.title),
      nodes: owns(s, p).length,
    }))
    .sort((a, b) => b.power - a.power || b.t - a.t);
  for (const [i, row] of rows.entries()) {
    const prev = rows[i - 1];
    row.rank = prev && row.power === prev.power && row.t === prev.t ? prev.rank : i + 1;
  }
  return rows;
}

// All seats share the same board and the same turn generator. Only the decision source differs.
export function createMatch(
  route,
  names,
  random = Math.random,
  { limit = rounds, initial = 2400 } = {},
) {
  if (
    names.length !== 4 ||
    new Set(names).size !== 4 ||
    !names.every((n) => roles.some((g) => g.avatar === n))
  )
    throw Error('Invalid seats');
  const players = names.map((name) => ({ name, pos: 0, t: initial, gear: [] }));
  const lots = route
    .filter((t) => t.kind === 'lot')
    .map(({ id, district }) => ({ id, district, owner: null, level: 0 }));
  const history = [],
    contexts = new Map();
  const turns = players.map((me, seatIndex) => {
    const seat = createCardRun(route, me.name, random, {
      me,
      bots: players.filter((p) => p !== me),
      contexts,
      lots,
      inbox: [],
      seatIndex,
    });
    contexts.set(me, seat.state);
    return seat;
  });
  const active = () => history.length % players.length;
  const current = () => turns[active()];
  let result = null;
  function step(event) {
    if (event) return event;
    const s = current().state;
    const entry = {
      ...s.log[0],
      seat: active(),
      name: s.me.name,
      steps: s.steps,
      mode: s.mode,
      card: s.drawn?.title,
      install: s.installed?.title,
      builds: s.built,
      ...(s.transfer && { transfer: s.transfer }),
      t: s.me.t,
      power: power(s),
    };
    history.push(entry);
    if (history.length === limit * players.length) result = standings(s, players);
    return null;
  }
  return {
    players,
    limit,
    history,
    contexts,
    lots,
    get index() {
      return active();
    },
    get round() {
      return Math.min(limit, Math.floor(history.length / 4) + 1);
    },
    get state() {
      return current().state;
    },
    get pending() {
      return current().pending;
    },
    get result() {
      return result;
    },
    start(choose = false) {
      if (result || current().pending) return current().pending;
      return step(current().start({ choose }));
    },
    answer(event, index) {
      if (result || !event || event !== current().pending) return current().pending;
      return step(current().answer(event, index));
    },
  };
}

// The same legal choices apply to every character. Preferences bias only the computer policy.
const styles = {
  DeepSeek: { label: '精打细算', reserve: 2300, think: 0.25, budget: 340 },
  Claude: { label: '稳健留存', reserve: 3000, think: 0.24, safety: 350 },
  GPT: { label: '均衡布局', reserve: 1850, think: 0.48 },
  Gemini: { label: '装机优先', reserve: 1550, think: 0.46, hardware: 400 },
  Grok: { label: '大胆冒险', reserve: 950, think: 0.74, risk: 300 },
  Muse: { label: '偏爱抽卡', reserve: 1900, think: 0.52, risk: 180 },
  Qwen: { label: '优先建站', reserve: 1800, think: 0.38, land: 270 },
  GLM: { label: '深度思考', reserve: 1150, think: 0.84, deep: true },
  Kimi: { label: '规避高费', reserve: 2050, think: 0.45, safety: 240 },
  Doubao: { label: '偏爱补给', reserve: 2050, think: 0.34, budget: 260 },
  MiMo: { label: '平价装机', reserve: 1750, think: 0.3, hardware: 160, budget: 300 },
  MiniMax: { label: '冒险抽卡', reserve: 1300, think: 0.68, risk: 220 },
};

export const strategyLabel = (name) => styles[name].label;

// Score only public information. No peeking at the next ticket or card.
function landingValue(s, n, extra = false) {
  const p = s.me,
    id = next(s, n),
    tile = s.route[id],
    lot = s.lots.find((a) => a.id === id);
  const style = styles[p.name];
  let v = p.pos + n >= s.route.length ? 500 : 0;
  if (lot) {
    if (lot.owner === p) v += lot.level < 3 && p.t >= 1000 ? 680 : 50;
    else if (lot.owner) v -= fee[lot.level] + (style.safety || 0);
    else if (p.t > 600) v += 410 + (style.land || 0);
  } else if (tile.company && !extra) {
    if (!tile.company.avatar) {
      const high = Math.min(...p.gear.map((c) => c.output));
      const vendor = tile.company.key;
      const premium = vendor === 'NVIDIA';
      if (p.gear.length < 2 || high < (premium ? 300 : 100))
        v +=
          (premium && p.t >= 1750 ? 1050 : premium ? 120 : 660) +
          (style.hardware || 0) +
          (vendor === 'AMD' ? style.budget || 0 : 0);
    } else v += (tile.company.avatar === p.name ? 760 : 270) + (style.risk || 0);
  } else if (tile.kind === 'power') v += 300;
  else if (tile.kind === 'fund') v += 500 + (style.budget || 0);
  else if (tile.kind === 'speed' && !extra) v += 180;
  return v + n * 5;
}
export function computerChoice(s, event) {
  if (!event.options) return;
  const valid = event.options.map((opt, i) => ({ ...opt, i })).filter((o) => !o.disabled);
  if (!valid.length) throw Error('Decision has no legal option');
  const best = (score) => valid.reduce((a, b) => (score(b.value) > score(a.value) ? b : a)).i;
  if (event.kind === 'hand')
    return best((c) =>
      c.type === '装机'
        ? c.cost < s.me.t
          ? c.output + 50
          : 50
        : c.type === '增益'
          ? 120
          : c.type === '取舍'
            ? 60
            : 0,
    );
  const p = s.me;
  switch (event.purpose) {
    case 'mode': {
      const max = Math.max(...[1, 2, 3, 4, 5, 6].map((n) => landingValue(s, n)));
      const free = ['C53-10', 'C16-10', 'C26-02', 'C58-04'].some((id) => s.effects.has(id));
      const style = styles[p.name];
      const reserve = style.reserve;
      const deep =
        free ||
        (p.t > reserve && max > (style.deep ? 300 : 630) && (style.deep || s.random() < 0.85)) ||
        (p.t > reserve + 1150 && max > 360);
      const think =
        (p.t > 880 && s.random() < style.think) ||
        s.effects.has('C70-05') ||
        s.effects.has('C16-02');
      return best((mode) =>
        mode === 'normal' ? 1 : mode === 'deep' ? (deep ? 3 : 0) : think ? 2 : 0,
      );
    }
    case 'steps':
      return best((v) => landingValue(s, v.v ?? v) - (v.price || 0));
    case 'boost':
      return best((n) => landingValue(s, n, true));
    case 'gear':
      return best((slot) => (slot < 0 ? 0 : event.card.output - (p.gear[slot]?.output ?? 0)));
    case 'build':
      return best((t) => (t ? 1 + t.level + (styles[p.name].land && !t.level ? 3 : 0) : 0));
  }
  if (valid.some((o) => o.value === 'ok'))
    return best((v) => (v === 'ok' ? 0 : v === 'C53-01' ? 2 : 1));
  if (valid[0].value?.gear) return best((v) => -power(s, v));
  if (valid[0].value?.type) return best((v) => (v.type === '负面' ? 1 : 0));
  if (valid[0].value?.key) return best((v) => (v.price ? -1 : 1));
  return sample(s, valid).i;
}
