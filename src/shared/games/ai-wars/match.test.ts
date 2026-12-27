import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { buildsFor, builds, ids, validateList } from './catalog.ts';
import {
  Duel,
  book,
  isDevice,
  makeDevice,
  bonusId,
  other,
  targetPool,
  type Seat,
} from './engine.ts';
import { LocalMatch, dragPlan, opponent, type MatchSetup } from './match.ts';
import { duelists } from './roster.ts';
import { keywordNotes } from './keywords.ts';
import { legacyRelease, legacyRanges } from './motion-v1.ts';
import { rangesFor } from './motion.ts';
import { duelRelease, motionRanges } from './motion-release.ts';

const setup: MatchSetup = { hero: 'DeepSeek', deck: 0, rivalDeck: 0, lead: 0, seed: 511 };
test('GPT 左右席分别使用向右与向左的原片，旧版包只为已有角色提供演出', () => {
  assert.deepEqual(rangesFor(duelRelease, 'GPT', 0)?.skill, motionRanges.GPT.leftSkill);
  assert.deepEqual(rangesFor(duelRelease, 'GPT', 1)?.skill, motionRanges.GPT.skill);
  assert.notDeepEqual(motionRanges.GPT.leftSkill, motionRanges.GPT.skill);
  for (const hero of duelists) {
    assert.equal(rangesFor(undefined, hero, 0), undefined);
    assert.ok(rangesFor(duelRelease, hero, 1));
    assert.equal(!!rangesFor(legacyRelease, hero, 0), hero === 'DeepSeek' || hero === 'GLM');
  }
});
const assets = new URL('../../../ui/default/assets/game-center/ai-wars/duel/', import.meta.url);
test('每张卡按牌面顺序解释所有关键词，保留数字、合并重复项且不显示空便签', () => {
  for (const card of Object.values(book)) {
    const printed = Array.from(card.effect.matchAll(/【(.*?)】/gu), (match) => match[1]);
    const notes = keywordNotes(card.effect);
    assert.deepEqual(
      notes.map((note) => note.label),
      [...new Set(printed)],
      card.title,
    );
    for (const note of notes) assert.ok(note.text.length > 0, note.label);
  }
  const notes = keywordNotes(book['Qwen-21']!.effect);
  assert.deepEqual(
    notes.map((note) => note.label),
    ['护主', '监听 2'],
  );
  assert.match(notes[0]!.text, /普攻和攻击牌/);
  assert.match(notes[1]!.text, /第 2 张主动牌结算后/);
  assert.match(notes[1]!.text, /「老吴！」算第 2 张/);
  assert.deepEqual(keywordNotes('【护主】再获得【护主】。'), [notes[0]]);
  assert.deepEqual(keywordNotes('【未收录】'), []);
  assert.match(keywordNotes('【闲时 1】')[0]!.text, /1 点普通算力/);
  assert.match(keywordNotes('【闲时 2】')[0]!.text, /2 点普通算力/);
});

test('234 张构筑牌和 30 套预组均可解析，含后手牌的卡面与运行图标齐全', () => {
  assert.equal(builds.length, 30);
  assert.equal(Object.keys(book).length, 235);
  for (const b of builds) assert.equal(validateList(b.hero, ids(b), book), '', b.name);
  for (const c of Object.values(book)) {
    assert.ok(existsSync(new URL(c.id + '.webp', assets)), c.title);
    if (isDevice({ ...c, uid: 'test' }))
      assert.ok(existsSync(new URL(c.id + '-unit.webp', assets)), c.title);
  }
});

test('六人各有五套牌与技能图标，两个版本的媒体目录分别覆盖完整文件', () => {
  assert.deepEqual(Object.keys(motionRanges).sort(), [...duelists].sort());
  assert.deepEqual(Object.keys(legacyRanges), ['DeepSeek', 'GLM']);
  for (const hero of duelists) {
    assert.equal(buildsFor(hero).length, 5);
    assert.ok(existsSync(new URL('logo-' + hero.toLowerCase() + '.svg', assets)));
    assert.throws(() => new LocalMatch({ ...setup, hero, rival: hero }));
  }
  const releases: [
    { bytes: number },
    Record<string, Record<string, { offset: number; length: number }>>,
  ][] = [
    [legacyRelease, legacyRanges],
    [duelRelease, motionRanges],
  ];
  for (const [version, ranges] of releases) {
    let offset = 0;
    for (const entry of Object.values(ranges)) {
      for (const range of Object.values(entry)) {
        assert.equal(range.offset, offset);
        assert.ok(range.length > 0);
        offset += range.length;
      }
    }
    assert.equal(offset, version.bytes);
  }
});

