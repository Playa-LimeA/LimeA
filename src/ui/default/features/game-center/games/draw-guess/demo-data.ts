/**
 * 占位前端用的演示数据：角色、题目、预先写好的笔画和对局脚本。
 * 接入后台后由对局状态与推送事件替换，界面组件不依赖这里的具体内容。
 */

/** 设计文档 5.1 的精简笔画结构，坐标基于 800 × 600 画布。 */
export type DemoStroke =
  | { type: 'path'; points: number[]; color: string; size: number; fill?: string }
  | {
      type: 'ellipse';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      size: number;
      fill?: string;
    }
  | {
      type: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      size: number;
      fill?: string;
    };

export interface DemoPlayer {
  id: string;
  name: string;
  initial: string;
  color: string;
  isUser?: boolean;
  /** 角色设定里的一句话，大厅座位上展示。 */
  tagline: string;
}

export interface DemoWord {
  answer: string;
  aliases: string[];
  category: string;
}

export type BanterLevel = 0 | 1 | 2 | 3;

export interface DemoEvent {
  at: number;
  from: string;
  kind: 'guess' | 'chat';
  /** `{answer}` 会替换为本轮答案。 */
  text: string;
  /** 闲聊需要的最低吐槽档位；答题不受档位影响。 */
  level?: BanterLevel;
}

export interface DemoRound {
  painterId: string;
  /** 画家是用户时由用户从 wordChoices 里选。 */
  word?: DemoWord;
  wordChoices?: DemoWord[];
  strokes?: DemoStroke[];
  /** 第 40 秒仍有人没答出时的补笔。 */
  extraStrokes?: DemoStroke[];
  events: DemoEvent[];
}

export const USER_ID = 'you';

export const DEMO_PLAYERS: DemoPlayer[] = [
  { id: USER_ID, name: '你', initial: '你', color: '#ff5d8f', isUser: true, tagline: '房主' },
  { id: 'aoi', name: '小葵', initial: '葵', color: '#ffb547', tagline: '画画认真，嘴上不饶人' },
  { id: 'jay', name: '阿杰', initial: '杰', color: '#4fd1c5', tagline: '手速第一，准确率随缘' },
  { id: 'mira', name: '米拉', initial: '米', color: '#9f8cff', tagline: '慢热，但一猜一个准' },
];

export const BANTER_SAMPLES: Record<BanterLevel, string> = {
  0: '角色只答题，不在聊天区说话。',
  1: '小葵：这条尾巴画得好认真，我猜到一半了！',
  2: '阿杰：这只猫是被门夹过吗，脸怎么是方的？',
  3: '米拉：画成这样，题目本人来了都得愣三秒。',
};

const INK = '#2b2b33';

function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number, steps = 18) {
  const points: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = from + ((to - from) * i) / steps;
    points.push(Math.round(cx + Math.cos(angle) * rx), Math.round(cy + Math.sin(angle) * ry));
  }
  return points;
}

const CAT: DemoStroke[] = [
  { type: 'ellipse', x: 270, y: 210, w: 260, h: 220, color: INK, size: 6, fill: '#ffe2b8' },
  { type: 'path', points: [292, 262, 318, 150, 372, 218], color: INK, size: 6, fill: '#ffe2b8' },
  { type: 'path', points: [428, 218, 482, 150, 508, 262], color: INK, size: 6, fill: '#ffe2b8' },
  { type: 'ellipse', x: 340, y: 296, w: 24, h: 32, color: INK, size: 4, fill: INK },
  { type: 'ellipse', x: 436, y: 296, w: 24, h: 32, color: INK, size: 4, fill: INK },
  {
    type: 'path',
    points: [388, 350, 412, 350, 400, 364, 388, 350],
    color: '#e8587a',
    size: 4,
    fill: '#ff8fab',
  },
  { type: 'path', points: [400, 364, 400, 380, 384, 392], color: INK, size: 4 },
  { type: 'path', points: [400, 380, 416, 392], color: INK, size: 4 },
  { type: 'path', points: [334, 360, 246, 344], color: INK, size: 3 },
  { type: 'path', points: [334, 376, 248, 390], color: INK, size: 3 },
  { type: 'path', points: [466, 360, 554, 344], color: INK, size: 3 },
  { type: 'path', points: [466, 376, 552, 390], color: INK, size: 3 },
];

const CAT_EXTRA: DemoStroke[] = [
  { type: 'path', points: [520, 400, 590, 430, 640, 400, 652, 340, 626, 300], color: INK, size: 7 },
  { type: 'path', points: [310, 418, 400, 440, 490, 418], color: '#e8587a', size: 8 },
];

const UMBRELLA: DemoStroke[] = [
  {
    type: 'path',
    points: [...arc(400, 300, 190, 150, Math.PI, Math.PI * 2, 24), 210, 300],
    color: INK,
    size: 6,
    fill: '#ff6b8b',
  },
  { type: 'path', points: arc(258, 300, 48, 22, 0, Math.PI, 8), color: INK, size: 5 },
  { type: 'path', points: arc(352, 300, 46, 22, 0, Math.PI, 8), color: INK, size: 5 },
  { type: 'path', points: arc(446, 300, 46, 22, 0, Math.PI, 8), color: INK, size: 5 },
  { type: 'path', points: arc(542, 300, 48, 22, 0, Math.PI, 8), color: INK, size: 5 },
  {
    type: 'path',
    points: [400, 150, 400, 470, ...arc(370, 470, 30, 30, 0, Math.PI, 8).slice(2)],
    color: INK,
    size: 7,
  },
];

