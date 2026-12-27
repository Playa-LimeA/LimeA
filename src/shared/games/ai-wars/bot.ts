import { deployment, onlinePartners } from './qwen.ts';
import { playsVerification, verificationMove } from './verification-bot.ts';
import { specs, estimate } from './catalog.ts';
import {
  Duel,
  Fighter,
  HERO,
  protectedHero,
  isDevice,
  type Card,
  type Device,
  type Seat,
  type Option,
} from './engine.ts';

const online = (p: Fighter, id: string) => p.zone.find((d) => !d.offline && d.card.id === id);

const listening = (d: Device) => d.card.id === 'Qwen-21' && d.hp > 0 && !d.offline;

export function doubleWatch(q: Fighter) {
  return q.id === 'Qwen' && q.zone.filter(listening).length >= 2;
}

// Prefer a clean kill. For a shutdown, leave the damaged copy for a cheap follow-up.
export function listenerTarget(g: Duel, p: Fighter, q: Fighter, card?: Card) {
  if (p.actions >= 2 || !doubleWatch(q)) return;
  const pair = q.zone.filter(listening).sort((a, b) => b.hp - a.hp);
  if (card?.id === 'Neutral-18' || card?.id === 'Claude-37') return pair[0];
  const hit = card?.id === 'Neutral-34' ? 3 : g.predict(p, q, card);
  return pair.find((d) => d.hp <= hit) ?? pair.at(-1);
}

// Unknown cards have a public count only. They cannot supply a response or a combo.
const unknown = (length: number): Card[] =>
  Array.from({ length }, (_, k) => ({
    id: '?',
    uid: '?' + k,
    owner: 'Neutral',
    kind: '应对',
    title: '',
    cost: 0,
    effect: '',
    detail: '',
    relay: false,
  }));

function publicCopy(p: Fighter, own: boolean) {
  return Object.assign(
    new Fighter(p.id, []),
    structuredClone({
      ...p,
      list: undefined,
      hand: own ? p.hand : unknown(p.hand.length),
      pile: unknown(p.pile.length),
    }),
  );
}

// Resolve one legal play on isolated public state. This uses the real target choice,
// copy, splash, mitigation and response order, without playing the rest of the turn.
function previewWatch(g: Duel, i: Seat, play: Card | 'skill') {
  const sim: Duel = Object.create(Duel.prototype);
  sim.active = i;
  sim.round = g.round;
  sim.winner = null;
  sim.actors = [publicCopy(g.player, i === 0), publicCopy(g.cpu, i === 1)];
  sim.logs = [];
  sim.random = () => 0.5;
  const actor = sim.actors[i];
  const move = sim.doMove(
    i,
    play === 'skill'
      ? { action: 'skill', label: HERO(actor.id).power }
      : { card: actor.hand[g.actors[i].hand.indexOf(play)]!, label: play.title },
  );
  let next = move.next();
  while (next.done === false) next = move.next(next.value.best ?? []);
  return {
    sim,
    winner: sim.winner,
    remaining: sim.actors[i === 0 ? 1 : 0].zone.filter(listening).length,
    hp: actor.hp,
  };
}

// The free second play can trigger damage or a tax before the third card.
// Only value follow-ups that still work after all public listeners resolve.
function geminiCombo(g: Duel, i: Seat) {
  const p = g.actors[i];
  const { sim, winner, hp } = previewWatch(g, i, 'skill');
  if (winner !== null || sim.finishTurn) return 0;
  const next = sim.actors[i];
  const third = next.hand.filter((c) => c.id !== 'Bonus-01' && !sim.reason(next, c));
  if (!third.length) return 0;
  const payoff = third.some((c) => ['Gemini-31', 'Gemini-40', 'Gemini-41'].includes(c.id));
  const score = payoff ? 115 : third.length === 1 ? 80 : 46;
  return score - Math.max(0, p.hp - hp) * 16;
}