test('对方公开出牌在我方选择和连续应对时保留，结算、电脑决策和普攻不带牌面', () => {
  for (const seed of [5, 9, 3]) {
    const m = new LocalMatch({ ...setup, hero: 'Qwen', rival: 'DeepSeek', lead: 1, seed });
    const turn = m.step(m.frame, []);
    const thinking = m.step(turn);
    assert.equal(thinking.event.items, undefined);
    assert.equal(thinking.opponentCard, undefined);
    const play = m.step(thinking);
    if (seed === 3) {
      assert.equal(play.event.title, '普通攻击');
      assert.equal(play.opponentCard, undefined);
      continue;
    }
    assert.equal(play.opponentCard?.id, 'DeepSeek-03');
    const choice = m.step(play);
    assert.equal(choice.event.stage, 'choice');
    assert.equal(choice.input, true);
    assert.equal(choice.active, 1);
    assert.deepEqual(choice.opponentCard, play.event.card);
    assert.notEqual(choice.opponentCard, play.event.card);
    let next = m.step(choice, [seed === 5 ? 0 : 1]);
    if (seed === 9) {
      assert.equal(next.event.stage, 'response');
      assert.deepEqual(next.opponentCard, play.event.card);
      assert.equal(next.event.items?.[1]?.label, '防火墙');
      next = m.step(next, [1]);
      assert.equal(next.event.title, '防火墙');
    } else assert.equal(next.event.stage, 'effect');
    assert.equal(next.opponentCard, undefined);
    assert.equal(next.sides[0].hp, seed === 5 ? 19 : 20);
    assert.equal(m.step(next).opponentCard, undefined);
  }
});

test('双方各从四张手牌中选换，后手在先手行动前已拿到一张补牌和临时算力', () => {
  for (const lead of [0, 1] as const) {
    const m = new LocalMatch({ ...setup, lead });
    const opening = m.frame;
    assert.equal(opening.hand.length, 4);
    assert.equal(opening.sides[1].handSize, 4);
    assert.ok(!('hand' in opening.sides[1]));
    const first = m.step(opening, [0, 2]);
    assert.equal(first.active, lead);
    assert.equal(first.hand[1]?.uid, opening.hand[1]?.uid);
    assert.ok(
      !first.hand.some((c) => [opening.hand[0]?.uid, opening.hand[2]?.uid].includes(c.uid)),
    );
    assert.equal(first.hand.filter((c) => c.id === bonusId).length, lead);
    assert.equal(first.sides[lead].handSize, 5);
    assert.equal(first.sides[other(lead)].handSize, 6);
    assert.deepEqual(
      first.sides.map((side) => side.remaining),
      [25, 25],
    );
    assert.equal(first.sides[lead].ap, 1);
    if (lead === 0) {
      const main = m.step(first);
      const second = m.step(main, [main.event.items!.findIndex((o) => o.action === 'end')]);
      assert.equal(second.sides[1].handSize, 7);
      assert.equal(second.sides[1].remaining, 24);
      assert.equal(m.step(second).event.items, undefined);
    }
  }
});

test('从 1 到 5 算力双方每回合都只摸一张，起手补偿只发一次', () => {
  for (const lead of [0, 1] as const) {
    for (const mode of ['base', 'coin', 'extra'] as const) {
      const g = new Duel('DeepSeek', lead, 123, 'GLM', undefined, mode);
      const remaining: [number, number] = [g.player.pile.length, g.cpu.pile.length];
      const second = other(lead);
      if (mode === 'extra') remaining[second]--;
      g.advance([]);
      assert.equal(g.actors[second].hand.length, mode === 'extra' ? 6 : mode === 'coin' ? 5 : 4);
      const turns: [number, number] = [0, 0];
      // Pass without playing cards so no abilities or equipment add draws.
      for (let step = 0; step < 200; step++) {
        const { stage, seat, items, best } = g.state;
        if (stage === 'turn') {
          turns[seat]++;
          remaining[seat]--;
          assert.equal(g.actors[seat].pile.length, remaining[seat]);
          assert.equal(g.logs[0]!.msg, '回合开始 · ' + g.limit + ' 算力 · 摸 1 张');
          if (turns.every((n) => n === 10)) break;
        }
        g.advance(stage === 'main' ? [items!.findIndex((o) => o.action === 'end')] : best);
      }
      assert.deepEqual(turns, [10, 10]);
      assert.equal(g.limit, 5);
    }
  }
});

test('主动过牌仍按卡面数量结算', () => {
  const g = new Duel(
    'DeepSeek',
    0,
    154,
    'GLM',
    ({ player, cpu }) => {
      cpu.hand = []; // Isolate the draw effect from the opponent's counter cards.
      player.hand = [{ ...book['DeepSeek-37']!, uid: 'pay-to-draw' }];
    },
    'extra',
  );
  g.advance([]);
  g.advance();
  const before = g.player.pile.length;
  g.advance([g.state.items!.findIndex((o) => o.card?.id === 'DeepSeek-37')]);
  for (let step = 0; step < 10 && g.state.stage !== 'main'; step++) g.advance(g.state.best);
  assert.equal(g.player.hp, 19);
  assert.equal(g.player.pile.length, before - 2);
  assert.equal(g.player.hand.length, 2);
});

test('六位角色均能用纯专属或纯通用牌组开局，任意比例的草稿也不能超过 30 张', () => {
  for (const hero of duelists) {
    for (const owner of [hero, 'Neutral']) {
      const pool = Object.keys(book).filter((id) => id !== bonusId && book[id]!.owner === owner);
      const cards = pool.slice(0, 15).flatMap((id) => [id, id]);
      const custom = { hero, name: '自由构筑', cards };
      const match = new LocalMatch({ ...setup, hero, custom });
      assert.equal(match.frame.hand.length, 4);
      assert.ok(match.frame.hand.every((card) => card.owner === owner));
      assert.equal(validateList(hero, cards.slice(0, 29), book, true), '');
      assert.ok(validateList(hero, [...cards, pool[15]!], book, true));
      assert.throws(
        () =>
          new LocalMatch({ ...setup, hero, custom: { ...custom, cards: [...cards, pool[15]!] } }),
      );
    }
  }
});

