import type { Spec, Build } from './types.ts';
import type { Fighter } from './engine.ts';

const covering = (p: Fighter) => p.zone.some((d) => d.guard && !d.offline && d.hp > 0);
const task = (p: Fighter) => p.zone.find((d) => d.card.id === 'GLM-09' && !d.offline && d.hp > 0);
const guardHit = (p: Fighter) => (covering(p) ? 3 : 1);
const cacheHit = (p: Fighter) => (p.cache >= 2 ? 3 : 1);
const bargain = (p: Fighter) => (p.hp <= 12 ? 4 : 2);
const ready = (p: Fighter) => (p.stock >= 4 ? 3 : 1);
const recheck = (p: Fighter) => (p.temp['交叉验证'] ? 3 : 1);

export const cards: Spec[] = [
  {
    id: 'DeepSeek-31',
    title: '护食',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。己方有在线的【护主】单位时，改为打 3 点。',
    damage: guardHit,
    score: (p) => (covering(p) ? 76 : 17),
    *resolve({ g, p, o, c, extra, target }) {
      yield* g.strike(o, guardHit(p) + extra, c.title, target);
    },
  },
  {
    id: 'DeepSeek-32',
    title: '吃完再说',
    kind: '技巧',
    cost: 1,
    effect: '回复 1 点生命。若你还有欠账，改为回复 3 点。',
    detail: '实际回复仍能抵掉等量欠账，照常获得饭票。',
    score: (p) => (p.hp >= 20 ? 0 : p.debt ? 95 : 47),
    *resolve({ g, p, i, c }) {
      yield* g.heal(i, p.debt ? 3 : 1, c.title);
    },
  },
  {
    id: 'DeepSeek-33',
    title: '压缩饭盒',
    kind: '硬件',
    cost: 1,
    effect: '【上线】获得 1 点缓存，上限 4 点。【报废】摸 1 张牌。',
    score: (p) => (p.cache < 4 ? 66 : 8),
    enter({ g, p, i, c }) {
      p.cache = Math.min(4, p.cache + 1);
      g.log(i, c.title + ' · 缓存 ' + p.cache + '/4');
    },
    *broken({ g, i }) {
      yield* g.draw(i);
    },
  },
  {
    id: 'DeepSeek-34',
    title: '缓存命中',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若你有至少 2 点缓存，改为打 3 点。',
    detail: '只检查余额，不消耗缓存。',
    damage: cacheHit,
    score: (p) => (p.cache >= 2 ? 92 : 13),
    *resolve({ g, p, o, c, extra, target }) {
      yield* g.strike(o, cacheHit(p) + extra, c.title, target);
    },
  },
  {
    id: 'DeepSeek-35',
    title: '冷启动',
    kind: '技巧',
    cost: 2,
    effect: '获得 2 点缓存，上限 4 点。摸 1 张牌。',
    detail: '可以先花已有的缓存抵扣这张牌的费用，再获得新缓存。',
    score: (p) => (p.cache <= 1 ? 78 : p.cache <= 3 ? 48 : 12),
    *resolve({ g, p, i, c }) {
      p.cache = Math.min(4, p.cache + 2);
      g.log(i, c.title + ' · 缓存 ' + p.cache + '/4');
      yield* g.draw(i);
    },
  },
  {
    id: 'DeepSeek-36',
    title: '一鱼两吃',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。若你有缓存，花 1 点缓存回复 2 点生命。',
    detail: '满血时也会消耗缓存。只有实际回复能获得饭票。',
    damage: 2,
    score: (p) => (p.cache && p.hp <= 18 ? 73 : 28),
    *resolve({ g, p, i, o, c, extra, target }) {
      yield* g.strike(o, 2 + extra, c.title, target);
      if (g.winner === null && p.cache) {
        p.cache--;
        g.log(i, c.title + ' · 消耗 1 点缓存');
        yield* g.heal(i, 2, c.title);
      }
    },
  },
  {
    id: 'DeepSeek-37',
    title: '自掏腰包',
    kind: '技巧',
    cost: 1,
    effect: '失去 1 点生命，摸 2 张牌。至少 2 血才可打出。',
    can: (p) => (p.hp >= 2 ? '' : '至少需要 2 点生命'),
    score: (p) => (p.hp <= 4 || p.hand.length >= 9 ? 0 : p.hp === 13 ? 82 : 49),
    *resolve({ g, p, i, c }) {
      if (p.hp < 2) return;
      yield* g.loss(i, 1, c.title, true);
      if (g.winner === null) yield* g.draw(i, 2);
    },
  },
  {
    id: 'DeepSeek-38',
    title: '全网最低价',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。若你的生命不超过 12，改为打 4 点。',
    damage: bargain,
    score: (p) => (p.hp <= 12 ? 93 : 31),
    *resolve({ g, p, o, c, extra, target }) {
      yield* g.strike(o, bargain(p) + extra, c.title, target);
    },
  },
  {
    id: 'DeepSeek-39',
    title: '价格战',
    kind: '设备',
    cost: 1,
    effect: '【监听 2】若你的生命少于对手，对敌方角色打 2 点。',
    detail: '在对方第二张主动牌全部结算后比较双方生命。',
    score: (p, q) => (p.hp <= q.hp ? 66 : 29),
    *watch({ g, p, o, q, c }) {
      if (p.hp < q.hp) yield* g.damage(o, 2, c.title);
    },
  },
  {
    id: 'GLM-31',
    title: '灵光一闪',
    kind: '技巧',
    cost: 1,
    effect: '获得 1 点思考。若由此达到 6 点，摸 1 张牌。',
    detail: '已有 6 点思考时，这张牌不会再让你摸牌。',
    score: (p) => (p.stock === 5 ? 117 : p.stock >= 6 || p.ulted ? 0 : 55),
    *resolve({ g, p, i, c }) {
      if (p.stock >= 6) return;
      p.stock++;
      g.log(i, c.title + ' · 思考 ' + p.stock + '/6');
      if (p.stock === 6) yield* g.draw(i);
    },
  },
  {
    id: 'GLM-32',
    title: '我有头绪了',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若你有至少 4 点思考，改为打 3 点。',
    detail: '发动大思考会用光思考，留意出牌顺序。',
    damage: ready,
    score: (p) => (p.stock >= 4 ? 84 : p.ulted ? 29 : 9),
    *resolve({ g, p, o, c, extra, target }) {
      yield* g.strike(o, ready(p) + extra, c.title, target);
    },
  },
  {
    id: 'GLM-33',
    title: '请勿打扰',
    kind: '设备',
    cost: 2,
    effect: '【护主】【报废】获得 1 点思考，上限 6 点。',
    guard: true,
    score: (p) => (task(p) || p.hp <= 10 ? 90 : 61),
    broken({ g, p, i, c }) {
      p.stock = Math.min(6, p.stock + 1);
      g.log(i, c.title + ' · 思考 ' + p.stock + '/6');
    },
  },
  {
    id: 'GLM-34',
    title: '题目呢？',
    kind: '技巧',
    cost: 1,
    effect: '从牌库取出第一张「长程推理」加入手牌。找不到则摸 1 张牌。',
    detail: '其余牌保留原顺序。',
    score: (p) =>
      p.zone.some((d) => d.card.id === 'GLM-09') || p.hand.some((c) => c.id === 'GLM-09') ? 26 : 95,
    *resolve({ g, p, i, c }) {
      const index = p.pile.findIndex((card) => card.id === 'GLM-09');
      if (index < 0) {
        yield* g.draw(i);
        return;
      }
      p.hand.push(...p.pile.splice(index, 1));
      g.log(i, c.title + ' · 取出「长程推理」');
    },
  },
  {
    id: 'GLM-35',
    title: '过程分',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。若己方「长程推理」在线，改为打 2 点并为它恢复 1 点耐久。',
    damage: (p) => (task(p) ? 2 : 1),
    score: (p) => (task(p) ? 73 : 16),
    *resolve({ g, p, i, o, c, extra, target }) {
      const d = task(p);
      yield* g.strike(o, (d ? 2 : 1) + extra, c.title, target);
      if (d && g.winner === null) g.repair(i, d, 1, c.title);
    },
  },
  {
    id: 'GLM-36',
    title: '验算通过',
    kind: '技巧',
    cost: 2,
    effect: '使己方在线的「长程推理」额外前进 1 格。摸 1 张牌。',
    detail: '本回合首张成功结算的技巧还会推进 1 格。没有在线任务也能摸牌。',
    score: (p) => (task(p) ? 94 : 6),
    *resolve({ g, i, c }) {
      yield* g.progress(i, c.title);
      if (g.winner === null) yield* g.draw(i);
    },
  },
  {
    id: 'GLM-37',
    title: '交叉验证',
    kind: '攻击',
    cost: 1,
    effect: '打 1 点。本回合从第二次结算「交叉验证」起，改为打 3 点。',
    detail: '【复算】也算一次结算，打出第二张同名牌同样有效。',
    damage: (p) => (p.copy && !p.temp['交叉验证'] ? 2 : recheck(p)),
    score: (p) =>
      p.copy || p.temp['交叉验证']
        ? 82
        : p.hand.filter((c) => c.id === 'GLM-37').length > 1
          ? 54
          : 16,
    *resolve({ g, p, o, c, extra, target }) {
      const n = recheck(p);
      p.temp['交叉验证'] = (p.temp['交叉验证'] || 0) + 1;
      yield* g.strike(o, n + extra, c.title, target);
    },
  },
  {
    id: 'GLM-38',
    title: '挑错',
    kind: '攻击',
    cost: 2,
    effect: '打 2 点。目标是运行区单位时改为打 3 点，击毁它后摸 1 张牌。',
    detail: '【复算】的原目标已经被击毁时，不会再打一次。',
    damage: 2,
    score: (_, q) => (q.zone.some((d) => d.guard && !d.offline) ? 91 : 38),
    *resolve({ g, i, o, c, extra, target }) {
      yield* g.strike(o, (target ? 3 : 2) + extra, c.title, target);
      if (target && target.hp === 0 && g.winner === null) yield* g.draw(i);
    },
  },
  {
    id: 'GLM-39',
    title: '逆向验证',
    kind: '技巧',
    cost: 1,
    effect: '花 2 点思考，本回合下一张攻击牌获得【复算】。每回合限一次。',
    detail: '不能与已有的复算叠加。若技巧被取消，不扣思考。',
    can: (p) => (p.copy ? '已有待用复算' : p.stock < 2 ? '需要 2 点思考' : ''),
    score: (p) => (p.hand.some((c) => c.kind === '攻击' && c.cost + 1 <= p.energy) ? 87 : 0),
    resolve({ g, p, i, c }) {
      p.stock -= 2;
      p.copy = true;
      g.log(i, c.title + ' · 消耗 2 点思考，下一张攻击复算');
    },
  },
];