// Estimate only public effects. A blind reply is never assumed, and a rival's
// hand is used for its size only (压力测试). Re-evaluate after every resolution.
export function chooseMove(
  g: Duel,
  i: Seat,
  opts: Option[],
  startedWithPair = doubleWatch(g.actors[i === 0 ? 1 : 0]),
): number {
  const p = g.actors[i],
    q = g.actors[i === 0 ? 1 : 0];
  if (playsVerification(p, q)) {
    const move = verificationMove(g, p, q, opts);
    if (move !== undefined) return move;
  }
  const coin = opts.findIndex((o) => o.card?.id === 'Bonus-01' && !o.reason);
  if (coin < 0) return rankTurn(g, i, opts, startedWithPair).best;
  // Compare the best action now with the best follow-up after a successful
  // coin. Do not advance the real duel, inspect hidden cards or consume RNG.
  const card = opts[coin]!.card!;
  const current = rankTurn(g, i, opts, startedWithPair);
  if (current.top >= 200) return current.best;
  const task = online(p, 'GLM-09');
  const finishTask = task?.progress === 4 && !p.technique;
  const listener = p.actions === 1 && online(q, 'Qwen-21');
  if (listener && !(finishTask && q.hp <= 7)) return current.best;
  if (listener && startedWithPair && previewWatch(g, i, card).winner !== i) return current.best;
  if (finishTask) return coin;
  const cost = g.price(p, card);
  // A taxed coin can clear the tax but should never be spent just to hold
  // bonus AP. Mirrors the optional cache payment in Duel.doMove.
  const useCache =
    p.tax + p.penalty - p.discount > cost &&
    (p.energy <= cost ||
      !p.hand.some((c) => c.id === 'DeepSeek-12') ||
      p.cache > 2 ||
      p.energy === 3);
  // Keep HP and board as own properties for the follow-up listener preview.
  const next = Object.assign(new Fighter(p.id, []), p);
  next.hand = p.hand.filter((c) => c !== card);
  next.pay(cost + Number(p.tax + p.penalty - p.discount > cost && !useCache));
  next.bonus++;
  next.actions++;
  next.tax = Number(p.actions === 1 && !!online(q, 'Claude-21'));
  next.penalty = next.discount = 0;
  next.technique = true;
  if (useCache) {
    next.cache--;
    next.cacheUsed = true;
  }
  const preview: Duel = Object.create(g);
  preview.actors = i === 0 ? [next, q] : [q, next];
  const after = opts.map((o, j) => {
    if (j === coin) return { ...o, reason: '已使用' };
    if (o.card) return { ...o, reason: preview.reason(next, o.card) };
    if (o.action === 'basic' && !p.basic && next.energy >= 1) return { ...o, reason: '' };
    if (o.action === 'skill') return { ...o, reason: preview.skillReason(next) };
    return o;
  });
  const plan = rankTurn(preview, i, after, startedWithPair);
  const follow = after[plan.best]!;
  if (plan.top >= 200) return coin;
  const advances = !!task && !p.technique;
  const third = p.id === 'Gemini' && p.actions === 2;
  if ((third || advances) && cost === 0 && current.top < 65) return coin;
  // The coin can pay for the third card even when the intervening skill is free.
  const spends = follow.card
    ? preview.price(next, follow.card) > 0
    : follow.action === 'skill' &&
      (HERO(p.id).fee > 0 ||
        (p.id === 'Gemini' &&
          after.some((o) => o.card && !o.reason && preview.price(next, o.card) > p.energy)));
  if (!spends || plan.top <= current.top || plan.top < 30) return current.best;
  // Save the one-shot resource for high-value tempo or a real late turn.
  if (plan.top >= 55 || g.round >= 4 || p.hp <= 6 || q.hp <= 6) return coin;
  return current.best;
}