test('六位角色的自建卡表独立进入牌库，开局拒绝草稿、错职业、超编和临时算力', () => {
  for (const hero of duelists) {
    const cards = ids(buildsFor(hero)[2]!);
    const custom = { hero, name: '试组', cards };
    const own = new LocalMatch({ ...setup, hero, custom });
    const preset = new LocalMatch({ ...setup, hero, deck: 2 });
    assert.deepEqual(own.frame.hand, preset.frame.hand);
    const invalid = (list: string[]) =>
      new LocalMatch({ ...setup, hero, custom: { ...custom, cards: list } });
    assert.throws(() => invalid(cards.slice(1)));
    assert.throws(() => invalid([bonusId, ...cards.slice(1)]));
    assert.throws(() => invalid([...Array<string>(3).fill(cards[0]!), ...cards.slice(3)]));
    assert.throws(
      () => new LocalMatch({ ...setup, hero, custom: { ...custom, hero: opponent(hero) } }),
    );
    cards.length = 0;
    assert.deepEqual(own.step(own.frame, [1, 2]), preset.step(preset.frame, [1, 2]));
  }
});

test('拒绝无效预组、重复选择、越界、费用不足及跨局过期输入', () => {
  assert.throws(() => new LocalMatch({ ...setup, deck: 9 }));
  const m = new LocalMatch(setup),
    opening = m.frame;
  assert.throws(() => m.step(opening));
  for (const picks of [[-1], [4], [0, 0], [1.5], new Array<number>(1)])
    assert.throws(() => m.step(opening, picks));
  const first = m.step(opening, []);
  assert.throws(() => m.step(first, [0]));
  const main = m.step(first);
  assert.equal(m.step(first), main);
  assert.equal(m.step(new LocalMatch(setup).frame, []), main);
  const illegal = main.event.items!.findIndex((o) => o.reason);
  assert.ok(illegal >= 0);
  assert.throws(() => m.step(main, [illegal]));
  assert.equal(m.frame, main);
});

test('技能事件只结算一次，实际回复攒饭票，六点思考换临时算力', () => {
  for (const hero of ['DeepSeek', 'GLM'] as const) {
    const g = new Duel(
      hero,
      0,
      8,
      opponent(hero),
      (game) => {
        game.player.hp = 18;
        game.player.ap = 2;
        game.player.stock = hero === 'GLM' ? 6 : 0;
      },
      'extra',
    );
    g.advance([]);
    g.advance();
    const index = g.state.items!.findIndex((o) => o.action === 'skill');
    g.advance([index]);
    assert.equal(g.state.stage, 'skill');
    g.advance();
    assert.equal(g.player.cool, 2);
    if (hero === 'DeepSeek') {
      assert.equal(g.player.hp, 20);
      assert.equal(g.player.stock, 2);
    } else {
      assert.equal(g.player.stock, 0);
      assert.equal(g.player.bonus, 6);
      g.player.pay(1);
      assert.equal(g.player.ap, 2);
    }
  }
});

test('护主挡住本体，取消普攻不花费，断电恢复本体目标', () => {
  const g = new Duel('GLM', 0, 123, 'DeepSeek', (game) => {
    game.cpu.zone = [makeDevice({ ...book['DeepSeek-14']!, uid: 'bowl' })];
  });
  g.advance([]);
  g.advance();
  const basic = g.state.items!.findIndex((o) => o.action === 'basic');
  g.advance([basic]);
  assert.deepEqual(
    g.state.items!.map((o) => o.target),
    ['bowl', 'cancel'],
  );
  g.advance([1]);
  assert.equal(g.player.ap, 1);
  assert.equal(g.player.basic, false);
  g.cpu.zone[0]!.offline = true;
  g.advance([basic]);
  assert.equal(g.state.items![0]!.target, 'hero');
});

const verificationList = ids(buildsFor('GLM').find((b) => b.name === '我再验一遍')!);
const cards = (...keys: string[]) => keys.map((key, i) => ({ ...book[key]!, uid: key + '-' + i }));

test('拖牌只在有效目标松手时消耗一张，护主和过期输入不能越过选目标步骤', () => {
  const match = new LocalMatch({ ...setup, rival: 'Qwen', seed: 1, lead: 1 });
  let f = match.step(match.frame, []);
  assert.equal(dragPlan(f, f.hand[0]!.uid), undefined);
  while (!f.input) f = match.step(f);
  const uid = (id: string) => f.hand.find((c) => c.id === id)!.uid;
  const target = f.sides[1].zone[0]!.card.uid;
  const shot = uid('Neutral-01');
  assert.deepEqual(dragPlan(f, shot)?.targets, [target]);
  assert.deepEqual(dragPlan(f, uid('Neutral-18'))?.targets, [target]);
  assert.equal(match.drop(f, shot, 'hero'), f);
  assert.equal(match.drop(f, uid('DeepSeek-05'), target), f);
  const played = match.drop(f, shot, target);
  assert.equal(played.event.device, target);
  assert.equal(played.hand.length, f.hand.length - 1);
  assert.equal(played.sides[0].ap, f.sides[0].ap - 1);
  assert.equal(match.drop(f, shot, target), played);
});

