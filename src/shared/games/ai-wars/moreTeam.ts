import { onlinePartners } from './qwen.ts';
import type { Spec, Build, Context } from './types.ts';
import type { Fighter, Device, Card, Flow } from './engine.ts';

const online = (p: Fighter) => p.zone.filter((d) => d.hp > 0 && !d.offline);
const caseFile = (c: Card) => c.kind === 'Agent' || c.kind === '任务';
const witnesses = (p: Fighter) => online(p).filter((d) => caseFile(d.card));
const ruling = (p: Fighter) =>
  3 + Math.min(3, new Set(p.bin.filter(caseFile).map((c) => c.id)).size);
const hurt = (p: Fighter) => onlinePartners(p).filter((d) => d.hp < d.max);
const weakest = (list: Device[]) => list.slice().sort((a, b) => a.hp - b.hp)[0]!;
const teamNeeded = (p: Fighter) => (onlinePartners(p).length ? '' : '需要在线伙伴');
const delivery = (d: Device) => 2 + d.max - d.hp;
const lastOrder = (p: Fighter) =>
  onlinePartners(p).length ? delivery(weakest(onlinePartners(p))) : 0;
function* pick(
  ctx: Context,
  list: Device[],
  preferred: Device,
  prompt: string,
  enemy = false,
): Flow<Device> {
  if (list.length === 1) return list[0]!;
  const { g, i, o, c } = ctx;
  const [j] = yield* g.choose(
    enemy ? o : i,
    c.title + ' · ' + prompt,
    list.map((d) => ({
      label: g.deviceLabel(d),
      info: d.hp + '/' + d.max + ' 耐久' + (d.guard ? ' · 护主' : ''),
    })),
    [list.indexOf(preferred)],
  );
  return list[j]!;
}