function rankTurn(g: Duel, i: Seat, opts: Option[], startedWithPair: boolean) {
  const p = g.actors[i],
    q = g.actors[i === 0 ? 1 : 0];
  const has = (id: string) => p.hand.some((c) => c.id === id);
  const canSkill = opts.some((o) => o.action === 'skill' && !o.reason);
  const attacks = p.hand.filter((c) => c.kind === '攻击');
  const partners = onlinePartners(p),
    guard = protectedHero(q);
  const sentry = online(q, 'Qwen-21'),
    listener = p.actions === 1 && sentry;
  const watching = startedWithPair && p.actions < 2 ? q.zone.filter(listening).length : 0;
  const shield = q.zone.filter((d) => d.guard && !d.offline).reduce((sum, d) => sum + d.hp, 0);
  const hp = q.hp + Number(!q.hurtThisTurn && !!online(q, 'Neutral-19'));
  const energy = p.energy,
    task = online(p, 'GLM-09');
  const first = p.actions === 0;
  const glm = p.id === 'GLM',
    burst = has('GLM-11') || has('GLM-05');
  const fire = p.id === 'GPT' && q.ember && !p.fireUsed && !guard;
  const bonus = Number(!!fire) + Number(!p.attacked && !!online(p, 'Neutral-17'));
  const dmg: Record<string, number> = {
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
  };
  const skillHit =
    p.id === 'GPT' || p.id === 'Claude' ? 2 : p.id === 'Qwen' ? 2 * partners.length : 0;
  // Competing devices all check the same pool of ordinary AP. Reserve only
  // the thresholds that would actually pay out if this turn ended now.
  const taskBuild = glm && p.list?.includes('GLM-34');
  const stockNeeded =
    glm &&
    !(taskBuild && (task || has('GLM-09') || has('GLM-34')) && p.stock < 4) &&
    p.cool === 0 &&
    !p.ulted &&
    p.stock < 6 &&
    p.hp > 4 &&
    hp > 4
      ? Math.max(1, 6 - p.stock - Number(!!online(p, 'GLM-10')))
      : 0;
  const autoTwo = !!online(p, 'GPT-22'),
    verify = !!(task && online(p, 'GLM-13'));
  const autoOne = p.zone.some(
    (d) =>
      !d.offline &&
      /闲时\s*1/.test(d.card.effect) &&
      (!d.card.effect.includes('【独占】') || p.zone.length === 1),
  );
  const saveCache = !!online(p, 'DeepSeek-10') && p.cache < 4;
  const hold = (cost: number) => {
    const after = Math.min(p.ap, p.energy - cost);
    let penalty = 0;
    if (p.ap > 0 && after < 1) penalty += (autoOne ? 24 : 0) + (saveCache ? 19 : 0);
    if (p.ap >= 2 && after < 2) penalty += (autoTwo ? 32 : 0) + (verify ? 35 : 0);
    if (after < Math.min(stockNeeded, p.ap)) penalty += burst ? 94 : 62;
    return penalty;
  };
  let best = opts.findIndex((o) => o.action === 'end' && !o.reason),
    top = 0;
  if (best < 0) best = opts.findIndex((o) => !o.reason);
  if ((autoTwo && p.ap >= 2 && hp <= 2) || (verify && task!.progress === 4 && p.ap >= 2 && hp <= 7))
    return { best, top: 250 };
  for (const [j, op] of opts.entries()) {
    if (op.reason || op.action === 'end' || op.card?.id === 'Bonus-01') continue;
    const c = op.card;
    let score = 0;
    if (op.action === 'skill') {
      switch (p.id) {
        case 'DeepSeek':
          score = p.hp <= 7 ? 126 : p.hp <= 17 || (p.debt && p.hp < 20) ? 88 : p.hp < 20 ? 33 : 0;
          break;
        case 'GLM':
          // 复算预组已在主决策中判断这次开大能否多打出伤害。
          if (playsVerification(p, q)) continue;
          score =
            attacks.length && (burst || attacks.length >= 2 || p.hp <= 7 || hp <= 6) ? 130 : 0;
          break;
        case 'GPT':
          score = q.ember <= 1 ? 89 : 50;
          break;
        case 'Claude':
          // Keep pressure on when a tax denies a deployment or a combo.
          score = 82;
          break;
        case 'Gemini':
          score = geminiCombo(g, i);
          break;
        case 'Qwen':
          score = partners.length >= 2 ? 90 : partners.some((d) => d.hp < d.max) ? 72 : 39;
          break;
      }
      if (skillHit >= hp) score = 220;
    } else if (op.action === 'basic') {
      score =
        !guard && hp === 1
          ? 221
          : q.zone.some((d) => d.hp === 1 && d.guard && !d.offline)
            ? 91
            : (p.id === 'Claude' ? 23 : 6) - hold(1);
    } else if (c) {
      const id = c.id,
        cost = g.price(p, c);
      const attack = c.kind === '攻击';
      const hit = attack
        ? (dmg[id] ?? estimate(specs[id]?.damage, p, q) ?? 0) * (p.copy ? 2 : 1) + bonus
        : 0;
      if (isDevice(c)) {
        const { same: old, full } = deployment(p, c);
        if (old && (old.countdown || old.progress || (old.hp > 1 && old.left !== 1))) continue;
        score =
          (
            {
              'DeepSeek-10': p.cache >= 4 ? 2 : has('DeepSeek-12') ? 76 : 55,
              'DeepSeek-11': p.bin.some((t) => t.kind === '技巧' && t.cost === 1) ? 48 : 29,
              'DeepSeek-13': 76,
              'DeepSeek-14': q.stock >= 4 || p.hp < 10 ? 104 : 69,
              'GLM-09': 93,
              'GLM-10': p.stock < 5 ? 74 : 9,
              'GLM-13': task ? 72 : has('GLM-09') ? 40 : 12,
              'GPT-22': g.round < 5 ? 77 : 58,
              'Claude-21': q.id === 'Gemini' || q.id === 'GLM' ? 34 : 14,
              'Qwen-21': 98,
              'Qwen-22': partners.some((d) => d.hp < d.max) ? 105 : 84,
              'Neutral-17': attacks.length ? 62 : 34,
              'Neutral-19': p.hp < 9 ? 71 : 46,
            } as Record<string, number>
          )[id] ??
          estimate(specs[id]?.score, p, q) ??
          25;
        if (old) score = old.guard && old.hp === 1 ? 59 : 15;
        else if (full) score -= 54;
        if (glm && p.ulted && attacks.length) continue;
      } else {
        score = estimate(specs[id]?.score, p, q) ?? (attack ? 46 : 36);
        switch (id) {
          case 'DeepSeek-02':
            score = p.hp === 19 ? 94 : p.hp < 19 ? 55 : 0;
            break;
          case 'DeepSeek-03':
            score = 44;
            break;
          case 'DeepSeek-04':
            score = p.hp < 7 || (!has('DeepSeek-05') && !has('Neutral-12')) ? 25 : 0;
            break;
          case 'DeepSeek-05':
            score = p.stock >= 5 ? 80 : p.stock >= 3 ? 54 : 0;
            break;
          case 'DeepSeek-08':
            score = p.healed ? 85 : p.cool && !has('DeepSeek-02') ? 18 : 0;
            break;
          case 'DeepSeek-09':
            score =
              p.hp >= 18 && canSkill && energy >= cost + 2
                ? 98
                : p.hp >= 12
                  ? 64
                  : p.hp > 6 && hp <= 8
                    ? 33
                    : 0;
            break;
          case 'DeepSeek-12':
            score = p.cache >= 2 ? 77 : saveCache ? 0 : 22;
            break;
          case 'GLM-01':
          case 'GLM-02':
          case 'Neutral-07':
            score = glm
              ? !burst || !has('GLM-03')
                ? 60
                : 28
              : cost === 0
                ? 88
                : p.hand.length <= 5
                  ? 39
                  : 18;
            break;
          case 'GLM-03':
            score =
              !p.copy &&
              attacks.some(
                (a) =>
                  a.cost <= energy - cost &&
                  (dmg[a.id] ?? estimate(specs[a.id]?.damage, p, q) ?? 0) >= 3,
              )
                ? 95
                : 0;
            break;
          case 'GLM-04':
            score = first ? 88 : 54;
            break;
          case 'GLM-05':
            score = p.actions >= 2 || p.ulted || p.cool ? 49 : 0;
            break;
          case 'GLM-07':
            score = q.guarded ? 75 : 11;
            break;
          case 'GLM-08':
            score =
              !p.ulted && (p.cool > 0 || (task && task.progress >= 3)) && p.stock < 5 ? 47 : 0;
            break;
          case 'GLM-11':
            score = p.ulted ? 93 : p.hp < 6 ? 44 : 0;
            break;
          case 'GLM-12':
            score = first && p.stock < 6 && !p.ulted ? 80 : 34;
            break;
          case 'GPT-21':
            score = q.ember ? 70 : 64;
            break;
          case 'Claude-22':
            score = attacks.length || p.hand.length > 6 ? 3 : 24;
            break;
          case 'Gemini-21':
            score = first ? 95 : 27;
            break;
          case 'Gemini-22':
            score = q.guarded ? 86 : attacks.length > 1 ? 22 : 36;
            break;
          case 'Qwen-23':
            score = partners.some((d) => !d.guard || d.hp === 1)
              ? 81
              : partners.some((d) => d.hp < d.max)
                ? 34
                : 0;
            break;
          case 'Neutral-01':
            score = 46;
            break;
          case 'Neutral-03':
            score = q.hit ? 63 : 48;
            break;
          case 'Neutral-04':
            score = dmg[id] === 3 ? 72 : 19;
            break;
          case 'Neutral-18':
            score =
              guard && energy > cost
                ? 100
                : guard
                  ? 68
                  : q.zone.some((d) => !d.offline && (d.progress >= 3 || d.countdown === 1))
                    ? 90
                    : 22;
            break;
        }
      }
      if (attack && p.copy) score = 100 + hit;
      if (attack && p.id === 'Claude' && hit > 1) score += 14;
      if (id === 'Claude-33' && !q.penalty && canSkill && p.energy >= 4) score = 2;
      if (id === 'Claude-31' && first && energy >= 3) score = 98;
      if (id === 'Qwen-40' && !p.deployed && energy >= 2) score = 0;
      if (p.id === 'Claude' && id === 'Neutral-07' && p.hand.length > 6) score = 3;
      if (attack && guard && q.zone.some((d) => d.guard && !d.offline && d.hp <= hit) && score > 0)
        score += listener && !watching ? 69 : 20;
      if (c.kind === '技巧' && task && !p.technique && score > 0)
        score += task.progress >= 3 ? 52 : 21;
      if (p.id === 'Gemini' && p.actions === 2 && score > 0) score += 13;
      if (!p.ulted)
        score -= hold(first && (id === 'GLM-12' || id === 'GLM-04') ? Math.max(0, cost - 1) : cost);
      if (guard) {
        if (id === 'GLM-03' && energy >= cost + 3 && attacks.length >= 2) score = 0;
        if (attack && hit >= shield && hit <= 4 && cost <= 3 && score > 0) score += 30;
        if (attack && hit >= shield && id === 'GLM-04') score = 95;
        if (glm && p.ulted && attack && hit >= shield && hit <= 4 && cost <= 3) score = 170 - cost;
        if (glm && p.ulted && attack && hit < shield && hit >= 2) score = 150 - cost;
        if (glm && id === 'GLM-09') score = 105;
        if (glm && id === 'GLM-13' && task) score = 70;
      }
      if (glm && p.ulted && id === 'GLM-03' && score > 0 && !guard) score = 152;
      if (glm && guard && p.ulted && id === 'Neutral-18') score = 188;
      if (glm && p.ulted && id === 'GLM-11') score = guard ? 42 : 141;
      // A live listener checks only after the whole second card. Disable it,
      // remove it, finish the duel or decline to expose the hero.
      if (listener && !watching && id !== 'Neutral-18' && hit < listener.hp) {
        if (p.hp <= 2 + Number(id === 'DeepSeek-09') * 2 && id !== 'DeepSeek-02') score = -1;
        else score -= 16;
      }
      if (
        (!guard && hit >= hp) ||
        (task?.progress === 4 && !p.technique && c.kind === '技巧' && hp <= 7)
      )
        score = 210 - cost;
    }
    if (watching && op.action === 'basic' && q.zone.some((d) => listening(d) && d.hp === 1))
      score += 65;
    if (watching && c) {
      const result = previewWatch(g, i, c);
      if (result.winner === i) score = 220;
      else if (result.winner !== null) continue;
      else {
        // Clearing one copy still leaves a separate two-point hit on card two.
        score += 35 * (watching - result.remaining);
        if (listener) score -= 16 * Math.min(2 * result.remaining, Math.max(0, p.hp - result.hp));
      }
    }
    if (score > top) {
      best = j;
      top = score;
    }
  }
  return { best, top };
}