const UMBRELLA_EXTRA: DemoStroke[] = [
  { type: 'path', points: [180, 110, 170, 140], color: '#4b8df8', size: 5 },
  { type: 'path', points: [620, 130, 610, 160], color: '#4b8df8', size: 5 },
  { type: 'path', points: [140, 360, 130, 390], color: '#4b8df8', size: 5 },
  { type: 'path', points: [660, 380, 650, 410], color: '#4b8df8', size: 5 },
];

const HOUSE: DemoStroke[] = [
  { type: 'rect', x: 250, y: 290, w: 300, h: 210, color: INK, size: 6, fill: '#ffe9a8' },
  {
    type: 'path',
    points: [226, 296, 400, 150, 574, 296, 226, 296],
    color: INK,
    size: 6,
    fill: '#e86a4f',
  },
  { type: 'rect', x: 372, y: 392, w: 60, h: 108, color: INK, size: 5, fill: '#9a6a43' },
  { type: 'rect', x: 280, y: 330, w: 62, h: 58, color: INK, size: 5, fill: '#bde4ff' },
  { type: 'path', points: [311, 330, 311, 388], color: INK, size: 3 },
  { type: 'path', points: [280, 359, 342, 359], color: INK, size: 3 },
];

const HOUSE_EXTRA: DemoStroke[] = [
  { type: 'rect', x: 480, y: 176, w: 40, h: 72, color: INK, size: 5, fill: '#e86a4f' },
  { type: 'path', points: [500, 170, 488, 146, 508, 126, 494, 100], color: '#8a8a99', size: 5 },
  { type: 'path', points: [120, 500, 680, 500], color: '#4caf6a', size: 7 },
];

export const DEMO_ROUNDS: DemoRound[] = [
  {
    painterId: 'aoi',
    word: { answer: '猫', aliases: ['小猫', '猫咪'], category: '动物' },
    strokes: CAT,
    extraStrokes: CAT_EXTRA,
    events: [
      { at: 5, from: 'jay', kind: 'guess', text: '月亮' },
      { at: 7, from: 'aoi', kind: 'chat', text: '月亮会长耳朵吗？', level: 2 },
      { at: 11, from: 'jay', kind: 'guess', text: '狐狸' },
      { at: 13, from: 'mira', kind: 'chat', text: '别急，胡子出来了。', level: 1 },
      { at: 19, from: 'mira', kind: 'guess', text: '猫' },
      { at: 24, from: 'jay', kind: 'chat', text: '阿杰的两次机会就这么交代了。', level: 3 },
      { at: 33, from: 'jay', kind: 'guess', text: '老虎' },
    ],
  },
  {
    painterId: USER_ID,
    wordChoices: [
      { answer: '西瓜', aliases: [], category: '水果' },
      { answer: '长颈鹿', aliases: [], category: '动物' },
      { answer: '火箭', aliases: [], category: '交通工具' },
    ],
    events: [
      { at: 6, from: 'jay', kind: 'guess', text: '球' },
      {
        at: 9,
        from: 'aoi',
        kind: 'chat',
        text: '这一笔很有想法，就是不知道是什么想法。',
        level: 2,
      },
      { at: 15, from: 'mira', kind: 'chat', text: '再画一点我就有底了。', level: 1 },
      { at: 21, from: 'aoi', kind: 'guess', text: '{answer}' },
      { at: 28, from: 'jay', kind: 'guess', text: '气球' },
      { at: 30, from: 'jay', kind: 'chat', text: '我宣布这题超纲。', level: 1 },
      { at: 37, from: 'mira', kind: 'guess', text: '{answer}' },
      { at: 52, from: 'jay', kind: 'guess', text: '{answer}' },
    ],
  },
  {
    painterId: 'jay',
    word: { answer: '雨伞', aliases: ['伞'], category: '日用品' },
    strokes: UMBRELLA,
    extraStrokes: UMBRELLA_EXTRA,
    events: [
      { at: 4, from: 'aoi', kind: 'guess', text: '蘑菇' },
      { at: 6, from: 'jay', kind: 'chat', text: '蘑菇？我画的明明很有设计感。', level: 1 },
      { at: 9, from: 'mira', kind: 'chat', text: '下面那根像拐杖。', level: 1 },
      { at: 14, from: 'aoi', kind: 'guess', text: '水母' },
      { at: 17, from: 'mira', kind: 'guess', text: '雨伞' },
      { at: 26, from: 'aoi', kind: 'chat', text: '我要是画成这样会先道歉。', level: 3 },
      { at: 44, from: 'aoi', kind: 'guess', text: '伞' },
    ],
  },
  {
    painterId: 'mira',
    word: { answer: '房子', aliases: ['房屋', '小屋'], category: '建筑' },
    strokes: HOUSE,
    extraStrokes: HOUSE_EXTRA,
    events: [
      { at: 5, from: 'jay', kind: 'guess', text: '帐篷' },
      { at: 8, from: 'aoi', kind: 'guess', text: '房子' },
      { at: 9, from: 'mira', kind: 'chat', text: '小葵你是不是偷看了。', level: 1 },
      { at: 15, from: 'jay', kind: 'chat', text: '我只看到一个三角形，冤。', level: 2 },
      { at: 23, from: 'jay', kind: 'guess', text: '房子' },
    ],
  },
];

/** 预计调用次数按设计文档第 8 节的 4 人局估算。 */
export const DEMO_ESTIMATED_CALLS = 64;