test('设备部署和定向技巧只匹配可用目标，包括同名替换、在线伙伴和断电限制', () => {
  const [a, b, c] = cards('Qwen-31', 'Qwen-34', 'Neutral-17').map(makeDevice);
  assert.ok(a && b && c);
  const p = { id: 'DeepSeek' as const, zone: [a, b] },
    foe = { zone: [c] };
  const [lead, cut] = cards('Qwen-23', 'Neutral-18');
  b.offline = true;
  assert.deepEqual(targetPool(p, foe, lead).list, [a]);
  assert.deepEqual(targetPool(p, foe, cut).list, [c]);
  c.offline = true;
  assert.deepEqual(targetPool(p, foe, cut).list, []);
  assert.deepEqual(targetPool(p, foe, a.card).list, [a]);
  assert.deepEqual(targetPool(p, foe, c.card).list, []);
  p.zone.push(c);
  assert.deepEqual(targetPool(p, foe, cards('Neutral-19')[0]).list, p.zone);
  const qwen = { ...p, id: 'Qwen' as const };
  assert.deepEqual(targetPool(qwen, foe, a.card).list, []);
  assert.deepEqual(targetPool(qwen, foe, c.card).list, [c]);
  assert.deepEqual(targetPool(qwen, foe, cards('Neutral-19')[0]).list, []);
  const qoder = makeDevice(cards('Qwen-36')[0]!);
  qwen.zone.push(qoder);
  assert.deepEqual(targetPool(qwen, foe, qoder.card).list, [qoder]);
  assert.deepEqual(targetPool(qwen, foe, a.card).list, qwen.zone);
});

test('通义生态只在手上和场上都缺伙伴时补一次，先检索再正常摸牌', () => {
  const g = new Duel('Qwen', 0, 113, 'GLM');
  g.random = () => 0.999; // 保留换牌后的牌库顺序
  g.player.hand = [];
  g.player.pile = cards('Neutral-01', 'Qwen-21', 'Qwen-22');
  g.advance([]);
  assert.deepEqual(
    g.player.hand.map((c) => c.id),
    ['Qwen-21', 'Neutral-01'],
  );
  assert.equal(g.player.marks.通义生态, 1);
  g.player.hand = [];
  g.player.pile = cards('Neutral-01', 'Qwen-22');
  for (let step = 0; step < 30 && g.player.turn < 2; step++) {
    const s = g.state;
    g.advance(s.stage === 'main' ? [s.items!.findIndex((x) => x.action === 'end')] : s.best);
  }
  assert.equal(g.player.turn, 2);
  assert.deepEqual(
    g.player.hand.map((c) => c.id),
    ['Neutral-01'],
  );

  for (const mode of ['hand', 'offline', 'missing']) {
    const game = new Duel('Qwen', 0, 113, 'GLM');
    game.player.hand = mode === 'hand' ? cards('Qwen-31') : [];
    game.player.pile = mode === 'missing' ? cards('Neutral-01') : cards('Qwen-34', 'Neutral-01');
    if (mode === 'offline')
      game.player.zone = [{ ...makeDevice(cards('Qwen-21')[0]!), offline: true }];
    game.advance([]);
    assert.equal(game.player.marks.通义生态, undefined, mode);
    assert.equal(game.player.hand.length, mode === 'hand' ? 2 : 1);
  }
});

test('千问满槽时可取消或按格替换，允许同名产品且仍限每回合部署一次', () => {
  const g = new Duel(
    'Qwen',
    0,
    5,
    'GLM',
    ({ player, cpu }) => {
      player.zone = cards('Qwen-21', 'Qwen-31', 'Qwen-21', 'Qwen-34').map(makeDevice);
      player.hand = cards('Qwen-34', 'Qwen-38');
      player.ap = 5;
      cpu.hand = [];
    },
    'extra',
  );
  g.advance([]);
  g.advance();
  g.advance([0]);
  assert.deepEqual(
    g.state.items!.map((item) => item.target),
    ['Qwen-21-0', 'Qwen-31-1', 'Qwen-21-2', 'Qwen-34-3', 'cancel'],
  );
  assert.match(g.state.items![0]!.label, /第1格/);
  assert.match(g.state.items![2]!.label, /第3格/);
  g.advance([4]);
  assert.equal(g.player.ap, 5);
  assert.equal(g.player.deployed, false);
  g.advance([0]);
  g.advance([2]);
  for (let step = 0; step < 10 && g.state.stage !== 'main'; step++) g.advance(g.state.best);
  assert.deepEqual(
    g.player.zone.map((d) => d.card.uid),
    ['Qwen-21-0', 'Qwen-31-1', 'Qwen-34-0', 'Qwen-34-3'],
  );
  assert.equal(g.state.items![0]!.reason, '本回合已部署');
});

test('千问同名伙伴分别监听，奶茶雨消耗 3 费并按在线伙伴逐个修复和攻击', () => {
  const g = new Duel(
    'Qwen',
    0,
    7,
    'GLM',
    ({ player, cpu }) => {
      player.zone = cards('Qwen-21', 'Qwen-21', 'Qwen-34', 'Qwen-34').map(makeDevice);
      for (const unit of player.zone) unit.hp = 1;
      player.hand = [];
      player.ap = 3;
      cpu.hand = [];
    },
    'extra',
  );
  g.advance([]);
  g.advance();
  g.cpu.actions = 2;
  const listening = g.afterCard(1);
  while (!listening.next([]).done) {
    /* 结算两次监听 */
  }
  assert.equal(g.cpu.hp, 16);
  g.player.ap = 2;
  assert.equal(g.actions(0).find((op) => op.action === 'skill')!.reason, '算力不足');
  g.player.ap = 3;
  g.advance([g.state.items!.findIndex((item) => item.action === 'skill')]);
  for (let step = 0; step < 15 && g.state.stage !== 'main'; step++) g.advance(g.state.best);
  assert.equal(g.cpu.hp, 8);
  assert.deepEqual(
    g.player.zone.map((d) => d.hp),
    [2, 2, 2, 2],
  );
  assert.equal(g.player.ap, 0);
  assert.equal(g.player.cool, 2);
});