export const cards: Spec[] = [
  {
    id: 'Claude-61',
    title: '限时申诉',
    cost: 2,
    kind: '任务',
    effect: '【倒计时 1】对敌方角色打 4 点。【监听 2】记下申诉，到期改为你摸 2 张牌。',
    detail:
      '对方第二张主动牌结算后，本任务仍在线才记下申诉。记录不会立即结算。任务提前离场，则两项都不执行。',
    countdown: 1,
    score: (p, q) => (q.penalty || online(p).some((d) => d.card.id === 'Claude-62') ? 101 : 87),
    *watch({ g, i, self, c }) {
      self.progress = 1;
      g.log(i, c.title + ' · 已收到申诉，到期改摸 2 张');
      yield { stage: 'effect', seat: i, device: self.card.uid, title: '收到申诉 · 到期改摸 2 张' };
    },
    *complete({ g, i, o, self, c }) {
      if (self.progress) yield* g.draw(i, 2);
      else yield* g.damage(o, 4, c.title);
    },
  },
  {
    id: 'Claude-62',
    title: '出庭代理人',
    cost: 2,
    kind: 'Agent',
    effect: '【限次 3】【监听 2】【两难】对手让自己一台在线设备受 2 点伤害，或其角色受 2 点伤害。',
    detail: '对手选择受损设备，耐久归零照常结算报废。没有在线设备则由对手角色承受。',
    uses: 3,
    score: 85,
    *watch(ctx) {
      const { g, i, o, q, c, self } = ctx;
      const list = online(q);
      g.use(i, self, ' · 当庭质证');
      if (
        list.length &&
        (yield* g.yes(
          o,
          c.title,
          '由你选择伤害去向，不占用应对机会。',
          '自选一台在线设备受 2 点伤害',
          '本角色受 2 点伤害',
          q.hp <= 6 || list.some((d) => d.hp > 2 && !d.guard),
        ))
      ) {
        const best =
          list.find((d) => d.hp > 2 && !d.guard) ?? list.find((d) => d.hp > 2) ?? weakest(list);
        const target = yield* pick(ctx, list, best, '选择己方设备', true);
        yield* g.strike(o, 2, c.title, target);
      } else yield* g.damage(o, 2, c.title);
    },
  },
  {
    id: 'Claude-63',
    title: '证人保护',
    kind: '技巧',
    cost: 1,
    effect: '选择己方一台在线 Agent 或任务，恢复 2 点耐久并获得【护主】。',
    detail: '护主持续到它离场。任务完成后不再挡刀，对手也可以直接拆掉它。',
    can: (p) => (witnesses(p).length ? '' : '没有在线 Agent 或任务'),
    score: (p) => (witnesses(p).some((d) => !d.guard || d.hp < d.max) ? 77 : 0),
    *resolve(ctx) {
      const { g, p, i, c } = ctx,
        list = witnesses(p);
      const d = yield* pick(
        ctx,
        list,
        list.find((t) => !t.guard && t.card.kind === 'Agent') ?? weakest(list),
        '保护哪位证人',
      );
      g.repair(i, d, 2, c.title);
      d.guard = true;
      g.log(i, c.title + ' · 「' + d.card.title + '」获得护主');
    },
  },
  {
    id: 'Claude-64',
    title: '抄送所有人',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若对手下回合首张主动牌已加费，再对其每台在线设备打 1 点。',
    detail: '原目标若是仍在线的设备，也会收到抄送。按运行区从左到右结算。',
    damage: 1,
    score: (_, q) => (q.penalty && online(q).length ? 88 : 19),
    *resolve({ g, o, q, c, extra, target }) {
      yield* g.strike(o, 1 + extra, c.title, target);
      if (q.penalty)
        for (const d of online(q)) {
          if (g.winner !== null) return;
          yield* g.strike(o, 1, c.title + ' · 抄送', d);
        }
    },
  },
  {
    id: 'Claude-65',
    title: '庭外和解',
    cost: 2,
    kind: '技巧',
    effect: '【两难】对手角色受 3 点伤害，或你回复 2 点生命且双方各摸 2 张牌。',
    detail: '和解时 Claude 先摸牌。若牌库耗尽导致对局结束，后续不再结算。',
    score: (p, q) => (p.hp <= 17 || q.hp <= 6 ? 72 : 32),
    *resolve({ g, i, o, p, q, c }) {
      const settle = yield* g.yes(
        o,
        c.title,
        '和解后双方都能补牌。',
        'Claude 回 2 血，双方各摸 2 张',
        '本角色受 3 点伤害',
        q.hp <= 6 || q.hand.length < 3 || p.hp === 20,
      );
      if (!settle) return yield* g.damage(o, 3, c.title);
      yield* g.heal(i, 2, c.title);
      yield* g.draw(i, 2);
      if (g.winner === null) yield* g.draw(o, 2);
    },
  },
  {
    id: 'Claude-66',
    title: '申请复审',
    cost: 1,
    kind: '攻击',
    effect: '打 1 点。【追问】改打 3 点。【拆机】取回己方弃牌堆里最后进入的 Agent 或任务。',
    detail: '应对状态在攻击前检查。若没有可取回的牌，拆机仍会照常结算伤害。',
    damage: (_, q) => (q.guarded ? 3 : 1),
    score: (p, q) =>
      q.guarded || (p.bin.some(caseFile) && q.zone.some((d) => d.hp === 1)) ? 87 : 19,
    *resolve({ g, i, o, p, q, c, extra, target }) {
      yield* g.strike(o, (q.guarded ? 3 : 1) + extra, c.title, target);
      if (g.winner !== null || !target || target.hp || q.zone.includes(target)) return;
      const last = p.bin.filter(caseFile).at(-1);
      if (!last) return;
      p.hand.push(...p.bin.splice(p.bin.indexOf(last), 1));
      g.log(i, c.title + ' · 取回「' + last.title + '」');
    },
  },
  {
    id: 'Claude-67',
    title: '保留异议',
    cost: 1,
    kind: '技巧',
    effect:
      '若己方有在线 Agent 或任务，取回弃牌堆里最后进入的应对牌。然后摸 1 张牌。每回合限一次。',
    detail: '取回不会刷新每轮一次的应对机会。先取回应对牌，再处理可能引起重洗的摸牌。',
    score: (p) => (witnesses(p).length && p.bin.some((c) => c.kind === '应对') ? 83 : 24),
    *resolve({ g, i, p, c }) {
      const reply = p.bin.filter((c) => c.kind === '应对').at(-1);
      if (witnesses(p).length && reply) {
        p.hand.push(...p.bin.splice(p.bin.indexOf(reply), 1));
        g.log(i, c.title + ' · 取回「' + reply.title + '」');
      }
      yield* g.draw(i);
    },
  },
  {
    id: 'Claude-68',
    title: '结案陈词',
    cost: 3,
    kind: '攻击',
    effect: '打 3 点。己方弃牌堆里的 Agent 和任务每有一个不同牌名，再打 1 点，最多加 3 点。',
    detail: '同名只计一次，增伤合并为一段。取回弃牌会减少可用的证据。',
    damage: ruling,
    score: (p) => (ruling(p) >= 5 ? 95 : ruling(p) === 4 ? 63 : 26),
    *resolve({ g, p, o, c, target, extra }) {
      yield* g.strike(o, ruling(p) + extra, c.title, target);
    },
  },
  {
    id: 'Qwen-61',
    title: '钉钉',
    cost: 1,
    kind: '产品',
    effect: '【上线】自身失去 1 点耐久，对敌方角色打 1 点。【报废】对敌方角色打 1 点。',
    detail: '由本机出击。上场后剩 2 耐久，能立即获得维修补给。',
    score: 83,
    *enter({ g, i, o, c, self }) {
      yield* g.strike(i, 1, c.title, self);
      if (g.winner === null) yield* g.damage(o, 1, c.title);
    },
    *broken({ g, o, c }) {
      yield* g.damage(o, 1, c.title + ' · 报废');
    },
  },
  {
    id: 'Qwen-62',
    title: '闲鱼',
    cost: 2,
    kind: '产品',
    effect: '【护主】【报废】选择另一位己方在线伙伴，使其获得【护主】并恢复 1 点耐久。',
    detail: '可以把臂章传给已有护主的伙伴。没有在线伙伴时不触发传递。',
    guard: true,
    score: (p) => (onlinePartners(p).length ? 90 : 65),
    *broken(ctx) {
      const { g, i, p, c } = ctx,
        list = onlinePartners(p);
      if (!list.length) return;
      const d = yield* pick(
        ctx,
        list,
        list.find((x) => !x.guard) ?? weakest(list),
        '选择接班的伙伴',
      );
      d.guard = true;
      g.repair(i, d, 1, c.title);
      g.log(i, c.title + ' · 「' + d.card.title + '」接过臂章，获得护主');
    },
  },
  {
    id: 'Qwen-63',
    title: '淘宝',
    cost: 2,
    kind: '产品',
    effect:
      '【闲时 1】满耐久时自身失去 1 点耐久并摸 1 张牌。否则对耐久最低的敌方设备打 2 点，没有设备就打敌方角色 2 点。',
    detail: '回合末只执行其中一项。耐久相同优先打位置靠前的设备，断电设备也会被选中。',
    score: 87,
    *idle({ g, i, o, p, q, c, self }) {
      if (p.ap < 1) return;
      if (self.hp < self.max) return yield* g.strike(o, 2, c.title, weakest(q.zone));
      yield* g.strike(i, 1, c.title, self);
      yield* g.draw(i);
    },
  },
  {
    id: 'Qwen-64',
    title: '赶在关门前',
    cost: 1,
    kind: '技巧',
    effect: '让一位己方在线伙伴对敌方角色打 2 点，然后自身失去 1 点耐久。每回合限一次。',
    detail: '这次出击可以越过护主。只剩 1 点耐久的伙伴出击后会报废。',
    can: teamNeeded,
    score: (p, q) =>
      q.hp <= 2
        ? 160
        : onlinePartners(p).some((d) => d.hp > 1 || d.card.id === 'Qwen-61')
          ? 88
          : 36,
    *resolve(ctx) {
      const { g, p, i, o, c } = ctx,
        list = onlinePartners(p);
      const d = yield* pick(
        ctx,
        list,
        list.find((x) => x.card.id === 'Qwen-61' && x.hp === 1) ??
          list.find((x) => x.hp === x.max) ??
          list[0]!,
        '派谁出击',
      );
      yield* g.damage(o, 2, c.title + ' · ' + d.card.title);
      if (g.winner === null) yield* g.strike(i, 1, c.title, d);
    },
  },
  {
    id: 'Qwen-65',
    title: '工伤奶茶',
    cost: 1,
    kind: '技巧',
    effect:
      '需有受损的在线伙伴。【分支】修满其中一位并回复 2 点生命，或让每位受损的在线伙伴分别对敌方角色打 1 点。',
    detail: '修满的是伙伴的耐久，回复生命的是千问。选择出击不消耗耐久。',
    can: (p) => (hurt(p).length ? '' : '需要受损的在线伙伴'),
    score: (p) => (p.hp <= 17 || hurt(p).length >= 2 ? 81 : 33),
    *resolve(ctx) {
      const { g, p, q, i, o, c } = ctx,
        list = hurt(p);
      const fix = yield* g.yes(
        i,
        c.title,
        '选择补给或出击。',
        '修满一位，千问回 2 血',
        list.length + ' 只各打 1 点',
        q.hp > list.length && (p.hp <= 15 || weakest(list).hp === 1),
      );
      if (fix) {
        const d = yield* pick(ctx, list, weakest(list), '为谁补给');
        g.repair(i, d, d.max, c.title);
        yield* g.heal(i, 2, c.title);
      } else
        for (const d of list) {
          if (g.winner !== null) return;
          yield* g.damage(o, 1, c.title + ' · ' + d.card.title);
        }
    },
  },
  {
    id: 'Qwen-66',
    title: '最后一单',
    cost: 2,
    kind: '攻击',
    effect: '选一位己方在线伙伴出击，打 2 点。它每缺 1 点耐久，伤害加 1。出击后它失去 1 点耐久。',
    detail: '先选攻击目标，再选择出击的伙伴。按出击前的耐久计算伤害。攻击牌仍受敌方护主限制。',
    can: teamNeeded,
    damage: lastOrder,
    score: (p) => (lastOrder(p) === 4 ? 94 : lastOrder(p) === 3 ? 68 : 28),
    *resolve(ctx) {
      const { g, p, i, o, c, target, extra } = ctx,
        list = onlinePartners(p);
      if (!list.length) return;
      const d = yield* pick(ctx, list, weakest(list), '派谁出击');
      yield* g.strike(o, delivery(d) + extra, c.title + ' · ' + d.card.title, target);
      if (g.winner === null) yield* g.strike(i, 1, c.title, d);
    },
  },
  {
    id: 'Qwen-67',
    title: '流动维修车',
    cost: 1,
    kind: '设备',
    effect:
      '【限次 3】【监听 2】若己方有受损的在线伙伴，耐久最低的一位恢复 1 点耐久，并对敌方角色打 1 点。',
    detail: '耐久相同时优先选位置靠前的伙伴。没有要修的在线伙伴时不消耗次数。',
    uses: 3,
    score: (p) => (hurt(p).length ? 82 : onlinePartners(p).length ? 50 : 13),
    *watch({ g, p, i, o, c, self }) {
      const d = weakest(hurt(p));
      if (!d) return;
      g.use(i, self, ' · 路边抢修');
      g.repair(i, d, 1, c.title);
      yield* g.damage(o, 1, c.title + ' · ' + d.card.title);
    },
  },
  {
    id: 'Qwen-68',
    title: '小队加班费',
    cost: 2,
    kind: '技巧',
    effect:
      '需有在线伙伴。【两难】对手选择让它们全部修满后各打敌方角色 1 点，或各打敌方角色 2 点后各失去 1 点耐久。',
    detail: '按运行区从左到右分别出击。选第二项时所有伙伴出击完毕，才按原顺序扣耐久并结算报废。',
    can: teamNeeded,
    score: (p) => (onlinePartners(p).length >= 2 ? 84 : 18),
    *resolve({ g, p, i, o, q, c }) {
      const list = onlinePartners(p);
      const rest = yield* g.yes(
        o,
        c.title,
        '千问有 ' + list.length + ' 位在线伙伴，选择如何支付加班费。',
        '为它们修满耐久，本角色受到每位伙伴 1 点伤害',
        '每位伙伴对本角色打 2 点，再各失去 1 耐久',
        q.hp <= list.length * 2 + 1 || !list.some((x) => x.hp === 1),
      );
      if (rest) for (const d of list) g.repair(i, d, d.max, c.title);
      for (const d of list) {
        if (g.winner !== null) return;
        yield* g.damage(o, rest ? 1 : 2, c.title + ' · ' + d.card.title);
      }
      if (!rest)
        for (const d of list) {
          if (g.winner !== null) return;
          yield* g.strike(i, 1, c.title, d);
        }
    },
  },
];

