import { z } from 'zod';
import { ANSWER_CHANCES } from '../../../shared/games/draw-guess/scoring.ts';
import type { BanterLevel } from '../../../shared/games/draw-guess/view.ts';
import {
  MAX_EXTRA_STROKES,
  MAX_FIRST_STROKES,
  sanitizeStrokes,
  type AiStroke,
} from './ai-strokes.ts';
import { LINE_MAX_CHARS } from './chat.ts';

/**
 * 你画我猜的模型提示词与输出结构。角色设定由模型驱动作为系统提示继承，
 * 这里只写游戏规则和本次任务。猜题人的提示词永远不含答案和别名。
 */

export const BANTER_RULES: Record<BanterLevel, string> = {
  0: '这局关闭了闲聊：say 一律留空，不要说话。',
  1: '吐槽档位：温和。以夸奖和自嘲为主，调侃时带善意。',
  2: '吐槽档位：损友。可以调侃画技、离谱的猜测、分数落后，点到为止。',
  3: '吐槽档位：毒舌。更直接、更敢接梗、敢回嘴，但仍然只针对游戏。',
};

export const BOTTOM_LINE = [
  '只吐槽游戏里的表现：画、猜测、分数、手速、补笔。',
  '不涉及外貌、身份、地域、现实隐私，不提与用户的私聊或相处记忆。',
  '不使用侮辱性和歧视性的词语。',
  `say 最多 ${LINE_MAX_CHARS} 个字，用你自己的口吻；档位是上限，按你的性格把握分寸。`,
].join('\n');

export interface PromptContext {
  /** 自己的显示名，以及桌上其他人的显示名。 */
  self: string;
  others: string[];
  banter: BanterLevel;
  /** 本局单轮作画时长（秒）。 */
  roundSeconds: number;
  scores: string;
  /** 本轮最近的已显示聊天，每行“名字：内容”。 */
  recentChat: string[];
  /** 这一轮的局面和自己的身份：谁在画、自己是什么状态，避免角色说错话。 */
  situation: string;
}

function header(context: PromptContext): string {
  return [
    `你正在和大家玩“你画我猜”。你是${context.self}，同桌：${context.others.join('、') || '无'}。`,
    `规则：画家画，其他人猜；每轮 ${context.roundSeconds} 秒，每人 ${ANSWER_CHANCES} 次答题机会，答错不扣分但消耗机会；越早答对分越高。`,
    `当前比分：${context.scores}`,
    `本轮局面：${context.situation}`,
    '说话前先看清本轮局面：只有画家在作画和补笔，猜题人不要说自己在画；已经猜对或出局的人不要再假装在猜。',
    BANTER_RULES[context.banter],
    BOTTOM_LINE,
    context.recentChat.length ? `最近的聊天：\n${context.recentChat.join('\n')}` : '最近没有聊天。',
  ].join('\n');
}

export const say = z.string().max(200).optional();

export const DRAW_RULES = [
  '画布 800 × 600，左上角是原点。按画画的顺序给出笔画：先整体轮廓，再主要特征，最后细节。',
  `控制在 12 到 30 笔，最多 ${MAX_FIRST_STROKES} 笔；每条 path 用 2 到 20 个点就够了，坐标取整数。不能写字、写拼音或写数字。`,
  '笔画类型：path 是折线，points 为绝对坐标 [x1,y1,x2,y2,...]，至少 2 个点；ellipse 和 rect 用外接框 x,y,w,h（w、h 至少 4），可以带 fill 填充色。',
  'color 和 fill 是六位十六进制颜色，size 是线宽 1 到 24。只有 ellipse 和 rect 能填色。',
  '画得让人能认出来，但别太直白；用线条表现特征。',
].join('\n');

export function drawPrompt(
  context: PromptContext,
  choices: readonly { answer: string; category: string }[],
): string {
  return [
    header(context),
    '',
    '这一轮你是画家。从下面三个词里选一个画出来（word 填序号 0、1 或 2）：',
    ...choices.map((choice, index) => `${index}. ${choice.answer}（${choice.category}）`),
    '',
    DRAW_RULES,
    'say 是你开画前在聊天区说的一句话（不能透露答案），可以留空。',
  ].join('\n');
}