test('拖出无目标牌不会替玩家做后续抉择，空槽部署沿用点击顺序', () => {
  for (const id of ['Qwen-45', 'Qwen-31', 'Neutral-01']) {
    const m = new LocalMatch({ ...setup, hero: 'Qwen', rival: 'GLM', seed: 1 });
    const f = m.step(m.step(m.frame, []));
    const card = f.hand.find((c) => c.id === id)!;
    const dest = id === 'Qwen-45' ? 'field' : id === 'Qwen-31' ? 'slot-0' : 'hero';
    assert.deepEqual(dragPlan(f, card.uid)?.targets, [dest]);
    assert.equal(m.drop(f, card.uid, 'slot-2'), f);
    let next = m.drop(f, card.uid, dest);
    assert.equal(next.serial, f.serial + 1);
    assert.equal(next.event.card?.uid, card.uid);
    next = m.step(next);
    if (id === 'Qwen-45') {
      assert.equal(next.event.stage, 'choice');
      assert.equal(next.input, false);
    }
    if (id === 'Qwen-31') assert.equal(next.sides[0].zone[0]?.card.uid, card.uid);
  }
});

test('GPT、Claude 和千问技能按卡面结算，千问仅修复在线伙伴并按伙伴数攻击', () => {
  for (const hero of ['GPT', 'Claude', 'Qwen'] as const) {
    const g = new Duel(
      hero,
      0,
      123,
      'DeepSeek',
      ({ player, cpu }) => {
        cpu.hand = [];
        player.ap = 5;
        if (hero === 'Qwen') {
          player.zone = cards('Qwen-21', 'Qwen-22', 'Qwen-21').map((c) => ({
            ...makeDevice(c),
            hp: 1,
          }));
          player.zone[2]!.offline = true;
        }
      },
      'extra',
    );
    g.advance([]);
    g.advance();
    g.advance([g.state.items!.findIndex((item) => item.action === 'skill')]);
    assert.equal(g.state.stage, 'skill');
    for (let i = 0; i < 15 && !g.state.items; i++) g.advance();
    assert.equal(g.state.stage, 'main');
    assert.equal(g.player.cool, 2);
    assert.equal(g.cpu.hp, hero === 'Qwen' ? 16 : 18);
    if (hero === 'GPT') assert.equal(g.cpu.ember, 2);
    if (hero === 'Claude') assert.equal(g.cpu.penalty, 2);
    if (hero === 'Qwen')
      assert.deepEqual(
        g.player.zone.map((d) => d.hp),
        [2, 2, 1],
      );
  }
});

test('今天你带队可点己方在线伙伴，取消后不花费且可重新选择', () => {
  const g = new Duel(
    'Qwen',
    0,
    7,
    'Claude',
    ({ player, cpu }) => {
      player.hand = cards('Qwen-23');
      player.zone = cards('Qwen-22', 'Qwen-21').map((c) => makeDevice(c));
      player.zone[1]!.offline = true;
      cpu.hand = [];
    },
    'extra',
  );
  g.advance([]);
  g.advance();
  const use = g.state.items!.findIndex((item) => item.card?.id === 'Qwen-23');
  g.advance([use]);
  assert.deepEqual(
    g.state.items!.map((item) => item.target),
    ['Qwen-22-0', 'cancel'],
  );
  g.advance([1]);
  assert.equal(g.player.ap, 1);
  assert.equal(g.player.hand.length, 1);
  g.advance([use]);
  g.advance([0]);
  for (let step = 0; step < 10 && g.state.stage !== 'main'; step++) g.advance(g.state.best);
  assert.ok(g.player.zone[0]!.guard);
});

test('检索自己的手牌可见，电脑从牌库检索的牌名不进入战报', () => {
  const g = new Duel('GPT', 0, 12, 'Qwen');
  const card = cards('Qwen-21')[0]!;
  g.logSearch(0, '检索', card);
  assert.ok(g.logs[0]!.msg.includes(card.title));
  g.logSearch(1, '开工', card);
  assert.equal(g.logs[0]!.msg, '开工 · 找到 1 张牌');
});

function verificationTurn(hand: string[], setup: (g: Duel) => void) {
  const g = new Duel(
    'DeepSeek',
    1,
    292,
    'GLM',
    (game) => {
      game.player.hand = [];
      game.cpu.hand = cards(...hand);
      setup(game);
    },
    'extra',
    [ids(buildsFor('DeepSeek')[0]!), verificationList],
  );
  g.advance([]);
  g.advance();
  assert.equal(g.state.stage, 'main');
  return g;
}

function playComputerTurn(g: Duel) {
  const moves: string[] = [];
  for (let step = 0; g.active === 1 && g.state.stage !== 'result'; step++) {
    assert.ok(step < 100, '电脑不能在选择目标与取消之间循环');
    const s = g.state;
    if (s.stage === 'main') {
      const o = s.items![s.best![0]!]!;
      moves.push(o.card?.id ?? o.action!);
    }
    g.advance(s.best);
  }
  return moves;
}

