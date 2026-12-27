import { deployment, isPartner, isPartnerCard, onlinePartners } from './qwen.ts';
import { specs, extensions, estimate, validateList } from './catalog.ts';
import type { Context } from './types.ts';
import data from './base-cards.ts';
import { chooseMove, doubleWatch, listenerTarget } from './bot.ts';
import {
  playsVerification,
  redrawVerification,
  verificationRank,
  verificationTarget,
} from './verification-bot.ts';
export type Hero = 'DeepSeek' | 'GLM' | 'Qwen' | 'Gemini' | 'Claude' | 'GPT';
export type Seat = 0 | 1;
export type Compensation = 'base' | 'coin' | 'extra';
export const bonusId = 'Bonus-01';
export const other = (s: Seat): Seat => (s === 0 ? 1 : 0);
export const opposite = (h: Hero): Hero => (h === 'DeepSeek' ? 'GLM' : 'DeepSeek');
export const HERO = (h: Hero) => data.heroes.find((x) => x.id === h)!;
export const book: Record<string, (typeof data.cards)[number]> = Object.fromEntries(
  data.cards.map((c) => [c.id, c]),
);
export type Card = (typeof data.cards)[number] & {
  uid: string;
  readyTurn?: number;
  exileAfterUse?: boolean;
};
export type Device = {
  card: Card;
  hp: number;
  max: number;
  left: number;
  progress: number;
  countdown?: number | undefined;
  offline: boolean;
  guard: boolean;
};
const charges: Record<string, number> = {
  'DeepSeek-10': -1,
  'DeepSeek-11': 3,
  'GLM-09': -1,
  'GLM-10': 3,
  'Neutral-17': 4,
  'Neutral-19': 3,
  'DeepSeek-13': -1,
  'DeepSeek-14': -1,
  'GLM-13': 2,
  'GPT-22': -1,
  'Claude-21': -1,
  'Qwen-21': -1,
  'Qwen-22': -1,
};
for (const s of extensions) {
  if (book[s.id]) throw Error('重复卡牌 ' + s.id);
  book[s.id] = {
    id: s.id,
    owner: s.id.split('-')[0]!,
    title: s.title,
    cost: s.cost,
    kind: s.kind,
    effect: s.effect,
    detail: s.detail ?? '',
    relay: false,
  };
  if (!['技巧', '攻击'].includes(s.kind)) charges[s.id] = s.uses ?? -1;
}
export const isDevice = (c: Card) => Object.hasOwn(charges, c.id);
export function makeDevice(card: Card): Device {
  if (!isDevice(card)) throw new Error(card.title + ' 不能部署');
  return {
    card,
    hp: 3,
    max: 3,
    left: charges[card.id]!,
    progress: 0,
    countdown: specs[card.id]?.countdown,
    offline: false,
    guard: !!specs[card.id]?.guard || card.id === 'DeepSeek-14' || card.id === 'Qwen-21',
  };
}
export function protectedHero(p: Pick<Fighter, 'zone'>): boolean {
  return p.zone.some((d) => d.guard && !d.offline && d.hp > 0);
}

// The same public board information drives dragging and the turn's target prompt.
export function targetPool(
  p: Pick<Fighter, 'id' | 'zone'>,
  enemy: Pick<Fighter, 'zone'>,
  c?: Card,
) {
  const install = !!c && isDevice(c);
  const lead = c?.id === 'Qwen-23';
  const cut = c?.id === 'Neutral-18';
  const attack = !c || c.kind === '攻击';
  const face = attack && !protectedHero(enemy);
  let list: Device[] = [];
  let title = face ? '选择攻击目标' : '护主 · 选择敌方设备';
  if (lead) {
    list = onlinePartners(p);
    title = '今天你带队 · 选择伙伴';
  } else if (install) {
    const { same, full } = deployment(p, c);
    list = same ? [same] : full ? p.zone : [];
    title = same ? '替换同名设备？' : '运行区已满 · 选择要替换的设备';
  } else if (cut) {
    list = enemy.zone.filter((d) => !d.offline);
    title = '紧急断电 · 选择设备';
  } else if (attack) list = enemy.zone;
  return { install, lead, attack, face, list, title, aimed: attack || lead || cut };
}
const machine = (p: Fighter, id: string) => p.zone.find((d) => d.card.id === id && !d.offline);
export const detail = (d: Device) =>
  [
    d.hp + '/' + d.max + ' 耐久',
    d.left > 0 ? '剩余 ' + d.left + ' 次' : '',
    d.card.id === 'GLM-09' ? d.progress + '/5 进度' : '',
    d.countdown ? '倒计时 ' + d.countdown : '',
    d.card.id === 'Claude-61' ? (d.progress ? '已申诉，完成时摸 2' : '未申诉，完成时打 4') : '',
    d.offline ? '暂停中' : d.guard ? '护主' : '',
  ]
    .filter(Boolean)
    .join(' · ');
export function deck(h: Hero, list?: string[]): Card[] {
  return (list ?? data.decks[h].solo).map((id, i) => ({ ...book[id]!, uid: h + i }));
}
export const fee = (c: Card) => (c.id === 'Neutral-09' ? 1 : c.cost);
export const abilities = (h: Hero) =>
  ({ DeepSeek: '饭票', GLM: '思考', GPT: '余烬', Claude: '加费', Gemini: '连打', Qwen: '伙伴' })[h];
export interface Option {
  label: string;
  card?: Card;
  reason?: string;
  info?: string;
  action?: string;
  target?: string;
}
export type Stage =
  | 'redraw'
  | 'main'
  | 'choice'
  | 'response'
  | 'select'
  | 'action'
  | 'skill'
  | 'effect'
  | 'turn'
  | 'result';
export interface Event {
  stage: Stage;
  seat: Seat;
  title: string;
  info?: string;
  items?: Option[];
  min?: number;
  max?: number;
  best?: number[];
  card?: Card;
  delta?: number;
  source?: string;
  device?: string | undefined;
}
export type Flow<T = void> = Generator<Event, T, number[]>;
export const names = ['我方', '对方'];
export class Fighter {
  marks: Record<string, number> = {};
  temp: Record<string, number> = {};
  zone: Device[] = [];
  removed: Card[] = [];
  fireUsed = false;
  penalty = 0;
  ember = 0;
  tax = 0;
  discount = 0;
  cache = 0;
  cacheUsed = false;
  deployed = false;
  ulted = false;
  attacked = false;
  technique = false;
  hurtThisTurn = false;
  hp = 20;
  stock = 0;
  ap = 0;
  bonus = 0;
  cool = 0;
  hand: Card[] = [];
  pile: Card[];
  bin: Card[] = [];
  guarded = false;
  hit = false;
  healed = false;
  copy = false;
  basic = false;
  actions = 0;
  used = new Set<string>();
  turn = 0;
  debts: { amount: number; due: number }[] = [];
  get debt() {
    return this.debts.reduce((sum, d) => sum + d.amount, 0);
  }
  get energy() {
    return this.ap + this.bonus;
  }
  pay(n: number) {
    const b = Math.min(this.bonus, n);
    if (b > 0) this.temp = { ...this.temp, 已花临时: 1 };
    this.bonus -= b;
    this.ap -= n - b;
  }
  id: Hero;
  list: string[] | undefined;
  constructor(id: Hero, list?: string[]) {
    this.id = id;
    this.list = list;
    this.pile = deck(id, list);
  }
}
const rank = (c: Card) =>
  ({
    [bonusId]: 8,
    [A]: 4,
    'DeepSeek-01': 6,
    'DeepSeek-05': 9,
    'DeepSeek-04': 2,
    'GLM-05': 10,
    'GLM-03': 8,
    'GLM-06': 5,
    'GLM-08': 4,
    'Neutral-12': 8,
    'Neutral-09': 1,
    'Neutral-08': 2,
    'Neutral-03': 7,
    'Neutral-07': 3,
    'Neutral-15': 7,
    'DeepSeek-09': 7,
    'DeepSeek-10': 7,
    'DeepSeek-11': 5,
    'DeepSeek-12': 7,
    'GLM-09': 8,
    'GLM-10': 7,
    'GLM-11': 9,
    'Neutral-17': 7,
    'Neutral-18': 4,
    'Neutral-19': 7,
  })[c.id] ?? 5;