export const drawOutputSchema = z.object({
  word: z.number().int().min(0).max(2),
  strokes: z.array(z.unknown()).min(1).max(MAX_FIRST_STROKES),
  say,
});

export function extraPrompt(
  context: PromptContext,
  input: { answer: string; hint: string; wrongGuesses: string[]; remaining: number },
): string {
  return [
    header(context),
    '',
    `这一轮你是画家，题目是“${input.answer}”。图片是现在的画面。`,
    `公开的提示：${input.hint}。大家猜错的答案：${input.wrongGuesses.join('、') || '还没有'}。还剩 ${Math.round(input.remaining)} 秒。`,
    `如果需要，可以在现有画面上补几笔关键特征（最多 ${MAX_EXTRA_STROKES} 笔，只加不擦）；觉得够清楚就不补。`,
    '不补时返回 {"add": false}；补时返回 {"add": true, "strokes": [...]}。',
    DRAW_RULES,
    'say 可以给一句提示或吐槽（不能说出答案），可以留空。',
  ].join('\n');
}

export const extraOutputSchema = z.object({
  add: z.boolean(),
  strokes: z.array(z.unknown()).max(MAX_EXTRA_STROKES).optional(),
  say,
});

export function guessPrompt(
  context: PromptContext,
  input: {
    hint: string;
    wrongGuesses: string[];
    chancesLeft: number;
    elapsed: number;
    painter: string;
  },
): string {
  return [
    header(context),
    '',
    `这一轮${input.painter}是画家，你是猜题人。图片是现在的画面（作画开始后第 ${Math.round(input.elapsed)} 秒）。`,
    `提示：${input.hint}。大家猜错的答案：${input.wrongGuesses.join('、') || '还没有'}。你还剩 ${input.chancesLeft} 次机会。`,
    '有把握就猜：返回 {"guess": "答案"}，答案只写词本身。没把握可以先观察：返回 {"pass": true}，不消耗机会。',
    '冲动还是谨慎，按你的性格来。不要重复别人猜错过的答案。',
    'say 是你在聊天区说的一句话，可以留空；不要在 say 里写你的猜测。',
  ].join('\n');
}

export const guessOutputSchema = z.object({
  guess: z.string().max(40).optional(),
  pass: z.boolean().optional(),
  say,
});

export function chatPrompt(
  context: PromptContext,
  input: { speaker: string; text: string },
): string {
  return [
    header(context),
    '',
    `${input.speaker}刚在聊天区说：“${input.text}”。你可以回一句，也可以不说话。`,
    '回复返回 {"say": "..."}；不说话返回 {"silent": true}。这里只能聊天，不能答题。',
  ].join('\n');
}

export const chatOutputSchema = z.object({
  say,
  silent: z.boolean().optional(),
});

export function remarkPrompt(
  context: PromptContext,
  input: { answer: string; summary: string },
): string {
  return [
    header(context),
    '',
    `这一轮结束了，答案是“${input.answer}”。${input.summary}`,
    '说一句赛后感想，返回 {"say": "..."}；不想说返回 {"silent": true}。',
  ].join('\n');
}

export const remarkOutputSchema = chatOutputSchema;

/** 把 zod 结构转成模型输出约束用的 JSON Schema。 */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}

export class InvalidStrokesError extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`笔画不合格：${detail}`);
    this.detail = detail;
  }
}

/** 校验模型给的笔画（第 1 步）：先宽松清洗，一笔都不剩才算不合格，原因附在重试里。 */
export function parseStrokes(value: unknown, max: number): AiStroke[] {
  const strokes = sanitizeStrokes(value, max);
  if (strokes.length === 0)
    throw new InvalidStrokesError(
      'strokes 里没有可用的笔画。path 需要 points（至少 2 个点），ellipse 和 rect 需要 x、y、w、h。',
    );
  return strokes;
}