function geminiTurn(seat: Seat, hand: string[], configure?: (game: Duel) => void) {
  const g = new Duel(seat ? 'Qwen' : 'Gemini', seat, 292, seat ? 'Gemini' : 'Qwen', (game) => {
    game.actors[other(seat)].hand = [];
    game.actors[seat].hand = cards(...hand);
    configure?.(game);
  });
  g.advance([]);
  g.advance();
  return g;
}

function playToMain(g: Duel, id: string) {
  assert.equal(g.state.stage, 'main');
  const j = g.state.items!.findIndex((o) => (o.card?.id ?? o.action) === id);
  assert.ok(j >= 0, id);
  g.advance([j]);
  for (let step = 0; g.state.stage !== 'main' && g.winner === null; step++) {
    assert.ok(step < 40);
    g.advance(g.state.best);
  }
}

test('老吴只能接第一张，零算力发动保留折扣，第三张摸牌且冷却按己方回合递减', () => {
  const g = geminiTurn(0, ['Gemini-21', 'Gemini-41']);
  const p = g.player;
  const skill = () => g.state.items!.findIndex((o) => o.action === 'skill');
  assert.throws(() => g.advance([skill()]), /不合法/);
  playToMain(g, 'Gemini-21');
  assert.equal(p.energy, 0);
  assert.equal(p.actions, 1);
  assert.equal(p.discount, 1);
  const before = [p.hand.length, p.bin.length, p.pile.length, g.cpu.hp];
  g.advance([skill()]);
  assert.equal(g.state.stage, 'skill');
  assert.equal(g.state.title, '老吴！');
  g.advance();
  assert.equal(p.actions, 2);
  assert.equal(p.cool, 3);
  assert.equal(p.discount, 1);
  assert.equal(p.technique, false);
  assert.deepEqual([p.hand.length, p.bin.length, p.pile.length, g.cpu.hp], before);
  assert.throws(() => g.advance([skill()]), /不合法/);
  playToMain(g, 'Gemini-41');
  assert.equal(p.actions, 3);
  assert.equal(p.hand.length, 2);
  assert.equal(p.bonus, 1);
  assert.equal(p.discount, 0);
  for (const remaining of [2, 1, 0]) {
    playToMain(g, 'end');
    assert.equal(p.cool, remaining + 1);
    p.pile.unshift(...cards('Gemini-34'));
    playToMain(g, 'end');
    assert.equal(p.cool, remaining);
    playToMain(g, 'Gemini-34');
    assert.equal(!!g.state.items![skill()]!.reason, remaining > 0);
  }
});

test('老吴与普通第二张互斥，可以触发每个在线监听，氢按第三张结算', () => {
  const skipped = geminiTurn(0, ['Gemini-34', 'Gemini-39']);
  playToMain(skipped, 'Gemini-34');
  playToMain(skipped, 'Gemini-39');
  assert.equal(skipped.player.cool, 0);
  assert.throws(
    () => skipped.advance([skipped.state.items!.findIndex((o) => o.action === 'skill')]),
    /不合法/,
  );

  const g = geminiTurn(0, ['Gemini-34', 'Gemini-31'], ({ player, cpu }) => {
    player.ap = 3;
    cpu.zone = cards('Qwen-21', 'Qwen-21').map(makeDevice);
  });
  playToMain(g, 'Gemini-34');
  playToMain(g, 'skill');
  assert.equal(g.player.hp, 16);
  assert.equal(g.player.energy, 2);
  assert.equal(g.player.hand.length, 2);
  playToMain(g, 'Gemini-31');
  assert.equal(g.cpu.hp, 19); // 护主挡住氢，4 点伤害足以拆掉一台。
  assert.equal(g.cpu.zone.length, 1);
  assert.equal(g.player.hp, 16);
  assert.equal(g.player.hand.length, 2);

  const plain = geminiTurn(0, ['Gemini-34', 'Gemini-31'], ({ player, cpu }) => {
    player.ap = 3;
    cpu.zone = cards('Qwen-21').map(makeDevice);
    cpu.zone[0]!.offline = true;
  });
  for (const id of ['Gemini-34', 'skill', 'Gemini-31']) playToMain(plain, id);
  assert.equal(plain.cpu.hp, 15);
  assert.equal(plain.player.hp, 20);
  assert.equal(plain.player.hand.length, 2);
});

test('电脑用临时算力接老吴和三连，缺少后续或监听致命、加费时保留技能', () => {
  const g = geminiTurn(1, [bonusId, 'Gemini-40']);
  assert.deepEqual(playComputerTurn(g).slice(0, 3), [bonusId, 'skill', 'Gemini-40']);
  assert.equal(g.player.hp, 16);
  for (const watcher of ['', 'Qwen-21', 'Claude-21']) {
    const game = geminiTurn(1, watcher ? ['Gemini-31'] : ['Gemini-66'], ({ player, cpu }) => {
      cpu.actions = 1;
      cpu.basic = true;
      cpu.ap = 2;
      cpu.hp = 2;
      if (watcher) player.zone = cards(watcher).map(makeDevice);
    });
    assert.ok(!playComputerTurn(game).includes('skill'), watcher);
  }
});