const A = 'DeepSeek-02';
const handRank = (p: Fighter, q: Fighter) =>
  playsVerification(p, q) ? verificationRank(p.hand) : rank;
const options = (c: Card[]): Option[] => c.map((card) => ({ label: card.title, card }));
const sortIndex = (arr: Card[], fn: (c: Card) => number) =>
  arr.map((_, i) => i).sort((a, b) => fn(arr[a]!) - fn(arr[b]!));
export const maxStock = (p: Fighter, n: number) => {
  p.stock = Math.min(6, p.stock + n);
};
const recycle = (p: Fighter, card: Card) =>
  p.bin.filter((c) => c.kind === (card.id === 'GLM-08' ? '技巧' : '应对'));
export class Duel {
  actors: [Fighter, Fighter];
  active: Seat;
  round = 1;
  lead: Seat;
  logs: { round: number; seat: Seat; msg: string }[] = [];
  state!: Event;
  winner: Seat | null = null;
  finishTurn = false;
  run: Flow;
  random: () => number;
  readonly compensation: Compensation;
  get limit() {
    return Math.min(5, 1 + Math.floor(this.round / 2));
  }
  get player() {
    return this.actors[0];
  }
  get cpu() {
    return this.actors[1];
  }
  constructor(
    id: Hero = 'DeepSeek',
    first: Seat = 0,
    seed: number = Math.floor(Math.random() * 4294967296),
    rival: Hero = opposite(id),
    setup?: (game: Duel) => void,
    compensation: Compensation = 'base',
    lists?: [string[], string[]],
  ) {
    this.compensation = compensation;
    if (id === rival) throw new Error('请选择两个不同的角色');
    this.random = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    if (lists) {
      const why = validateList(id, lists[0], book) || validateList(rival, lists[1], book);
      if (why) throw Error(why);
    }
    this.actors = [new Fighter(id, lists?.[0]), new Fighter(rival, lists?.[1])];
    this.active = this.lead = first;
    this.run = this.play(setup);
    this.advance();
  }
  context(i: Seat, c: Card, extra = 0, target?: Device): Context {
    const o = other(i);
    return { g: this, i, o, p: this.actors[i], q: this.actors[o], c, extra, target };
  }
  // Choice lists can be filtered or sorted. Identify twins by their actual board positions.
  deviceLabel(d: Device) {
    const zone = this.actors.find((owner) => owner.zone.includes(d))?.zone;
    return zone?.some((other) => other !== d && other.card.id === d.card.id)
      ? d.card.title + ' · 第' + (zone.indexOf(d) + 1) + '格'
      : d.card.title;
  }
  *trigger(i: Seat, self: Device, when: 'enter' | 'idle' | 'start' | 'watch' | 'broken'): Flow {
    const fn = specs[self.card.id]?.[when];
    if (!fn || self.offline || this.winner !== null) return;
    const effect = fn({ ...this.context(i, self.card), self });
    if (effect) yield* effect;
  }
  *beginDevice(i: Seat, d: Device): Flow {
    if (this.winner !== null || !this.actors[i].zone.includes(d) || d.offline) return;
    if (d.countdown !== undefined) {
      d.countdown--;
      const title = d.card.title + (d.countdown > 0 ? ' · 倒计时 ' + d.countdown : ' · 任务完成');
      if (d.countdown > 0) this.log(i, title);
      else this.remove(i, d, '完成');
      yield { stage: 'effect', seat: i, title, device: d.card.uid };
      if (d.countdown === 0) {
        const complete = specs[d.card.id]?.complete;
        const effect = complete?.({ ...this.context(i, d.card), self: d });
        if (effect) yield* effect;
      }
      return;
    }
    yield* this.trigger(i, d, 'start');
  }
  shuffle(a: Card[]) {
    for (let n = a.length - 1; n > 0; n--) {
      const i = Math.floor(this.random() * (n + 1));
      [a[n], a[i]] = [a[i]!, a[n]!];
    }
  }
  advance(choice: number[] = []) {
    const s = this.state;
    if (s?.stage === 'result') return;
    if (
      s?.items &&
      (choice.length < (s.min ?? 1) ||
        choice.length > (s.max ?? 1) ||
        new Set(choice).size !== choice.length ||
        Array.from(choice).some((i) => !Number.isInteger(i) || !s.items![i] || s.items![i]!.reason))
    )
      throw Error('不合法的操作');
    const n = this.run.next(choice);
    if (n.done === false) this.state = n.value;
    else if (this.winner !== null)
      this.state = {
        stage: 'result',
        seat: this.winner,
        title: this.winner === 0 ? '胜利' : '落败',
      };
    else throw Error('战斗意外中断');
    return this.state;
  }
  // Only the player sees the identity of a card fetched from a hidden pile.
  logSearch(seat: Seat, source: string, card: Card) {
    this.log(seat, source + (seat === 0 ? ' · 找到「' + card.title + '」' : ' · 找到 1 张牌'));
  }
  log(seat: Seat, msg: string) {
    this.logs.unshift({ seat, round: this.round, msg });
  }
  // advance validates the choice count and every index before resuming the generator.
  choose(
    seat: Seat,
    title: string,
    items: Option[],
    best: number[],
    info?: string,
    min?: 1,
    max?: number,
    stage?: Stage,
  ): Flow<[number, ...number[]]>;
  choose(
    seat: Seat,
    title: string,
    items: Option[],
    best: number[],
    info?: string,
    min?: number,
    max?: number,
    stage?: Stage,
  ): Flow<number[]>;
  *choose(
    seat: Seat,
    title: string,
    items: Option[],
    best: number[],
    info = '',
    min = 1,
    max = 1,
    stage: Stage = 'choice',
  ): Flow<number[]> {
    return yield { seat, stage, title, items, best, info, min, max };
  }
  *yes(
    seat: Seat,
    title: string,
    info: string,
    y: string,
    n: string,
    ok: boolean,
    react = false,
  ): Flow<boolean> {
    const a = yield* this.choose(
      seat,
      title,
      [{ label: y }, { label: n }],
      [+!ok],
      info,
      1,
      1,
      react ? 'response' : 'choice',
    );
    return a[0] === 0;
  }
  *draw(i: Seat, n = 1): Flow {
    const p = this.actors[i];
    for (let j = 0; j < n; j++) {
      if (!p.pile.length) {
        yield* this.loss(i, 1, '牌库耗尽', true);
        if (this.winner !== null) return;
        if (!p.bin.length) return;
        p.pile = p.bin.splice(0);
        this.shuffle(p.pile);
        this.log(i, '重洗弃牌堆');
      }
      p.hand.push(p.pile.shift()!);
    }
  }

