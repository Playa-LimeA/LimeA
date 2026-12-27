import { buildsFor, ids } from './catalog.ts';
import type { DeckContent } from './decks.ts';
import {
  Duel,
  targetPool,
  type Card,
  type Fighter,
  type Seat,
  type Event,
  type Hero,
} from './engine.ts';
import { duelists } from './roster.ts';
import { onlinePartners } from './qwen.ts';
import { litElements } from './element.ts';

export type Duelist = Hero;
export const opponent = (hero: Duelist): Duelist => (hero === 'DeepSeek' ? 'GLM' : 'DeepSeek');
export interface MatchSetup {
  hero: Duelist;
  rival?: Duelist;
  deck: number;
  custom?: DeckContent;
  rivalDeck: number;
  lead: Seat;
  seed: number;
}
function preset(hero: Duelist, index: number) {
  const build = buildsFor(hero)[index];
  if (!Number.isInteger(index) || !build) throw Error('无效的预组');
  return ids(build);
}

// Take a copy at the event boundary. Never give the renderer a live fighter or an ordered draw pile.
function board(p: Fighter) {
  return {
    hero: p.id,
    ember: p.ember,
    fireUsed: p.fireUsed,
    quota: p.marks.额度 ?? 0,
    actions: p.actions,
    elements: litElements(p),
    partners: onlinePartners(p).length,
    partnerFetched: !!p.marks.通义生态,
    due: p.marks.待还算力 ?? 0,
    hp: p.hp,
    stock: p.stock,
    ap: p.ap,
    bonus: p.bonus,
    cool: p.cool,
    debt: p.debt,
    cache: p.cache,
    penalty: p.penalty,
    tax: p.tax,
    discount: p.discount,
    copy: p.copy,
    basic: p.basic,
    guarded: p.guarded,
    handSize: p.hand.length,
    remaining: p.pile.length,
    zone: p.zone.map((unit) => ({ ...unit, card: { ...unit.card } })),
    discard: p.bin.map((card) => ({ ...card })),
  };
}

function snapshot(game: Duel, serial: number, previousPlay?: Card) {
  const s = game.state;
  const input = !!s.items && s.seat === 0;
  const privatePrompt = !!s.items && !input;
  const event: Omit<Event, 'best'> = privatePrompt
    ? { stage: s.stage, seat: 1, title: '对方正在行动' }
    : {
        seat: s.seat,
        stage: s.stage,
        title: s.title,
        ...(s.info && { info: s.info }),
        ...(s.device && { device: s.device }),
        ...(s.delta !== undefined && { delta: s.delta }),
        ...(s.source && { source: s.source }),
        ...(s.card && { card: { ...s.card } }),
        ...(s.items && {
          items: s.items.map((o) => ({ ...o, ...(o.card && { card: { ...o.card } }) })),
          min: s.min ?? 1,
          max: s.max ?? 1,
        }),
      };
  // Keep the public play only through consecutive player decisions on the CPU turn.
  let opponentCard: Card | undefined;
  if (game.active === 1) {
    if (event.stage === 'action' && event.seat === 1) opponentCard = event.card;
    else if (previousPlay && input && (event.stage === 'choice' || event.stage === 'response'))
      opponentCard = { ...previousPlay };
  }
  return {
    serial,
    opponentCard,
    input,
    event,
    active: game.active,
    lead: game.lead,
    round: game.round,
    limit: game.limit,
    sides: [board(game.player), board(game.cpu)] as const,
    hand: game.player.hand.map((c) => ({ ...c, price: game.price(game.player, c) })),
    logs: game.logs.slice(0, 90).map((entry) => ({ ...entry })),
  };
}
export type Frame = ReturnType<typeof snapshot>;
export type Side = Frame['sides'][number];

export function dragPlan(frame: Frame, uid: string) {
  if (!frame.input || frame.active !== 0 || frame.event.stage !== 'main') return;
  const items = frame.event.items!;
  const index = items.findIndex((o) => o.card?.uid === uid);
  const option = items[index];
  if (!option?.card || option.reason) return;
  const [p, enemy] = frame.sides;
  const { list, face, install, aimed } = targetPool(
    { id: p.hero, zone: p.zone },
    enemy,
    option.card,
  );
  const targets = list.map((d) => d.card.uid);
  if (face) targets.push('hero');
  if (install && !list.length) targets.push('slot-' + p.zone.length);
  if (!install && !aimed) targets.push('field');
  return { index, targets, install, aimed, needsPick: list.length > 0 };
}

// One frame per visible game event. An input belongs to exactly one frame of one match.
// Timers, animation completion and manual skips can race. Only the first can advance.
export class LocalMatch {
  readonly #game: Duel;
  #frame: Frame;
  constructor({ hero, rival = opponent(hero), deck, custom, rivalDeck, lead, seed }: MatchSetup) {
    if (
      !duelists.includes(hero) ||
      !duelists.includes(rival) ||
      hero === rival ||
      (custom && custom.hero !== hero) ||
      (lead !== 0 && lead !== 1) ||
      !Number.isSafeInteger(seed)
    )
      throw Error('无效的对局配置');
    this.#game = new Duel(hero, lead, seed, rival, undefined, 'extra', [
      custom ? [...custom.cards] : preset(hero, deck),
      preset(rival, rivalDeck),
    ]);
    this.#frame = snapshot(this.#game, 0);
  }
  get frame() {
    return this.#frame;
  }
  drop(frame: Frame, uid: string, target: string) {
    if (frame !== this.#frame) return this.#frame;
    const plan = dragPlan(frame, uid);
    if (!plan?.targets.includes(target)) return frame;
    const next = this.step(frame, [plan.index]);
    // Consume only the exact target prompt. Cache payment, responses and other
    // decisions still belong to the player.
    if (
      plan.needsPick &&
      next.serial === frame.serial + 1 &&
      next.input &&
      next.event.stage === 'choice'
    ) {
      const pick = next.event.items?.findIndex((o) => o.target === target) ?? -1;
      if (pick >= 0) return this.step(next, [pick]);
    }
    return next;
  }
  step(frame: Frame, picks?: number[]) {
    if (frame !== this.#frame || frame.event.stage === 'result') return this.#frame;
    if (frame.input !== (picks !== undefined)) throw Error('当前阶段不能执行此操作');
    this.#game.advance(picks ?? this.#game.state.best ?? []);
    this.#frame = snapshot(this.#game, frame.serial + 1, frame.opponentCard);
    return this.#frame;
  }
}
