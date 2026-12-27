import type { Spec } from './types.ts';
export const cards: Spec[] = [
  {
    id: 'Neutral-31',
    cost: 1,
    title: '机房检修',
    kind: '技巧',
    effect: '给耐久最低的己方设备恢复 2 点耐久。摸 1 张牌。',
    detail: '耐久相同优先左侧。没有设备也能摸牌。',
    score: (p) => (p.zone.some((d) => d.hp <= 1) ? 85 : 25),
    *resolve({ g, i, p, c }) {
      const d = [...p.zone].sort((a, b) => a.hp - b.hp)[0];
      if (d) g.repair(i, d, 2, c.title);
      yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-32',
    cost: 1,
    title: '种子轮融资',
    kind: '技巧',
    effect: '摸 2 张牌。下个自己回合少获得 1 点普通算力。',
    detail: '每次融资单独计数，最低减到 0，不影响算力上限。',
    score: (p) => (p.hand.length < 5 ? 60 : 10),
    *resolve({ g, i, p }) {
      p.marks['待还算力'] = (p.marks['待还算力'] || 0) + 1;
      g.log(i, '种子轮融资 · 下回合少 1 费');
      yield* g.draw(i, 2);
    },
  },
  {
    id: 'Neutral-33',
    cost: 1,
    title: '热插拔',
    kind: '硬件',
    effect: '【上线】摸 1 张牌。【报废】对敌方角色打 1 点。',
    score: (p) => (p.zone.length === 0 ? 57 : 24),
    *enter({ g, i }) {
      yield* g.draw(i);
    },
    *broken({ g, o, c }) {
      yield* g.damage(o, 1, c.title);
    },
  },
  {
    id: 'Neutral-34',
    cost: 1,
    title: '拆机回收',
    kind: '攻击',
    effect: '打 1 点。目标是设备或伙伴时改为打 3 点。',
    damage: 1,
    score: (_, q) => (q.zone.length ? 87 : 16),
    *resolve({ g, o, c, extra, target }) {
      yield* g.strike(o, (target ? 3 : 1) + extra, c.title, target);
    },
  },
  {
    id: 'Neutral-35',
    cost: 2,
    title: '容灾备机',
    kind: '设备',
    effect: '【护主】【报废】摸 1 张牌。',
    score: (p) => (p.hp <= 9 ? 96 : 55),
    guard: true,
    *broken({ g, i }) {
      yield* g.draw(i);
    },
  },
  {
    id: 'Neutral-36',
    cost: 2,
    title: '批处理',
    kind: '架构',
    effect: '【限次 3】【闲时 1】摸 1 张牌。',
    uses: 3,
    score: (p) => (p.hand.length < 6 ? 51 : 14),
    *idle({ g, i, p, self }) {
      if (p.ap >= 1) {
        g.use(i, self, '闲时摸牌');
        yield* g.draw(i);
      }
    },
  },
  {
    id: 'Neutral-37',
    cost: 2,
    title: '高峰限流',
    kind: 'Agent',
    effect: '【监听 2】对敌方角色打 1 点。',
    score: (_, q) => (q.id === 'Gemini' || q.id === 'GLM' ? 64 : 46),
    *watch({ g, o, c }) {
      yield* g.damage(o, 1, c.title);
    },
  },
  {
    id: 'Neutral-38',
    cost: 2,
    title: '峰值请求',
    kind: '攻击',
    effect: '打 2 点。若本回合已花过临时算力，改为打 4 点。',
    detail: '支付这张牌用掉的临时算力也算。',
    damage: (p) => (p.temp['已花临时'] || p.bonus ? 4 : 2),
    score: (p) => (p.temp['已花临时'] || p.bonus ? 84 : 35),
    *resolve({ g, o, p, c, extra, target }) {
      yield* g.strike(o, (p.temp['已花临时'] ? 4 : 2) + extra, c.title, target);
    },
  },
];