function facingTwins(hand: string[], setup?: (game: Duel) => void) {
  const game = new Duel('Qwen', 1, 292, 'GLM', (g) => {
    g.player.zone = cards('Qwen-21', 'Qwen-21').map(makeDevice);
    g.player.hand = [];
    g.cpu.hand = cards(...hand);
    g.cpu.actions = 1;
    g.cpu.basic = true;
    g.cpu.ap = 3;
    g.cpu.hp = 2;
    setup?.(g);
  });
  game.advance([]);
  game.advance();
  return game;
}

test('双监听时拆掉或断电一台仍要吃另一段，设备也计入第二张主动牌', () => {
  for (const id of ['Neutral-18', 'Neutral-34', 'Claude-37']) {
    const g = facingTwins([id]);
    assert.deepEqual(playComputerTurn(g), ['end'], id);
    assert.equal(g.cpu.hp, 2);
  }
  const copy = facingTwins(['Neutral-34'], ({ cpu }) => {
    cpu.copy = true;
  });
  assert.deepEqual(playComputerTurn(copy), ['end']);
  const payLife = facingTwins(['DeepSeek-09'], ({ cpu }) => {
    cpu.hp = 4;
  });
  assert.deepEqual(playComputerTurn(payLife), ['end']);
  const install = facingTwins(['Neutral-17'], ({ cpu }) => {
    cpu.hp = 4;
  });
  assert.deepEqual(playComputerTurn(install), ['end']);
});

test('两台 35B 耐久不同时会选能拆的目标，优先普攻补刀，群伤可以同时拆掉两台', () => {
  const attack = facingTwins(['Neutral-01'], ({ player, cpu }) => {
    player.zone[1]!.hp = 2;
    cpu.hp = 3;
  });
  assert.deepEqual(playComputerTurn(attack), ['Neutral-01', 'end']);
  assert.equal(attack.cpu.hp, 1);
  assert.deepEqual(
    attack.player.zone.map((d) => d.card.uid),
    ['Qwen-21-0'],
  );
  const basic = facingTwins(['Neutral-34'], ({ player, cpu }) => {
    player.zone[1]!.hp = 1;
    cpu.basic = false;
  });
  assert.deepEqual(playComputerTurn(basic), ['basic', 'Neutral-34', 'end']);
  assert.equal(basic.cpu.hp, 2);
  assert.equal(basic.player.zone.length, 0);
  for (const id of ['Neutral-56', 'Neutral-60']) {
    const g = facingTwins([id], ({ player }) => {
      player.zone[0]!.hp = 1;
      player.zone[1]!.hp = id === 'Neutral-56' ? 2 : 3;
    });
    assert.deepEqual(playComputerTurn(g), [id, 'end']);
    assert.equal(g.player.zone.length, 0);
  }
});

test('双监听能被己方减伤和应对抵消，临时算力只有先完成任务致胜才能冒险', () => {
  const coin = facingTwins([bonusId, 'Neutral-34'], ({ cpu }) => {
    cpu.actions = 0;
    cpu.ap = 0;
  });
  assert.deepEqual(playComputerTurn(coin), ['end']);
  for (const guard of ['Neutral-19', 'Neutral-12']) {
    const g = facingTwins(['Neutral-18'], ({ cpu }) => {
      if (guard === 'Neutral-19') cpu.zone = cards(guard).map(makeDevice);
      else cpu.hand.push(...cards(guard));
    });
    assert.deepEqual(playComputerTurn(g), ['Neutral-18', 'end']);
    assert.ok(g.cpu.hp > 0);
  }
  for (const cooler of [false, true]) {
    const g = facingTwins([bonusId], ({ cpu, player }) => {
      player.hp = 7;
      if (cooler) player.zone.push(makeDevice(cards('Neutral-19')[0]!));
      cpu.zone = cards('GLM-09').map(makeDevice);
      cpu.zone[0]!.progress = 4;
    });
    assert.deepEqual(playComputerTurn(g), [cooler ? 'end' : bonusId]);
    assert.equal(g.winner, cooler ? null : 1);
  }
});

test('双监听预判仅使用公开信息，不改动真实的手牌、战报、牌库和随机序列', () => {
  const g = facingTwins(['Neutral-07', 'Neutral-18', 'Neutral-01', 'Neutral-12']);
  const hide = (hand: typeof g.cpu.hand) =>
    new Proxy(hand, {
      get(target, key) {
        assert.equal(key, 'length');
        return target.length;
      },
    });
  const before = structuredClone([g.actors, g.logs]);
  const { hand, pile } = g.player;
  const ownPile = g.cpu.pile;
  g.player.hand = hide(hand);
  g.player.pile = hide(pile);
  g.cpu.pile = hide(ownPile);
  g.random = () => {
    throw Error('预演不能改变随机序列');
  };
  g.log = () => {
    throw Error('预演不能写战报');
  };
  assert.equal(g.plan(1, g.state.items!), g.state.best![0]);
  g.player.hand = hand;
  g.player.pile = pile;
  g.cpu.pile = ownPile;
  assert.deepEqual(structuredClone([g.actors, g.logs]), before);
});

test('复算预组先留终结牌，蓄力时不把零星伤害送给满血的 DeepSeek', () => {
  const g = new Duel('DeepSeek', 1, 292, 'GLM', undefined, 'extra', [
    ids(buildsFor('DeepSeek')[0]!),
    verificationList,
  ]);
  const opening = cards('GLM-03', 'GLM-05', 'GLM-32', 'GLM-07');
  g.cpu.hand = opening;
  g.advance([]);
  assert.deepEqual(g.cpu.hand.slice(0, 3), opening.slice(0, 3));
  // 换掉的牌会洗回牌库，首轮自然摸牌有可能立刻抽回。
  assert.notEqual(g.cpu.hand[3], opening[3]);
  const saving = verificationTurn(['GLM-03', 'GLM-05', 'GLM-07'], ({ cpu }) => {
    cpu.stock = 3;
    cpu.ap = 2;
  });
  assert.deepEqual(playComputerTurn(saving), ['end']);
  assert.equal(saving.cpu.stock, 5);
  assert.equal(saving.player.hp, 20);
});

