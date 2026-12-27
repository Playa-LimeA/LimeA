import { isPartnerCard, onlinePartners } from './qwen.ts';
import type { Spec, Build } from './types.ts';
import type { Fighter, Device } from './engine.ts';

const online = (p: Fighter) => p.zone.filter((d) => d.hp > 0 && !d.offline);
const damaged = (d: Device) => d.hp < d.max;
const weakest = (list: Device[]) => list.slice().sort((a, b) => a.hp - b.hp)[0];
const suspended = (p: Fighter) => p.zone.some((d) => d.offline);
const backed = (p: Fighter) => online(p).some((d) => d.card.id === 'Qwen-36');
const fallen = (p: Fighter) => p.bin.filter(isPartnerCard);
const needPartner = (p: Fighter) => (onlinePartners(p).length ? '' : '需要一位在线伙伴');
const shields = (p: Fighter) => onlinePartners(p).filter((d) => d.guard).length;
const ready = (p: Fighter) => p.penalty > 0;

export const cards: Spec[] = [
  {
    id: 'Claude-31',
    title: '请亲启',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。【首发】摸 1 张牌。',
    damage: 1,
    score: (p) => (p.actions === 0 ? 90 : 26),
    resolve: function* ({ g, i, o, p, c, extra, target }) {
      yield* g.strike(o, 1 + extra, c.title, target);
      if (g.winner === null && p.actions === 1) yield* g.draw(i);
    },
  },
  {
    id: 'Claude-32',
    title: '粉色挂号信',
    kind: '技巧',
    cost: 2,
    effect: '【两难】对手下回合首张主动牌多花 2 费，或对手角色受 3 点伤害。已加费时不可用。',
    detail: '对方首张主动牌已被加费时不能打出。',
    can: (_, q) => (ready(q) ? '对手首张主动牌已经加费' : ''),
    score: (p) => (p.cool ? 76 : 40),
    resolve: function* ({ g, o, q, c }) {
      const tax = yield* g.yes(
        o,
        c.title,
        '选一项，签收不占用应对机会。',
        '下回合首张主动牌多付 2 费',
        '本角色受 3 点伤害',
        q.hp <= 8,
      );
      if (tax) {
        q.penalty = 2;
        g.log(o, '签收挂号信 · 下回合首张主动牌多付 2 费');
      } else yield* g.damage(o, 3, c.title);
    },
  },
  {
    id: 'Claude-33',
    title: '非常抱歉',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。若对手下回合首张主动牌已加费，改打 4 点。',
    damage: (_, q) => (ready(q) ? 4 : 2),
    score: (_, q) => (ready(q) ? 91 : 28),
    resolve: function* ({ g, o, q, c, extra, target }) {
      yield* g.strike(o, (ready(q) ? 4 : 2) + extra, c.title, target);
    },
  },
  {
    id: 'Claude-34',
    title: '心形投递箱',
    kind: '设备',
    cost: 2,
    effect: '【限次 3】【闲时 1】对手下回合首张主动牌多花 1 费。若已加费，改为对其角色打 2 点。',
    uses: 3,
    score: 83,
    idle: function* ({ g, i, o, p, q, c, self }) {
      if (p.ap < 1) return;
      const deliver = ready(q);
      g.use(i, self, deliver ? ' · 补寄一封' : ' · 下回合首张主动牌加费');
      if (deliver) yield* g.damage(o, 2, c.title);
      else q.penalty = 1;
    },
  },
  {
    id: 'Claude-35',
    title: '未读邮件 99+',
    kind: '攻击',
    cost: 3,
    effect: '打 3 点。若对手有至少 6 张手牌，改打 5 点。',
    damage: (_, q) => (q.hand.length >= 6 ? 5 : 3),
    score: (_, q) => (q.hand.length >= 6 ? 86 : 41),
    resolve: function* ({ g, o, q, c, extra, target }) {
      yield* g.strike(o, (q.hand.length >= 6 ? 5 : 3) + extra, c.title, target);
    },
  },
  {
    id: 'Claude-36',
    title: 'Claude Code',
    kind: 'Agent',
    cost: 2,
    effect: '【限次 3】【监听 2】对耐久最低的敌方设备打 2 点。没有设备就对敌方角色打 2 点。',
    detail: '耐久相同时优先攻击排在前面的设备。',
    uses: 3,
    score: 84,
    watch: function* ({ g, i, o, q, c, self }) {
      const d = weakest(q.zone);
      g.use(i, self, ' · 自动审查');
      yield* g.strike(o, 2, c.title, d);
    },
  },
  {
    id: 'Claude-37',
    title: '权限不足',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若目标是设备且仍在场，使其【断电】。',
    damage: 1,
    score: (_, q) => (online(q).length ? 82 : 25),
    resolve: function* ({ g, o, q, c, extra, target }) {
      yield* g.strike(o, 1 + extra, c.title, target);
      if (target && q.zone.includes(target)) {
        target.offline = true;
        g.log(o, '权限不足 · 「' + target.card.title + '」断电至下个自己回合结束');
        yield { stage: 'effect', seat: o, device: target.card.uid, title: '权限不足 · 断电' };
      }
    },
  },
  {
    id: 'Claude-38',
    title: '故障复现',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若敌方有断电设备，改打 3 点。',
    damage: (_, q) => (suspended(q) ? 3 : 1),
    score: (_, q) => (suspended(q) ? 86 : 20),
    resolve: function* ({ g, o, q, c, extra, target }) {
      yield* g.strike(o, (suspended(q) ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Claude-39',
    title: '打开终端',
    kind: '技巧',
    cost: 1,
    effect: '从牌库找第一张 Agent 加入手牌。找不到则摸 1 张牌。',
    score: (p) => (p.hand.some((c) => c.kind === 'Agent') ? 14 : 62),
    resolve: function* ({ g, p, i }) {
      const j = p.pile.findIndex((c) => c.kind === 'Agent');
      if (j < 0) yield* g.draw(i);
      else {
        p.hand.push(...p.pile.splice(j, 1));
        g.log(i, '打开终端 · 获得一张 Agent');
      }
    },
  },
  {
    id: 'Claude-40',
    title: '批准上线',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。己方每有一台在线设备，额外打 1 点。',
    damage: (p) => 2 + online(p).length,
    score: (p) => (online(p).length ? 65 : 29),
    resolve: function* ({ g, p, o, c, extra, target }) {
      yield* g.strike(o, 2 + online(p).length + extra, c.title, target);
    },
  },
  {
    id: 'Claude-41',
    title: '代码审查员',
    kind: 'Agent',
    cost: 2,
    effect: '【上线】摸 1 张牌。【报废】对敌方角色打 1 点。若敌方有断电设备，改打 2 点。',
    score: 66,
    enter: function* ({ g, i }) {
      yield* g.draw(i);
    },
    broken: function* ({ g, q, o, c }) {
      yield* g.damage(o, suspended(q) ? 2 : 1, c.title);
    },
  },
  {
    id: 'Claude-42',
    title: '你回我啦！',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。【追问】改打 3 点，再回复 1 点生命。',
    damage: (_, q) => (q.guarded ? 3 : 1),
    score: (_, q) => (q.guarded ? 88 : 12),
    resolve: function* ({ g, i, o, q, c, extra, target }) {
      const replied = q.guarded;
      yield* g.strike(o, (replied ? 3 : 1) + extra, c.title, target);
      if (replied && g.winner === null) yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'Claude-43',
    title: '已读回执',
    kind: '设备',
    cost: 1,
    effect: '【限次 3】【监听 2】对敌方角色打 1 点。若对手本轮已应对，改打 3 点。',
    uses: 3,
    score: 71,
    watch: function* ({ g, i, o, q, c, self }) {
      const n = q.guarded ? 3 : 1;
      g.use(i, self, ' · 收到回执');
      yield* g.damage(o, n, c.title);
    },
  },
  {
    id: 'Claude-44',
    title: '仅限本人签收',
    kind: '攻击',
    cost: 2,
    effect: '【两难】打 3 点，或打 1 点并让你摸 2 张牌。',
    damage: 1,
    score: 68,
    resolve: function* ({ g, i, o, q, c, extra, target }) {
      const gentle = yield* g.yes(
        o,
        c.title,
        '决定本次攻击的基础伤害，不消耗应对次数。',
        '受 1 点，让 Claude 摸 2 张',
        '受 3 点',
        target ? target.hp > 1 : q.hp <= 6,
      );
      yield* g.strike(o, (gentle ? 1 : 3) + extra, c.title, target);
      if (gentle && g.winner === null) yield* g.draw(i, 2);
    },
  },
  {
    id: 'Claude-45',
    title: '最终通知',
    kind: '攻击',
    cost: 3,
    effect: '【连发 3】每段打 1 点。【追问】改为每段打 2 点。',
    damage: (_, q) => (q.guarded ? 6 : 3),
    score: (_, q) => (q.guarded ? 98 : 32),
    resolve: function* ({ g, o, q, c, extra, target }) {
      const n = q.guarded ? 2 : 1;
      for (let k = 0; k < 3 && g.winner === null; k++) {
        if (target && !q.zone.includes(target)) break;
        yield* g.strike(o, n + (k ? 0 : extra), c.title + ' · ' + (k + 1) + '/3', target);
      }
    },
  },
  {
    id: 'Claude-46',
    title: '附件已补发',
    kind: '技巧',
    cost: 1,
    effect: '摸 1 张牌。【追问】改摸 2 张牌。',
    score: (_, q) => (q.guarded ? 60 : 18),
    resolve: function* ({ g, i, q }) {
      yield* g.draw(i, q.guarded ? 2 : 1);
    },
  },
  {
    id: 'Qwen-31',
    title: 'Qwen3.5-27B',
    kind: '小模型',
    cost: 1,
    effect: '【护主】【报废】回复 1 点生命。',
    guard: true,
    score: (p) => (onlinePartners(p).some((d) => d.guard) ? 49 : 82),
    broken: function* ({ g, i, c }) {
      yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'Qwen-32',
    title: '加厚纸杯',
    kind: '技巧',
    cost: 1,
    effect: '需有在线伙伴。己方在线伙伴各恢复 1 点耐久。若实际修复过，摸 1 张牌。',
    can: needPartner,
    score: (p) => (onlinePartners(p).some(damaged) ? 81 : 0),
    resolve: function* ({ g, i, p, c }) {
      const a = onlinePartners(p).filter(damaged);
      for (const d of a) g.repair(i, d, 1, c.title);
      if (a.length) yield* g.draw(i);
    },
  },
  {
    id: 'Qwen-33',
    title: '盾牌齐推',
    kind: '攻击',
    cost: 2,
    effect: '打 1 点。每位有【护主】的在线伙伴再加 2 点。',
    damage: (p) => 1 + 2 * shields(p),
    score: (p) => (shields(p) > 1 ? 94 : shields(p) ? 56 : 12),
    resolve: function* ({ g, o, p, c, extra, target }) {
      yield* g.strike(o, 1 + 2 * shields(p) + extra, c.title, target);
    },
  },
  {
    id: 'Qwen-34',
    title: '阿里云',
    kind: '产品',
    cost: 2,
    effect: '【闲时 1】为耐久最低的在线伙伴恢复 1 点耐久。若都完好，改为本人回复 1 点生命。',
    detail: '耐久相同时，优先修复排在前面的伙伴。',
    score: (p) => (onlinePartners(p).some(damaged) || p.hp < 15 ? 80 : 53),
    idle: function* ({ g, i, p, c }) {
      if (p.ap < 1) return;
      const d = weakest(onlinePartners(p));
      if (d && damaged(d)) g.repair(i, d, 1, c.title);
      else yield* g.heal(i, 1, c.title);
    },
  },
  {
    id: 'Qwen-35',
    title: '售后包换',
    kind: '技巧',
    cost: 1,
    effect: '将弃牌堆中最后进入的伙伴拿回手牌。若没有，摸 1 张牌。',
    score: (p) => (fallen(p).length && onlinePartners(p).length < 2 ? 72 : 19),
    resolve: function* ({ g, p, i }) {
      const back = fallen(p).at(-1);
      if (back) {
        p.hand.push(...p.bin.splice(p.bin.indexOf(back), 1));
        g.log(i, '售后包换 · 取回「' + back.title + '」');
      } else yield* g.draw(i);
    },
  },
  {
    id: 'Qwen-36',
    title: 'Qoder',
    kind: 'Agent',
    cost: 2,
    effect: '【闲时 1】对敌方角色打 X 点，X 是己方在线伙伴数。',
    detail: '两位在线伙伴合计打 2 点，只结算一次伤害。',
    score: (p) => (onlinePartners(p).length ? 94 : 38),
    idle: function* ({ g, p, c, o }) {
      const n = onlinePartners(p).length;
      if (p.ap >= 1 && n) yield* g.damage(o, n, c.title);
    },
  },
  {
    id: 'Qwen-37',
    title: '高德',
    kind: '产品',
    cost: 2,
    effect: '【上线】对耐久最低的敌方设备打 2 点。没有设备就对敌方角色打 1 点。',
    detail: '耐久相同时优先攻击排在前面的设备。',
    score: (_, q) => (q.zone.length ? 92 : 73),
    enter: function* ({ g, q, o, c }) {
      const d = weakest(q.zone);
      yield* g.strike(o, d ? 2 : 1, c.title, d);
    },
  },
  {
    id: 'Qwen-38',
    title: '夸克',
    kind: '产品',
    cost: 1,
    effect: '【上线】摸 1 张牌。',
    score: 70,
    enter: function* ({ g, i }) {
      yield* g.draw(i);
    },
  },
  {
    id: 'Qwen-39',
    title: '并行派单',
    kind: '攻击',
    cost: 2,
    effect: '打 1 点，每位在线伙伴加 1 点。若 Qoder 在线，再加 1 点。',
    damage: (p) => 1 + onlinePartners(p).length + Number(backed(p)),
    score: (p) => (onlinePartners(p).length >= 2 ? 82 : 34),
    resolve: function* ({ g, o, p, c, extra, target }) {
      yield* g.strike(o, 1 + onlinePartners(p).length + Number(backed(p)) + extra, c.title, target);
    },
  },
  {
    id: 'Qwen-40',
    title: '联调成功',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若本回合已部署运行区卡，改打 3 点。',
    damage: (p) => (p.deployed ? 3 : 1),
    score: (p) => (p.deployed ? 90 : 21),
    resolve: function* ({ g, o, p, c, extra, target }) {
      yield* g.strike(o, (p.deployed ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Qwen-41',
    title: '珍珠给双份',
    kind: '技巧',
    cost: 1,
    effect: '回复 2 点生命。若有在线伙伴，摸 1 张牌。',
    score: (p) => (p.hp <= 18 ? 82 : onlinePartners(p).length ? 34 : 0),
    resolve: function* ({ g, p, i, c }) {
      yield* g.heal(i, 2, c.title);
      if (onlinePartners(p).length) yield* g.draw(i);
    },
  },
  {
    id: 'Qwen-42',
    title: '饿了么',
    kind: '产品',
    cost: 2,
    effect: '【上线】回复 2 点生命。【报废】若满血，摸 1 张牌，否则回复 2 点生命。',
    score: (p) => (p.hp <= 18 ? 82 : 48),
    enter: function* ({ g, i, c }) {
      yield* g.heal(i, 2, c.title);
    },
    broken: function* ({ g, i, p, c }) {
      if (p.hp >= 20) yield* g.draw(i);
      else yield* g.heal(i, 2, c.title);
    },
  },
  {
    id: 'Qwen-43',
    title: '楼下的奶茶铺',
    kind: '设备',
    cost: 2,
    effect: '【限次 3】【闲时 1】若有在线伙伴，回复 1 点生命并对敌方角色打 1 点。',
    uses: 3,
    score: (p) => (onlinePartners(p).length ? 88 : 42),
    idle: function* ({ g, i, o, p, c, self }) {
      if (p.ap < 1 || !onlinePartners(p).length) return;
      g.use(i, self, ' · 出餐');
      yield* g.heal(i, 1, c.title);
      yield* g.damage(o, 1, c.title);
    },
  },
  {
    id: 'Qwen-44',
    title: '您的外卖到了',
    kind: '攻击',
    cost: 3,
    effect: '打 3 点。若本回合本人实际回复过生命，改打 5 点。',
    damage: (p) => (p.healed ? 5 : 3),
    score: (p) => (p.healed ? 95 : 39),
    resolve: function* ({ g, p, o, c, extra, target }) {
      yield* g.strike(o, (p.healed ? 5 : 3) + extra, c.title, target);
    },
  },
  {
    id: 'Qwen-45',
    title: '再加一杯？',
    kind: '技巧',
    cost: 1,
    effect: '【两难】对手角色受 2 点伤害，或你的在线伙伴各恢复 2 点耐久且你摸 1 张牌。',
    score: (p) => (onlinePartners(p).some(damaged) ? 80 : 44),
    resolve: function* ({ g, i, o, p, q, c }) {
      const receive = yield* g.yes(
        o,
        c.title,
        '选一项，不消耗应对次数。',
        '本角色受 2 点伤害',
        '千问修复伙伴并摸牌',
        q.hp > 5 && onlinePartners(p).some(damaged),
      );
      if (receive) yield* g.damage(o, 2, c.title);
      else {
        for (const d of onlinePartners(p)) g.repair(i, d, 2, c.title);
        yield* g.draw(i);
      }
    },
  },
  {
    id: 'Qwen-46',
    title: '洒了包赔',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。若己方弃牌堆里有伙伴，改打 4 点。',
    damage: (p) => (fallen(p).length ? 4 : 2),
    score: (p) => (fallen(p).length ? 86 : 32),
    resolve: function* ({ g, p, o, c, extra, target }) {
      yield* g.strike(o, (fallen(p).length ? 4 : 2) + extra, c.title, target);
    },
  },
];

// Two copies of each listed card. The three packages overlap enough to keep the
// identity of the hero, but each swap changes at least ten profession cards.
const pair = (...ids: number[]) => ids.flatMap((id) => [id, id]);
export const builds: Build[] = [
  {
    hero: 'Claude',
    name: '粉色封禁信',
    style: '加费控制',
    plan: '用挂号信逼对手在掉血与加费之间选一项。对手手牌越积越多，就寄出「未读邮件 99+」。',
    mulligan: '留「请亲启」「心形投递箱」。已有投递箱就留一张「非常抱歉」。',
    combo:
      '投递箱已在线，2 费「致亲爱的你」打 2 并加费，2 费「非常抱歉」打 4。留 1 费让投递箱再打 2，合计 8 点。',
    counter: '先拆投递箱。加费回合可用普攻或技能过渡，控制手牌在 5 张以内。',
    core: ['Claude-32', 'Claude-33', 'Claude-34'],
    own: pair(21, 22, 31, 32, 33, 34, 35, 43, 44, 45),
    neutral: pair(1, 4, 12, 34, 37),
  },
  {
    hero: 'Claude',
    name: 'Claude Code 夜审',
    style: '拆机控场',
    plan: '用「打开终端」找 Agent。断电后触发「故障复现」，靠设备数量给「批准上线」增伤。',
    mulligan: '优先「打开终端」「Claude Code」「权限不足」。对方有伙伴时留「故障复现」。',
    combo:
      '花 1 费「权限不足」打满耐久护主设备，剩 2 耐久并断电。若没有其他护主，再花 1 费「故障复现」直接打角色 3 点。',
    counter: '在第二张主动牌结算前拆掉 Claude Code，或把拆机牌本身放在第二张。限制对手在线设备数。',
    core: ['Claude-36', 'Claude-37', 'Claude-38'],
    own: pair(21, 31, 33, 36, 37, 38, 39, 40, 41, 43),
    neutral: pair(1, 12, 18, 33, 34),
  },
  {
    hero: 'Claude',
    name: '等你回信',
    style: '追问反击',
    plan: '用小攻击和「申诉入口」试探应对。对方一回信，就用追问牌打伤害或补手牌。',
    mulligan: '留「请亲启」「已读回执」「你回我啦！」。有低费进攻牌时再留一张「最终通知」。',
    combo:
      '对手本轮已应对，花 1 费「你回我啦！」打 3 并回 1 血，再花 3 费「最终通知」连打 3 次 2 点，合计 9 点。',
    counter: '可承受的小伤尽量放行。等「最终通知」第一段才应对，后续两段不会临时加伤。',
    core: ['Claude-42', 'Claude-43', 'Claude-45'],
    own: pair(22, 31, 35, 36, 37, 42, 43, 44, 45, 46),
    neutral: pair(1, 3, 12, 17, 34),
  },
  {
    hero: 'Qwen',
    name: '伙伴护卫队',
    style: '护主修复',
    plan: '先让 Qwen3.5-27B 挡刀，再给阿里云和 Qwen3.8-27B 加上护主。让伙伴撑到下个回合，再发动集体攻击。',
    mulligan: '留「Qwen3.5-27B」「Qwen4-35B」。手里已有伙伴再留「今天你带队」或「加厚纸杯」。',
    combo:
      '两位 Qwen4-35B 在线时，花 2 费打出「盾牌齐推」造成 5 点伤害，再花 3 费发动奶茶雨，两位伙伴各打 2 点。',
    counter: '优先断电或一次拆掉伙伴，别让阿里云反复维修。护主挡不住技能和自动伤害。',
    core: ['Qwen-21', 'Qwen-23', 'Qwen-33'],
    own: pair(21, 22, 23, 31, 32, 33, 34, 35, 45, 46),
    neutral: pair(1, 12, 15, 31, 34),
  },
  {
    hero: 'Qwen',
    name: 'Qoder 工坊',
    style: '协同输出',
    plan: '夸克负责过牌，高德负责拆机。为 Qoder 留一格工位，每回合留 1 费让两位伙伴接单。',
    mulligan: '留「夸克」「Qoder」「联调成功」。遇到重设备牌组可留「高德」。',
    combo:
      '已有 Qoder 和一位在线伙伴，5 费时部署夸克，再用「联调成功」打 3、「并行派单」打 4。余 1 费让 Qoder 打 2。',
    counter:
      '护主保护不了 Qoder。第二位伙伴就位前拆掉它，能同时减少每回合输出和「并行派单」的伤害。',
    core: ['Qwen-36', 'Qwen-39', 'Qwen-40'],
    own: pair(21, 22, 31, 35, 36, 37, 38, 39, 40, 46),
    neutral: [1, 1, 7, 12, 12, 18, 31, 32, 34, 34],
  },
  {
    hero: 'Qwen',
    name: '全场奶茶我请',
    style: '补给消耗',
    plan: '饿了么负责回血，奶茶铺与 Qwen3.8-27B 共用余下的 1 费。伙伴被拆后用「洒了包赔」追回损失。',
    mulligan: '留「Qwen3.8-27B」「夸克」「楼下的奶茶铺」。对快攻再留「饿了么」。',
    combo:
      '奶茶铺和 Qwen3.8-27B 在线且自己损失至少 2 血，1 费「珍珠给双份」回 2 摸 1，3 费「您的外卖到了」打 5。留 1 费，两台各打 1。',
    counter: '先拆奶茶铺或给 Qwen3.8-27B 断电。对方满血时无法靠实际回血给「您的外卖到了」增伤。',
    core: ['Qwen-41', 'Qwen-43', 'Qwen-44'],
    own: pair(22, 31, 38, 40, 41, 42, 43, 44, 45, 46),
    neutral: pair(1, 4, 12, 19, 31),
  },
];