export const builds: Build[] = [
  {
    hero: 'Claude',
    name: '申诉听证会',
    style: '监听裁决',
    plan: '先让出庭代理人旁听，再部署限时申诉。对手不出第二张牌就挨打，出了就要接受质证。任务离场后用结案陈词收尾。',
    mulligan: '优先留「限时申诉」「出庭代理人」「抢跑测试」。能部署代理人时再留「证人保护」。',
    combo:
      '出庭代理人在线，2 费部署「限时申诉」，再花 2 费开技能打 2 并加费。对手若没打出第二张主动牌且任务存活，下回合再打 4，合计 6 点。',
    counter: '用第二张主动牌拆掉任务可同时躲开两种裁决。不要用廉价应对帮 Claude 触发追问。',
    core: ['Claude-61', 'Claude-62', 'Claude-68'],
    own: [31, 31, 33, 33, 42, 51, 51, 53, 53, 61, 61, 62, 62, 63, 64, 65, 66, 67, 68, 68],
    neutral: [12, 12, 17, 17, 34, 34, 72, 72, 75, 75],
  },
  {
    hero: 'Qwen',
    name: '小队加班费',
    style: '耐久换伤',
    plan: '让伙伴自己跑单。受损时能加伤，报废前可以把护主交给队友。用技能修复全队，再决定要不要多跑一单。',
    mulligan: '先找「钉钉」「淘宝」，有伙伴时留「赶在关门前」「最后一单」。',
    combo:
      '场上有 2 耐久的钉钉，花 1 费「赶在关门前」打 2，剩 1 耐久。再用 2 费「最后一单」打 4，钉钉报废补 1，合计 7 点。',
    counter: '先断电再拆闲鱼和钉钉，可以阻止报废效果。别让淘宝带伤活到回合末。',
    core: ['Qwen-61', 'Qwen-66', 'Qwen-68'],
    own: [21, 22, 31, 35, 38, 46, 61, 61, 62, 62, 63, 63, 64, 64, 65, 65, 66, 66, 67, 68],
    neutral: [1, 12, 12, 34, 51, 58, 71, 73, 73, 76],
  },
];