  remove(i: Seat, d: Device, why: string) {
    const p = this.actors[i];
    const slot = p.zone.indexOf(d);
    if (slot < 0) return;
    p.zone.splice(slot, 1);
    p.bin.push(d.card);
    this.log(i, '「' + d.card.title + '」' + why + '，进入弃牌堆');
  }
  use(i: Seat, d: Device, info: string) {
    if (d.left > 0) d.left--;
    this.log(i, '「' + d.card.title + '」' + info + (d.left >= 0 ? '，剩 ' + d.left + ' 次' : ''));
    if (!d.left) this.remove(i, d, '耗尽');
  }
  *progress(i: Seat, reason: string): Flow {
    const d = machine(this.actors[i], 'GLM-09');
    if (!d) return;
    d.progress++;
    this.log(i, reason + ' · 长程推理 ' + d.progress + '/5');
    if (d.progress >= 5) {
      this.remove(i, d, '完成');
      yield* this.damage(other(i), 7, d.card.title);
    }
  }
  *recover(i: Seat, d: Device): Flow {
    const p = this.actors[i],
      cards = p.bin.filter((c) => c.kind === '技巧' && c.cost === 1);
    if (!cards.length) return;
    const skip = { label: '暂不回收', info: '保留可用次数' };
    const pick = sortIndex(cards, (c) => -rank(c))[0]!;
    const [n] = yield* this.choose(
      i,
      'DeepSeek Harness · 回收技巧',
      [...cards.map((c) => ({ label: c.title, info: c.effect })), skip],
      [p.hand.length >= 10 ? cards.length : pick],
      '取回一张原费为 1 的技巧，下个自己回合起可用。',
    );
    const card = cards[n];
    if (!card) return;
    p.bin.splice(p.bin.indexOf(card), 1);
    card.readyTurn = p.turn + 1;
    p.hand.push(card);
    this.use(i, d, '取回「' + card.title + '」，下个自己回合起可用');
  }
  *heal(i: Seat, n: number, source: string): Flow {
    const p = this.actors[i],
      k = Math.min(n, 20 - p.hp);
    if (!k) {
      this.log(i, '已满血，未产生回复');
      return;
    }
    p.hp += k;
    const first = !p.healed;
    p.healed = true;
    if (p.id === 'DeepSeek') maxStock(p, k);
    let left = k;
    for (const d of p.debts) {
      const x = Math.min(left, d.amount);
      left -= x;
      d.amount -= x;
    }
    p.debts = p.debts.filter((d) => d.amount);
    const title = '回复 ' + k + ' 点生命' + (left === k ? '' : '，抵账 ' + (k - left));
    this.log(i, title);
    yield { stage: 'effect', seat: i, delta: k, title, source };
    const harness = machine(p, 'DeepSeek-11');
    if (first && harness && this.active === i) yield* this.recover(i, harness);
  }
  *loss(i: Seat, n: number, source: string, direct = false): Flow {
    if (!n) return;
    const p = this.actors[i];
    p.hp = Math.max(0, p.hp - n);
    if (!direct) {
      p.hit = true;
      // Taking damage can interrupt even a task whose positive effects are suspended.
      const d = p.zone.find((x) => x.card.id === 'GLM-09');
      if (d && n >= 2 && d.progress > 0) {
        d.progress--;
        this.log(i, '单次受伤至少 2 点 · 长程推理退至 ' + d.progress + '/5');
      }
    }
    this.log(i, source + ' · 失去 ' + n + ' 点生命');
    if (!p.hp) this.winner = other(i);
    yield { stage: 'effect', seat: i, title: source, delta: -n };
  }
  *damage(i: Seat, n: number, source: string): Flow {
    if (this.winner !== null) return;
    const p = this.actors[i];
    const cooler = machine(p, 'Neutral-19');
    if (!p.hurtThisTurn && cooler && n > 0) {
      n--;
      this.use(i, cooler, '减免 1 点伤害');
    }
    p.hurtThisTurn = true;
    if (!p.guarded && n > 0) {
      type Guard = { card: Card; spend: number; amount: number; score: number; desc: string };
      const g: Guard[] = [];
      for (const card of p.hand) {
        const add = (spend: number, amount: number, score: number, desc: string) =>
          g.push({ card, spend, amount, score, desc });
        if (card.id === 'Neutral-12')
          add(0, Math.min(2, n), n >= 2 || p.hp <= 3 ? 7 : 0, '抵消 ' + Math.min(2, n) + ' 点');
        if (card.id === 'DeepSeek-01')
          add(
            0,
            Math.min(3, n),
            p.hp < 19 && p.cool <= 1 && n > 1 ? 8 : 0,
            '延后 ' + Math.min(3, n) + ' 点，回血可抵账',
          );
        if (card.id === 'GLM-06' || (card.id === 'DeepSeek-06' && n >= 2)) {
          for (let x = 1; x <= Math.min(p.stock, n, 3); x++) {
            const score =
              p.id === 'GLM' ? (p.hp < 9 ? 1 + x : -1) : p.stock > 3 && n >= 2 ? 2 + x : -1;
            add(x, x, score, '花 ' + x + ' 点' + abilities(p.id) + '，抵消 ' + x + ' 点');
          }
        }
      }
      if (g.length) {
        let best = 0,
          score = 0;
        g.forEach((v, j) => {
          const foe = this.actors[other(i)];
          const incoming = foe.id === 'GLM' && (foe.ulted || foe.stock === 6);
          const save = incoming && foe.energy >= 3 && n < 4 && p.hp > n + 2;
          const s = (save ? 0 : v.score) + (p.hp <= n && p.hp > n - v.amount ? 100 : 0);
          if (s > score) {
            best = j + 1;
            score = s;
          }
        });
        const [j] = yield* this.choose(
          i,
          source + ' · 即将受到 ' + n + ' 点伤害',
          [
            { label: '承受伤害', info: '保留应对次数' },
            ...g.map((v) => ({ label: v.card.title, info: v.desc })),
          ],
          [best],
          '本轮仅可应对一次，打出后消耗手牌。',
          1,
          1,
          'response',
        );
        if (j) {
          const { card, spend, amount } = g[j - 1]!;
          p.stock -= spend;
          n -= amount;
          if (card.id === 'DeepSeek-01') p.debts.push({ amount, due: p.turn + 1 });
          yield* this.respond(i, card, g[j - 1]!.desc);
        }
      }
    }
    if (this.winner !== null) return;
    if (n > 0) yield* this.loss(i, n, source);
    else this.log(i, '本段伤害已全部处理');
  }
  *respond(i: Seat, card: Card, info: string): Flow {
    const p = this.actors[i];
    p.guarded = true;
    p.hand.splice(p.hand.indexOf(card), 1);
    if (card.exileAfterUse) {
      p.removed.push(card);
      this.log(i, '「' + card.title + '」由饭票找零取回，本次使用后移出本局');
    } else p.bin.push(card);
    this.log(i, '应对 · ' + card.title + '，' + info);
    yield { stage: 'action', seat: i, title: card.title, card, info };
    // Each side may respond just once per round, so this doubles as Claude's passive trigger.
    const o = other(i);
    if (this.actors[o].id === 'Claude') {
      this.log(o, '对手应对 · Claude 摸 1 张牌');
      yield* this.draw(o);
    }
  }
  *tax(i: Seat, c: Card): Flow<boolean> {
    const o = other(i),
      p = this.actors[i],
      q = this.actors[o],
      timeout = q.hand.find((x) => x.id === 'Neutral-15');
    if (c.kind !== '技巧' || !timeout || q.guarded) return false;
    const accept = yield* this.yes(
      o,
      '要打出「请求超时」吗？',
      c.title + ' · ' + c.effect + ' 对手还剩 ' + p.energy + ' 费。',
      '要求补交 1 费',
      '放行',
      c.id === 'GLM-03' ||
        (!p.energy &&
          (this.round > 3 ||
            q.id === 'GLM' ||
            q.hand.filter((v) => v.id === 'Neutral-15').length > 1)) ||
        (c.id === 'DeepSeek-02' && p.hp < 8),
      true,
    );
    if (!accept) return false;
    yield* this.respond(o, timeout, '要求对手补交 1 费');
    if (this.winner !== null) return true;
    if (
      p.energy &&
      (yield* this.yes(
        i,
        '请求超时',
        c.title + ' 已被质疑，补交 1 点算力可以继续结算。',
        '补交 1 费',
        '放弃这张牌',
        true,
      ))
    ) {
      p.pay(1);
      this.log(i, '补交 1 费');
      return false;
    }
    this.log(i, c.title + ' 被取消，费用不退');
    return true;
  }
  *strike(i: Seat, n: number, source: string, target?: Device): Flow {
    const p = this.actors[i];
    if (!target) {
      yield* this.damage(i, n, source);
      return;
    }
    if (!p.zone.includes(target)) return;
    const amount = Math.min(target.hp, n);
    target.hp -= amount;
    this.log(
      i,
      source + ' 命中「' + target.card.title + '」，耐久 −' + amount + '，剩余 ' + target.hp,
    );
    if (!target.hp) this.remove(i, target, '被拆除');
    yield {
      stage: 'effect',
      seat: i,
      title: target.card.title + ' 受到 ' + amount + ' 点伤害',
      delta: -amount,
      device: target.card.uid,
      source,
    };
    // Only damage which brings durability to zero can trigger scrap effects.
    if (!target.hp && !target.offline) {
      yield* this.trigger(i, target, 'broken');
      if (target.card.id === 'DeepSeek-14') {
        maxStock(p, 2);
        this.log(i, '不锈钢饭盆 · 报废，饭票增至 ' + p.stock);
      } else if (target.card.id === 'GPT-22') this.ignite(other(i), 1, '幼龙孵化箱 · 报废');
    }
  }
  ignite(i: Seat, n: number, source: string) {
    const p = this.actors[i];
    p.ember = Math.min(3, p.ember + n);
    this.log(i, source + ' · 余烬 ' + p.ember + '/3');
  }
  repair(i: Seat, d: Device, n: number, source: string) {
    const restored = Math.min(n, d.max - d.hp);
    if (restored > 0) {
      d.hp += restored;
      this.log(i, source + ' · 「' + d.card.title + '」恢复 ' + restored + ' 点耐久');
    }
  }
  discard(p: Fighter, card: Card) {
    if (card.id === bonusId) p.removed.push(card);
    else p.bin.push(card);
  }
  *resolve(i: Seat, c: Card, target?: Device, extra = 0): Flow {
    const o = other(i),
      p = this.actors[i],
      q = this.actors[o],
      name = c.title;
    const fn = specs[c.id]?.resolve;
    if (fn) {
      const effect = fn(this.context(i, c, extra, target));
      if (effect) yield* effect;
      return;
    }
    let n: number;
    switch (c.id) {
      case bonusId:
        p.bonus++;
        this.log(i, '临时算力 +1 · 本回合优先消耗');
        yield { stage: 'effect', seat: i, title: '临时算力 +1' };
        return;
      case 'DeepSeek-02': {
        const before = p.hp;
        yield* this.heal(i, 1, name);
        if (before === 19) yield* this.draw(i, 2);
        return;
      }
      case 'DeepSeek-03': {
        const b = yield* this.yes(
          o,
          '拼好饭',
          '让对方摸 1 张，把这次伤害从 2 降为 1。',
          '同意，受 1 点',
          '拒绝，受 2 点',
          q.hp < 7,
        );
        if (b) yield* this.draw(i);
        n = b ? 1 : 2;
        break;
      }
      case 'DeepSeek-04':
      case 'GLM-08': {
        const pool = recycle(p, c);
        p.stock -= 2;
        if (pool.length) {
          const weight = handRank(p, q);
          const [j] = yield* this.choose(
            i,
            name,
            options(pool),
            [sortIndex(pool, (v) => -weight(v))[0]!],
            '取回一张弃牌。',
            1,
            1,
            'select',
          );
          if (c.id === 'DeepSeek-04') pool[j]!.exileAfterUse = true;
          p.hand.push(pool[j]!);
          p.bin.splice(p.bin.indexOf(pool[j]!), 1);
          this.log(i, '取回「' + pool[j]!.title + '」');
        }
        return;
      }
      case 'DeepSeek-05':
        this.log(i, '光盘行动 · 消耗 ' + p.stock + ' 张饭票');
        n = 1 + p.stock;
        p.stock = 0;
        break;
      case 'DeepSeek-09':
        yield* this.loss(i, 2, '极限降本 · 支付生命', true);
        n = 3;
        break;
      case 'DeepSeek-12':
        n = 2 + 2 * p.cache;
        this.log(i, '成本击穿 · 消耗 ' + p.cache + ' 点缓存');
        p.cache = 0;
        break;
      case 'DeepSeek-07': {
        yield* this.heal(i, 1, name);
        if (
          q.hp < 20 &&
          (yield* this.yes(
            o,
            '开源食谱',
            '你可以回复 1 点生命，但会让对方额外获得 2 张饭票。',
            '接受回复',
            '拒绝',
            q.hp < 4 || p.stock === 6,
          ))
        ) {
          yield* this.heal(o, 1, name);
          maxStock(p, 2);
          this.log(i, '获得 2 张饭票');
        }
        return;
      }
      case 'DeepSeek-08':
        n = p.healed ? 3 : 1;
        break;
      case 'GLM-01': {
        yield* this.draw(i, 2);
        if (this.winner !== null || !p.hand.length) return;
        const [j] = yield* this.choose(
          i,
          name,
          options(p.hand),
          [sortIndex(p.hand, handRank(p, q))[0]!],
          '选 1 张手牌放回牌库底。',
          1,
          1,
          'select',
        );
        p.pile.push(...p.hand.splice(j, 1));
        return;
      }
      case 'GLM-02': {
        const top = p.pile.splice(0, 3);
        if (!top.length) return;
        const weight = handRank(p, q);
        const [j] = yield* this.choose(
          i,
          name,
          options(top),
          [sortIndex(top, (v) => -weight(v))[0]!],
          '从牌库顶挑 1 张加入手牌。',
          1,
          1,
          'select',
        );
        p.hand.push(...top.splice(j, 1));
        if (top.length > 1) {
          const [first] = yield* this.choose(
            i,
            '安排顺序',
            options(top),
            [sortIndex(top, (v) => -weight(v))[0]!],
            '选下一张最先摸到的牌。',
            1,
            1,
            'select',
          );
          if (first) top.reverse();
        }
        p.pile.unshift(...top);
        return;
      }
      case 'GLM-03':
        p.copy = true;
        return;
      case 'GLM-04':
        if (p.actions === 1 && p.stock < 6) {
          maxStock(p, 1);
          this.log(i, '分步推导 · 首张牌，思考 +1');
        }
        n = 3;
        break;
      case 'GLM-05':
        n = 2 + Math.min(4, p.actions - 1);
        break;
      case 'GLM-07':
        n = q.guarded ? 3 : 1;
        break;
      case 'GLM-11':
        n = p.ulted ? 8 : 4;
        break;
      case 'GLM-12': {
        yield* this.draw(i);
        if (this.winner !== null || p.actions !== 1) return;
        const end = yield* this.yes(
          i,
          name,
          '首发 · 立即进入回合结束阶段，获得 1 点思考。剩余普通算力照常结算。',
          '结束并获得思考',
          '继续行动',
          p.stock < 6 && !p.ulted && p.ap + p.stock < 6,
        );
        if (end) {
          maxStock(p, 1);
          this.finishTurn = true;
          this.log(i, '首发 · 思考增至 ' + p.stock + '，立即结束回合');
        }
        return;
      }
      case 'GPT-21':
      case 'Gemini-22': {
        // Lock the volley length before the first response. A copy starts a new volley.
        const times = c.id === 'GPT-21' ? 3 : q.guarded ? 4 : 2;
        for (let j = 0; j < times; j++) {
          if (this.winner !== null || (target && !q.zone.includes(target))) return;
          yield* this.strike(
            o,
            1 + (j === 0 ? extra : 0),
            name + ' · 连发 ' + (j + 1) + '/' + times,
            target,
          );
        }
        if (c.id === 'GPT-21' && !target && this.winner === null) this.ignite(o, 1, name);
        return;
      }
      case 'Claude-22': {
        if (q.hand.length) {
          const discard = yield* this.yes(
            o,
            name,
            '弃掉一张自己选择的手牌，或让对手摸 2 张牌。这个选择不消耗应对。',
            '选择弃牌',
            '让对手摸 2 张',
            q.hand.length > 2 || q.hand.some((v) => rank(v) < 5),
          );
          if (discard) {
            const [j] = yield* this.choose(
              o,
              '申诉入口 · 弃 1 张手牌',
              options(q.hand),
              [sortIndex(q.hand, rank)[0]!],
              '选择要弃掉的牌。',
              1,
              1,
              'select',
            );
            const dropped = q.hand.splice(j, 1)[0]!;
            this.discard(q, dropped);
            this.log(o, '申诉入口 · 弃掉「' + dropped.title + '」');
            return;
          }
        }
        this.log(i, '申诉入口 · 摸 2 张牌');
        yield* this.draw(i, 2);
        return;
      }
      case 'Gemini-21':
        if (p.actions === 1) {
          p.discount++;
          this.log(i, '首发 · 下一张技巧少付 ' + p.discount + ' 费');
        }
        n = 1;
        break;
      case 'Qwen-23':
        if (target) {
          if (target.guard) this.repair(i, target, 2, name);
          else {
            target.guard = true;
            this.log(i, '「' + target.card.title + '」获得护主');
          }
        }
        return;
      case 'Neutral-18':
        if (target) {
          target.offline = true;
          this.log(i, '紧急断电 · 「' + target.card.title + '」停用至其主人下回合结束');
          yield {
            stage: 'effect',
            seat: o,
            device: target.card.uid,
            title: target.card.title + ' 暂停',
            source: name,
          };
        }
        return;
      case 'Neutral-01':
        n = 2;
        break;
      case 'Neutral-03': {
        const hit = !target && q.hit;
        yield* this.strike(o, 4 + extra, name, target);
        if (hit && this.winner === null) yield* this.draw(i);
        return;
      }
      case 'Neutral-04':
        n = q.hand.length > p.hand.length ? 3 : 1;
        break;
      case 'Neutral-07': {
        const best = sortIndex(p.hand, rank)
          .filter((j) => rank(p.hand[j]!) <= 3)
          .slice(0, 2);
        const sel = p.hand.length
          ? yield* this.choose(
              i,
              name,
              options(p.hand),
              best,
              '可选至多 2 张手牌依次沉底，再摸等量加 1 张。',
              0,
              Math.min(2, p.hand.length),
              'select',
            )
          : [];
        p.pile.push(...sel.map((j) => p.hand[j]!));
        p.hand = p.hand.filter((_, j) => !sel.includes(j));
        yield* this.draw(i, sel.length + 1);
        return;
      }
      case 'Neutral-08':
      case 'Neutral-09':
        yield* this.draw(i);
        return;
      default:
        throw Error('未知主动牌 ' + name);
    }
    if (this.winner === null) yield* this.strike(o, n + extra, name, target);
  }
  adjusted(p: Fighter, c: Card) {
    return c.kind === '应对'
      ? fee(c)
      : Math.max(0, fee(c) + p.penalty + p.tax - (c.kind === '技巧' ? p.discount : 0));
  }
  price(p: Fighter, c: Card) {
    const cost = this.adjusted(p, c);
    return cost > 0 && c.kind === '技巧' && p.cache > 0 && !p.cacheUsed ? cost - 1 : cost;
  }
  reason(p: Fighter, c: Card) {
    if (c.kind === '应对') return '满足条件时会自动询问';
    if (p.used.has(c.id)) return '本回合已用过同名牌';
    if ((c.readyTurn ?? 0) > p.turn) return '下个自己回合可用';
    if (isDevice(c) && p.deployed) return '本回合已部署';
    if (c.id === 'DeepSeek-09' && p.hp < 3) return '至少需要 3 点生命';
    if (
      c.id === 'Neutral-18' &&
      !this.actors[p === this.player ? 1 : 0].zone.some((d) => !d.offline)
    )
      return '没有可断电的敌方设备';
    if (c.id === 'Qwen-23' && !onlinePartners(p).length) return '没有在线的己方伙伴';
    const why = specs[c.id]?.can?.(p, this.actors[p === this.player ? 1 : 0]);
    if (why) return why;
    if (this.price(p, c) > p.energy) return '算力不足';
    if (['DeepSeek-04', 'GLM-08'].includes(c.id)) {
      if (p.stock < 2) return '需要 2 点' + abilities(p.id);
      if (!recycle(p, c).length) return '暂无可取回的弃牌';
    }
    return '';
  }
  skillReason(p: Fighter) {
    if (p.cool > 0) return '技能冷却中';
    if (p.energy < HERO(p.id).fee) return '算力不足';
    if (p.id === 'GLM' && p.stock < 6) return '思考不足 6 点';
    if (p.id === 'Qwen' && !onlinePartners(p).length) return '没有在线的己方伙伴';
    if (p.id === 'Gemini' && p.actions !== 1)
      return p.actions === 0 ? '请先打出 1 张主动牌' : '本回合已打出第 2 张主动牌';
    return '';
  }
  actions(i: Seat): Option[] {
    const p = this.actors[i],
      h = HERO(p.id);
    return [
      ...p.hand.map((c) => ({ card: c, label: c.title, reason: this.reason(p, c) })),
      {
        action: 'basic',
        label: '普通攻击',
        reason: p.basic ? '本回合已普攻' : p.energy < 1 ? '算力不足' : '',
      },
      { action: 'skill', label: h.power, reason: this.skillReason(p) },
      { action: 'end', label: '结束回合' },
    ];
  }