export const builds: Build[] = [
  {
    hero: 'DeepSeek',
    name: '食堂保卫战',
    style: '护主回血',
    plan: '让饭盆挡住攻击，借「护食」赚伤害。把大伤害先记账，轮到自己再用回血抵账、攒票反击。',
    mulligan: '留「不锈钢饭盆」「先记账」和一张低费攻击。有先记账再留「吃完再说」。',
    combo:
      '17 血、欠账 3 点、3 张饭票时，用 4 费打「吃完再说」「趁热吃」「光盘行动」。回满抵清欠账，后两张分别打 3、7 点。',
    counter: '先断电再拆饭盆可阻止报废送票。留「请求超时」卡住还债当回合的回血。',
    core: ['DeepSeek-14', 'DeepSeek-32', 'DeepSeek-05'],
    own: [1, 1, 2, 2, 3, 4, 5, 5, 6, 6, 8, 8, 11, 13, 13, 14, 14, 31, 32, 32],
    neutral: [1, 1, 7, 12, 12, 18, 19, 31, 34, 35],
  },
  {
    hero: 'DeepSeek',
    name: '错峰推理',
    style: '缓存变现',
    plan: '用压缩饭盒和 DeepInfer 建缓存。先靠余额打「缓存命中」，再选花缓存回血，或攒到 4 点给「成本击穿」。',
    mulligan:
      '留「压缩饭盒」「DeepInfer」「冷启动」。已有缓存来源时留「缓存命中」，把第二张成本击穿换走。',
    combo:
      '有 2 点缓存和 5 费时，先「缓存命中」打 3。花 1 缓存抵扣「冷启动」，剩 3 缓存、3 费。「成本击穿」再打 8，合计 11 点。',
    counter:
      '趁 DeepInfer 刚部署时拆掉。已经存下的缓存仍能用，看到 3 点以上就留应对给「成本击穿」。',
    core: ['DeepSeek-10', 'DeepSeek-35', 'DeepSeek-12'],
    own: [2, 5, 5, 8, 8, 10, 10, 11, 12, 12, 14, 14, 33, 33, 34, 34, 35, 35, 36, 36],
    neutral: [1, 1, 12, 12, 15, 18, 31, 31, 34, 36],
  },
  {
    hero: 'DeepSeek',
    name: '先跑再付费',
    style: '卖血抢攻',
    plan: '用生命换手牌和伤害，压到 12 血就先出「全网最低价」，再回血。让「价格战」惩罚连打两张的对手。',
    mulligan: '找「极限降本」「价格战」「自掏腰包」。对快攻留一张饭盆，别同时留两张卖血牌。',
    combo:
      '14 血、3 费时先打「极限降本」，自己到 12 血并打 3 点。跟上「全网最低价」再打 4，合计 7 点。',
    counter: '看到她主动降到 12 血时留好爆发。先用技能和普攻压血，避免白送「价格战」的监听伤害。',
    core: ['DeepSeek-09', 'DeepSeek-38', 'DeepSeek-39'],
    own: [1, 2, 2, 3, 3, 6, 8, 8, 9, 9, 14, 31, 33, 33, 36, 37, 37, 38, 38, 39],
    neutral: [1, 1, 3, 3, 4, 4, 17, 17, 18, 32],
  },
  {
    hero: 'GLM',
    name: '一句在吗',
    style: '思考爆发',
    plan: '留普通算力攒思考，等 6 点后开「雷霆大思考！」。先拆护主，再让关键攻击复算，两次命中同一个目标。',
    mulligan:
      '留「等一下，我再想想」「分步推导」「ZCode」。如果已有「在。」，保留一张「请再检查一遍」。',
    combo:
      '6 思考开技能得到 6 临时算力。花 2 费「请再检查一遍」再花 4 费打「在。」，无人干扰时连续打两次 8 点。',
    counter: '对手快满思考时提前部署护主。用「请求超时」逼她给复算多交 1 费，或留应对扛住第一段。',
    core: ['GLM-31', 'GLM-03', 'GLM-11'],
    own: [1, 1, 2, 3, 3, 4, 4, 5, 5, 6, 7, 10, 11, 11, 12, 31, 31, 32, 32, 33],
    neutral: [1, 1, 7, 7, 12, 12, 15, 18, 34, 38],
  },
  {
    hero: 'GLM',
    name: '后台跑一晚',
    style: '任务推进',
    plan: '用「题目呢？」找到长程推理。让「请勿打扰」挡住打脸，用「过程分」修任务。余下 2 费时考虑留给后台验算。',
    mulligan:
      '先找「长程推理」或「题目呢？」。有任务就留「过程分」「请勿打扰」，后手可留「后台验算」。',
    combo:
      '长程推理在线且已有 3 格时，花 2 费让「验算通过」成为本回合首张成功结算的技巧。额外推进 1 格，常规再进 1 格，满 5 打 7。',
    counter:
      '护主不能挡住对任务本身的攻击。趁进度低时拆任务，或让 GLM 本人单次实际受伤至少 2 点使进度倒退。',
    core: ['GLM-09', 'GLM-13', 'GLM-36'],
    own: [4, 4, 6, 7, 7, 9, 9, 11, 11, 13, 13, 33, 33, 34, 34, 35, 35, 36, 36, 38],
    neutral: [1, 1, 4, 4, 12, 12, 31, 34, 38, 38],
  },
  {
    hero: 'GLM',
    name: '我再验一遍',
    style: '复算连打',
    plan: '把思考换成低费复算，不必等到 6 点。对方有护主先用「挑错」拆掉，再连打「交叉验证」，逼出应对后接「反证法」。',
    mulligan: '留「灵光一闪」「分步推导」「交叉验证」。面对千问优先留「挑错」，再找「逆向验证」。',
    combo:
      '有 2 思考、3 费时先「逆向验证」，再连续打两张「交叉验证」。第一张结算两次，打 1 加 3，第二张再打 3，共 7 点。',
    counter: '用残血护主接住复算，原目标被拆掉后额外结算落空。尽量把减伤留给后面的 3 点。',
    core: ['GLM-39', 'GLM-37', 'GLM-38'],
    own: [1, 2, 3, 3, 4, 4, 5, 7, 7, 8, 31, 31, 32, 32, 37, 37, 38, 38, 39, 39],
    neutral: [1, 1, 4, 4, 12, 12, 17, 17, 38, 38],
  },
];