test('复算预组用挑错拆护主，再用逆向验证连打七点，不提前清空思考', () => {
  const g = verificationTurn(['GLM-39', 'GLM-37', 'GLM-37', 'GLM-38'], ({ cpu, player }) => {
    cpu.stock = 6;
    cpu.ap = 5;
    player.hp = 7;
    player.zone = cards('DeepSeek-10', 'DeepSeek-14').map(makeDevice);
  });
  assert.deepEqual(playComputerTurn(g), ['GLM-38', 'GLM-39', 'GLM-37', 'GLM-37']);
  assert.equal(g.winner, 1);
  assert.equal(g.cpu.stock, 4);
  assert.equal(g.cpu.cool, 0);
  assert.equal(g.player.zone[0]?.card.id, 'DeepSeek-10');
});

test('复算预组先用普攻拆残血护主，保留复算给本体', () => {
  const g = verificationTurn(['GLM-37'], ({ cpu, player }) => {
    cpu.ap = 2;
    cpu.copy = true;
    player.hp = 4;
    player.zone = [{ ...makeDevice(cards('DeepSeek-14')[0]!), hp: 1 }];
  });
  assert.deepEqual(playComputerTurn(g), ['basic', 'GLM-37']);
  assert.equal(g.winner, 1);
});

test('复算预组用完思考加伤再开大，能在六轮斩杀，看到防火墙后会调整顺序', () => {
  for (const shield of [false, true]) {
    const g = verificationTurn(
      ['GLM-03', 'GLM-05', 'GLM-32', 'GLM-32', 'Neutral-38', 'GLM-07', 'Neutral-12', 'GLM-31'],
      (game) => {
        game.round = 6;
        game.cpu.stock = 6;
        game.cpu.ap = 4;
        if (shield) game.player.hand = cards('Neutral-12');
      },
    );
    const moves = playComputerTurn(g);
    assert.deepEqual(moves.slice(0, 3), ['GLM-32', 'GLM-32', 'skill']);
    assert.equal(moves.includes('GLM-07'), shield);
    assert.equal(g.winner, 1);
  }
});

test('复算预演不窥视暗牌、不消耗随机数也不修改实际对局', () => {
  const g = verificationTurn(['GLM-03', 'GLM-05', 'GLM-32', 'Neutral-38'], ({ cpu, player }) => {
    cpu.stock = 6;
    cpu.ap = 3;
    player.hand = cards('Neutral-12');
  });
  const before = structuredClone(g.actors);
  const hidden = new Proxy(g.player.hand, {
    get(target, key) {
      assert.equal(key, 'length');
      return target.length;
    },
  });
  const pile = new Proxy(g.cpu.pile, {
    get() {
      throw Error('偷看牌库');
    },
  });
  const original = { hand: g.player.hand, pile: g.cpu.pile };
  g.player.hand = hidden;
  g.cpu.pile = pile;
  g.random = () => {
    throw Error('预演不应消费随机数');
  };
  assert.equal(g.plan(1, g.state.items!), g.state.best![0]);
  g.player.hand = original.hand;
  g.cpu.pile = original.pile;
  assert.deepEqual(structuredClone(g.actors), before);
});

test('六人全部 1500 种不同角色、预组和先手组合都可从换牌打到结束，事件序列与同种子规则一致', () => {
  const seen = new Set<string>();
  for (const hero of duelists)
    for (const rival of duelists.filter((id) => id !== hero))
      for (const lead of [0, 1] as Seat[])
        for (let deck = 0; deck < 5; deck++)
          for (let rivalDeck = 0; rivalDeck < 5; rivalDeck++) {
            const seed = 143 + deck * 411 + rivalDeck * 31;
            const m = new LocalMatch({ hero, rival, deck, rivalDeck, seed, lead });
            assert.deepEqual(
              m.frame.sides.map((side) => side.hero),
              [hero, rival],
            );
            const g = new Duel(hero, lead, seed, rival, undefined, 'extra', [
              ids(buildsFor(hero)[deck]!),
              ids(buildsFor(rival)[rivalDeck]!),
            ]);
            for (;;) {
              const f = m.frame,
                s = g.state;
              assert.equal(f.event.stage, s.stage);
              seen.add(s.stage);
              assert.ok(f.serial < 4000 && f.round < 150);
              for (const p of f.sides)
                assert.ok(
                  p.ap >= 0 &&
                    p.zone.length <= (p.hero === 'Qwen' ? 4 : 3) &&
                    p.stock <= 6 &&
                    p.hp >= 0 &&
                    p.hp <= 20,
                );
              if (s.stage === 'result') {
                assert.equal(f.event.seat, g.winner);
                assert.equal(m.step(f), f);
                break;
              }
              m.step(f, f.input ? s.best : undefined);
              g.advance(s.best);
            }
          }
  for (const stage of ['action', 'skill', 'choice', 'response', 'select', 'result'])
    assert.ok(seen.has(stage), stage);
});
