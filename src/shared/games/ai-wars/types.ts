import type { Hero, Fighter, Card, Duel, Device, Seat, Flow } from './engine.ts';
export type Context = {
  g: Duel;
  p: Fighter;
  q: Fighter;
  i: Seat;
  o: Seat;
  c: Card;
  extra: number;
  target?: Device | undefined;
};
export type Action = (ctx: Context) => Flow | void;
export type Trigger = (ctx: Context & { self: Device }) => Flow | void;
export type Spec = {
  id: string; // DeepSeek-31, etc. owner determined from prefix
  cost: number;
  title: string;
  kind: '攻击' | '技巧' | '小模型' | '产品' | '硬件' | '设备' | '架构' | 'Agent' | '任务';
  effect: string;
  detail?: string;
  // AI: estimated damage BEFORE the card is played, no H100. score 40 basic, 65 good, 85 core, 0 hold.
  damage?: number | ((p: Fighter, q: Fighter) => number);
  score?: number | ((p: Fighter, q: Fighter) => number);
  can?: (p: Fighter, q: Fighter) => string; // '' allowed
  resolve?: Action; // 攻击、技巧
  guard?: boolean; // 以下专供运行区
  uses?: number; // 手动 yield* 不需要，调用 g.use(i,self,'说明') 消耗一次
  enter?: Trigger; // 上线
  idle?: Trigger; // 回合末；检查 p.ap >=N 由你写
  broken?: Trigger; // 报废
  watch?: Trigger; // 监听2，p=设备主人，q=敌方
  countdown?: number; // 本方回合开始，设备在线时减 1
  complete?: Trigger; // 倒计时清零，任务离场后执行
  start?: Trigger; // 己方回合开始
};
export type Build = {
  hero: Hero;
  name: string; // e.g. 夜班食堂
  style: string; // e.g. 续航反击
  plan: string; // 玩法与取胜思路
  mulligan: string; // 留牌建议
  combo: string; // 含牌名和具体数字的示例
  counter: string; // 弱点，怎么应对
  core: string[]; // 三张代表卡id
  own: number[]; // 专属牌编号，自动补零并加角色前缀
  neutral: number[]; // 通用牌编号，与专属牌合计 30 张
};