  value(d: Device): number {
    if (d.guard) return d.card.id === 'Qwen-21' ? 15 : 12;
    if (d.countdown) return d.countdown === 1 ? 14 : 8;
    if (d.card.id === 'GLM-13') return 4 + d.left;
    if (['GPT-22', 'DeepSeek-13', 'Claude-21', 'Qwen-22'].includes(d.card.id)) return 8;
    if (d.card.id === 'GLM-09') return 4 + 3 * d.progress;
    if (d.card.id === 'DeepSeek-10') return this.round < 8 ? 7 : 4;
    return (
      ({ 'DeepSeek-11': 3, 'GLM-10': 6, 'Neutral-17': 6, 'Neutral-19': 5 }[d.card.id] ?? 2) + d.left
    );
  }

  // Device target selection is a preview: until every required choice has
  // returned, no cards, copies, uses, or resources change hands.
  *target(i: Seat, c?: Card): Flow<Device | undefined | null> {
    const p = this.actors[i],
      enemy = this.actors[other(i)];
    const { install, lead, attack, face, list, title } = targetPool(p, enemy, c);
    if (!list.length) return;
    const items: Option[] = list.map((d) => ({
      label: this.deviceLabel(d),
      info: detail(d),
      target: d.card.uid,
    }));
    if (face)
      items.unshift({
        target: 'hero',
        label: enemy.id + ' 本体',
        info: '剩余 ' + enemy.hp + ' 点生命',
      });
    items.push({
      label: '取消',
      info: '返回手牌，不消耗资源',
      target: 'cancel',
    });
    let best = 0;
    const dismantleHit = c?.effect.includes('【拆机】')
      ? this.predict(p, enemy, c) +
        Number(['DeepSeek-52', 'Claude-52', 'Gemini-55'].includes(c.id)) * (p.copy ? 2 : 1)
      : 0;
    const sentry = attack || c?.id === 'Neutral-18' ? listenerTarget(this, p, enemy, c) : undefined;
    if (sentry) {
      best = Number(face) + list.indexOf(sentry);
    } else if (attack && playsVerification(p, enemy)) {
      best = verificationTarget(p, enemy, c);
    } else if (lead) {
      const priority = (d: Device) => (!d.guard ? 6 : d.max - d.hp);
      list.forEach((d, index) => {
        if (priority(d) > priority(list[best]!)) best = index;
      });
    } else if (
      c?.effect.includes('【拆机】') &&
      list.length &&
      (!face || enemy.hp > this.predict(p, enemy, c)) &&
      list.some((d) => d.hp <= dismantleHit)
    ) {
      const viable = list
        .filter((d) => d.hp <= dismantleHit)
        .sort((a, b) => this.value(b) - this.value(a));
      best = Number(face) + list.indexOf(viable[0]!);
    } else if (
      (c?.id === 'Neutral-34' || c?.id === 'Claude-37') &&
      list.length &&
      (!face || enemy.hp > this.predict(p, enemy, c))
    ) {
      const byValue = (d: Device) => this.value(d) + (d.guard ? 4 : 0) - (d.offline ? 8 : 0);
      best = Number(face) + list.indexOf([...list].sort((a, b) => byValue(b) - byValue(a))[0]!);
    } else if (attack && !face) {
      const hit = this.predict(p, enemy, c);
      const score = (d: Device) =>
        this.value(d) +
        (d.hp <= hit ? 6 : 0) -
        (d.offline ? 8 : 0) +
        Number(!d.offline && d.card.id === 'Qwen-21' && p.actions === 1 && p.hp <= 2) * 10;
      list.forEach((d, index) => {
        if (score(d) > score(list[best]!)) best = index;
      });
    } else if (attack) {
      const hit = this.predict(p, enemy, c);
      // Disrupt a threatening engine if a small hit will break it. Never
      // throw burst damage at a device when a face hit can finish the game.
      const bonus = Number(!!c && p.id === 'GPT' && !p.fireUsed && enemy.ember > 0);
      if (enemy.hp > hit + bonus && enemy.hp > 5 && !p.ulted && !p.copy && hit <= 4) {
        let high = p.id === 'DeepSeek' && hit >= 2 ? 10 : 5;
        list.forEach((d, k) => {
          if (d.hp > hit) return;
          // In late turns make progress on the opposing hero instead of dismantling
          // every replacement. A task or idle effect can still be an immediate threat.
          const urgent =
            !d.offline &&
            (d.countdown === 1 ||
              (d.card.id === 'GLM-09' && d.progress >= 3) ||
              (d.card.id === 'GPT-22' && p.hp <= 4) ||
              (['DeepSeek-13', 'Qwen-22'].includes(d.card.id) && p.hp <= 2));
          if (!urgent && (this.round >= 6 || (hit >= 3 && this.round >= 4))) return;
          const score = this.value(d) - (hit - d.hp) - (d.offline ? 2 : 0);
          if (score > high) {
            high = score;
            best = k + 1;
          }
        });
      }
    } else {
      for (let k = 1; k < list.length; k++) {
        const cmp = this.value(list[k]!) - this.value(list[best]!);
        if (install ? cmp < 0 : cmp > 0) best = k;
      }
    }
    const [j] = yield* this.choose(i, title, items, [best], c?.title ?? '普通攻击');
    if (j === items.length - 1) return null;
    return list[j - (face ? 1 : 0)];
  }
  predict(p: Fighter, q: Fighter, c?: Card) {
    if (!c) return 1;
    const n =
      {
        'DeepSeek-03': 1,
        'DeepSeek-05': 1 + p.stock,
        'DeepSeek-08': p.healed ? 3 : 1,
        'DeepSeek-09': 3,
        'DeepSeek-12': 2 + 2 * p.cache,
        'GLM-04': 3,
        'GLM-05': 2 + Math.min(4, p.actions),
        'GLM-07': q.guarded ? 3 : 1,
        'GLM-11': p.ulted ? 8 : 4,
        'GPT-21': 3,
        'Gemini-21': 1,
        'Gemini-22': q.guarded ? 4 : 2,
        'Neutral-01': 2,
        'Neutral-03': 4,
        'Neutral-04': q.hand.length >= p.hand.length ? 3 : 1,
      }[c.id] ??
      estimate(specs[c.id]?.damage, p, q) ??
      0;
    return n * (p.copy ? 2 : 1) + Number(!p.attacked && !!machine(p, 'Neutral-17'));
  }
  *doMove(i: Seat, op: Option): Flow {
    const p = this.actors[i],
      o = other(i),
      c = op.card;
    if (op.action === 'skill') {
      const h = HERO(p.id);
      p.ulted = true;
      p.cool = h.cooldown;
      p.pay(h.fee);
      if (p.id === 'Gemini') p.actions++;
      this.log(i, '发动「' + h.power + '」');
      yield { stage: 'skill', title: h.power, seat: i, info: h.skill };
      if (p.id === 'GLM') {
        p.stock = 0;
        p.bonus += 6;
        this.log(i, '获得 6 点临时算力');
        yield { stage: 'effect', title: '临时算力 +6', seat: i, delta: 0 };
      } else if (p.id === 'GPT') {
        yield* this.damage(o, 2, h.power);
        if (this.winner === null) this.ignite(o, 2, h.power);
      } else if (p.id === 'Claude') {
        yield* this.damage(o, 2, h.power);
        if (this.winner !== null) return;
        this.actors[o].penalty = 2;
        this.log(o, '下个回合首张主动牌多付 2 费');
        yield { stage: 'effect', seat: o, title: '首张牌 +2 费' };
      } else if (p.id === 'Gemini') {
        // Count the skill once without playing a hand card or consuming a technique discount.
        yield* this.afterCard(i);
      } else if (p.id === 'Qwen') {
        const team = onlinePartners(p);
        for (const d of team) this.repair(i, d, 1, h.power);
        for (const d of team) {
          if (this.winner !== null) return;
          yield* this.damage(o, 2, h.power + ' · ' + d.card.title);
        }
      } else {
        const low = p.hp <= 4;
        yield* this.heal(i, 3, h.power);
        if (low) yield* this.draw(i);
      }
    } else if (op.action === 'basic') {
      const device = yield* this.target(i);
      if (device === null) return;
      p.basic = true;
      p.pay(1);
      const to = device?.card.title ?? this.actors[o].id;
      this.log(i, '普通攻击 → ' + to);
      yield {
        stage: 'action',
        seat: i,
        title: '普通攻击',
        device: device?.card.uid,
        info: '消耗 1 点算力，对' + to + '造成 1 点伤害。',
      };
      yield* this.strike(o, 1, '普通攻击', device);
    } else if (c) {
      const device = yield* this.target(i, c);
      if (device === null) return;
      let cost = this.adjusted(p, c);
      if (cost > this.price(p, c)) {
        const spend =
          p.energy < cost ||
          (yield* this.yes(
            i,
            '使用缓存？',
            c.title + ' · 可消耗 1 缓存抵扣 1 点技巧费用。',
            '使用缓存',
            '支付原费',
            !p.hand.some((v) => v.id === 'DeepSeek-12') || p.cache > 2 || p.energy === 3,
          ));
        if (spend) {
          p.cache--;
          p.cacheUsed = true;
          cost--;
          this.log(i, '缓存抵扣 1 点算力');
        }
      }
      p.hand.splice(p.hand.indexOf(c), 1);
      p.pay(cost);
      p.penalty = p.tax = 0;
      if (c.kind === '技巧') p.discount = 0;
      p.actions++;
      if (c.effect.includes('每回合限一次') || ['DeepSeek-04', 'GLM-08', 'GLM-03'].includes(c.id))
        p.used.add(c.id);
      const attack = c.kind === '攻击';
      const to =
        attack || c.id === 'Neutral-18' || c.id === 'Qwen-23'
          ? ' → ' + (device?.card.title ?? this.actors[o].id)
          : '';
      this.log(i, '打出「' + c.title + '」 · ' + cost + ' 费' + to);
      const twice = attack && p.copy;
      if (twice) p.copy = false;
      yield {
        stage: 'action',
        seat: i,
        title: c.title,
        card: c,
        info: c.effect,
        device: isDevice(c) ? undefined : device?.card.uid,
      };
      if (isDevice(c)) {
        p.deployed = true;
        const slot = device ? p.zone.indexOf(device) : p.zone.length;
        if (device) this.remove(i, device, '被替换');
        const deployed = makeDevice(c);
        p.zone.splice(slot, 0, deployed);
        this.log(i, '部署「' + c.title + '」 · 3 耐久');
        if (c.id === 'Qwen-22') {
          const list = p.zone
            .filter((d) => d !== deployed && isPartner(d) && d.hp < d.max)
            .sort((a, b) => a.hp - b.hp);
          const [k = 0] =
            list.length > 1
              ? yield* this.choose(
                  i,
                  c.title + ' · 选择修复对象',
                  list.map((d) => ({ label: this.deviceLabel(d), info: detail(d) })),
                  [0],
                )
              : [0];
          if (list[k]) this.repair(i, list[k], 2, c.title + ' · 上线');
        }
        yield* this.trigger(i, deployed, 'enter');
      } else if (!(yield* this.tax(i, c))) {
        const h100 = attack && !p.attacked && machine(p, 'Neutral-17');
        if (attack) p.attacked = true;
        if (h100) this.use(i, h100, '首次攻击牌首段伤害 +1');
        const fire = attack && p.id === 'GPT' && !device && !p.fireUsed && this.actors[o].ember > 0;
        if (fire) {
          p.fireUsed = true;
          this.log(i, '余烬 · 首段伤害 +1');
        }
        yield* this.resolve(i, c, device, Number(!!h100) + Number(fire));
        if (c.kind === '技巧' && !p.technique && this.winner === null) {
          p.technique = true;
          yield* this.progress(i, '首张技巧成功');
        }
        if (twice && this.winner === null) {
          if (device && !this.actors[o].zone.includes(device))
            this.log(i, '原目标已拆除，额外结算不转移');
          else {
            this.log(i, '额外结算「' + c.title + '」' + to);
            yield {
              stage: 'action',
              seat: i,
              title: '再次结算 · ' + c.title,
              device: device?.card.uid,
              info: c.effect,
              card: c,
            };
            yield* this.resolve(i, c, device);
          }
        }
      }
      if (!isDevice(c)) this.discard(p, c);
      // A cancelled card counts as played. Copies, split hits and responses never enter here.
      if (this.winner === null) yield* this.afterCard(i);
    }
  }
  *afterCard(i: Seat): Flow {
    const p = this.actors[i],
      o = other(i);
    if (p.actions === 3 && p.id === 'Gemini') {
      this.log(i, '第三张主动牌 · 摸 1 张牌');
      yield* this.draw(i);
    }
    if (p.actions !== 2) return;
    for (const d of [...this.actors[o].zone]) {
      if (this.winner !== null) return;
      if (!this.actors[o].zone.includes(d) || d.offline) continue;
      yield* this.trigger(o, d, 'watch');
      if (this.winner !== null) return;
      if (d.card.id === 'Qwen-21') {
        this.log(o, d.card.title + ' · 监听 2');
        yield* this.damage(i, 2, d.card.title + ' · 监听 2');
      } else if (d.card.id === 'Claude-21') {
        p.tax++;
        this.log(o, d.card.title + ' · 监听 2，对方下一张主动牌多付 1 费');
        yield { stage: 'effect', seat: i, title: '监听 · 下一张牌 +1 费' };
      }
    }
  }
  // All idle triggers see the same ordinary energy, before DeepInfer or thought storage.
  *idle(i: Seat): Flow {
    const p = this.actors[i],
      o = other(i),
      remaining = p.ap;
    for (const d of [...p.zone]) {
      if (this.winner !== null) return;
      if (!p.zone.includes(d) || d.offline) continue;
      yield* this.trigger(i, d, 'idle');
      if (this.winner !== null) return;
      const source = d.card.title + ' · 闲时';
      switch (d.card.id) {
        case 'DeepSeek-13':
          if (remaining >= 1) {
            if (p.hp >= 20) yield* this.damage(o, 1, source);
            else yield* this.heal(i, 1, source);
          }
          break;
        case 'GLM-13':
          if (remaining >= 2 && machine(p, 'GLM-09')) {
            this.use(i, d, '闲时推进任务');
            yield* this.progress(i, source);
          }
          break;
        case 'GPT-22':
          if (remaining >= 2) yield* this.damage(o, 2, source);
          break;
        case 'Qwen-22':
          if (remaining >= 1) yield* this.damage(o, 1, source);
          break;
      }
    }
  }
  *play(setup?: (game: Duel) => void): Flow {
    for (const i of [0, 1] as Seat[]) {
      const p = this.actors[i];
      this.shuffle(p.pile);
      p.hand.push(...p.pile.splice(0, 4));
    }
    for (const i of [0, 1] as Seat[]) {
      const p = this.actors[i];
      const hint = playsVerification(p, this.actors[other(i)])
        ? redrawVerification(p.hand)
        : p.hand.flatMap((c, j) =>
            (c.cost >= 2 && !isDevice(c) && !['GLM-05', 'GLM-04', 'GLM-11'].includes(c.id)) ||
            ['DeepSeek-04', 'GLM-08'].includes(c.id)
              ? [j]
              : [],
          );
      const swap =
        i === 1
          ? hint
          : yield* this.choose(
              i,
              '起手换牌',
              options(p.hand),
              hint,
              '选中要换掉的牌，也可全部保留。',
              0,
              4,
              'redraw',
            );
      const old = p.hand.filter((_, j) => swap.includes(j));
      p.hand = p.hand.map((c, j) => (swap.includes(j) ? p.pile.shift()! : c));
      p.pile.push(...old);
      this.shuffle(p.pile);
      this.log(i, old.length ? '换了 ' + old.length + ' 张起手牌' : '保留全部起手牌');
    }
    if (this.compensation !== 'base') {
      const second = other(this.lead);
      this.actors[second].hand.push({ ...book[bonusId]!, uid: 'second-player-bonus' });
      if (this.compensation === 'extra') {
        yield* this.draw(second);
        this.log(second, '后手补偿 · 补 1 张起手牌，获得 1 张「临时算力」');
      } else {
        this.log(second, '后手补偿 · 获得 1 张「临时算力」');
      }
    }
    while (this.winner === null) {
      for (const p of this.actors) {
        p.hit = false;
        p.guarded = false;
      }
      for (const i of [this.lead, other(this.lead)]) {
        this.active = i;
        const p = this.actors[i];
        for (const actor of this.actors) actor.hurtThisTurn = false;
        p.cacheUsed = p.attacked = p.technique = p.ulted = p.deployed = p.fireUsed = false;
        this.finishTurn = false;
        p.turn++;
        p.temp = {};
        p.ap = Math.max(0, this.limit - (p.marks['待还算力'] || 0));
        delete p.marks['待还算力'];
        p.cool = Math.max(0, p.cool - 1);
        p.used.clear();
        p.basic = p.copy = p.healed = false;
        p.actions = 0;
        this.log(i, '回合开始 · ' + p.ap + ' 算力 · 摸 1 张');
        if (
          p.id === 'Qwen' &&
          !p.marks.通义生态 &&
          !p.zone.some(isPartner) &&
          !p.hand.some(isPartnerCard)
        ) {
          const idx = p.pile.findIndex(isPartnerCard);
          if (idx >= 0) {
            const model = p.pile.splice(idx, 1)[0]!;
            p.hand.push(model);
            p.marks.通义生态 = 1;
            this.logSearch(i, '通义生态', model);
          }
        }
        yield* this.progress(i, '回合开始');
        if (this.winner !== null) return;
        for (const d of [...p.zone]) {
          yield* this.beginDevice(i, d);
          if (this.winner !== null) return;
        }
        yield* this.draw(i);
        if (this.winner !== null) return;
        yield { stage: 'turn', seat: i, title: names[i] + '回合' };
        if (setup) {
          setup(this);
          setup = undefined;
        }
        // Keep evaluating the surviving listener after a basic attack clears its twin.
        const startedWithPair = doubleWatch(this.actors[other(i)]);
        while (this.winner === null) {
          const items = this.actions(i);
          const [j] = yield* this.choose(
            i,
            '行动',
            items,
            [this.plan(i, items, startedWithPair)],
            '',
            1,
            1,
            'main',
          );
          const move = items[j]!;
          if (move.action === 'end') break;
          yield* this.doMove(i, move);
          if (this.finishTurn) break;
        }
        if (this.winner !== null) return;
        p.discount = p.penalty = p.tax = 0;
        yield* this.idle(i);
        if (this.winner !== null) return;
        if (p.ember > 0) {
          p.ember--;
          yield* this.damage(i, 1, '余烬');
          if (this.winner !== null) return;
        }
        const due = p.debts.filter((x) => x.due <= p.turn).reduce((a, d) => a + d.amount, 0);
        p.debts = p.debts.filter((x) => x.due > p.turn);
        if (due) yield* this.loss(i, due, '偿还欠账', true);
        if (this.winner !== null) return;
        const infer = machine(p, 'DeepSeek-10');
        if (infer && p.ap > 0 && p.cache < 4) {
          p.ap--;
          p.cache++;
          this.log(i, 'DeepInfer · 留存 1 缓存，现有 ' + p.cache + '/4');
        }
        if (p.id === 'GLM' && p.ap > 0) {
          const old = p.stock;
          maxStock(p, p.ap);
          const z = machine(p, 'GLM-10');
          if (z && p.stock < 6) {
            maxStock(p, 1);
            this.use(i, z, '额外获得 1 点思考');
          }
          if (old < p.stock) {
            this.log(i, '保留算力，思考 +' + (p.stock - old));
            yield { stage: 'effect', title: '思考 +' + (p.stock - old), seat: i, delta: 0 };
          }
        }
        for (const d of p.zone)
          if (d.offline) {
            d.offline = false;
            this.log(i, '「' + d.card.title + '」恢复运行');
          }
        p.temp = {};
        p.ap = p.bonus = 0;
        p.copy = false;
        const excess = p.hand.length - 10;
        if (excess > 0) {
          const drop = yield* this.choose(
            i,
            '回合结束 · 弃牌',
            options(p.hand),
            sortIndex(p.hand, handRank(p, this.actors[other(i)])).slice(0, excess),
            '手牌上限 10 张。请选择 ' + excess + ' 张弃掉。',
            excess,
            excess,
            'select',
          );
          for (const j of drop) this.discard(p, p.hand[j]!);
          p.hand = p.hand.filter((_, j) => !drop.includes(j));
          this.log(i, '弃掉 ' + excess + ' 张手牌');
        }
        this.log(i, '结束回合');
      }
      this.round++;
    }
  }
  plan(i: Seat, opts: Option[], startedWithPair?: boolean) {
    return chooseMove(this, i, opts, startedWithPair);
  }
}
