import { z } from 'zod';
import type { BanterLevel } from '../../../shared/games/draw-guess/view.ts';
import { BANTER_RULES, BOTTOM_LINE, DRAW_RULES, say } from './ai-prompts.ts';
import { MAX_FIRST_STROKES } from './ai-strokes.ts';
import { MAX_GUESS_CHARS } from './rules.ts';

/**
 * 接龙模式的提示词与输出结构。猜的一棒永远只给画，不给词、字数、类别和任何提示；
 * 投票的提示词同样不含任何词。
 */

export interface ChainPromptContext {
  self: string;
  others: string[];
  banter: BanterLevel;
  /** 单轮作画时长（秒）。 */
  roundSeconds: number;
  /** 第几轮、共几轮（从 0 开始）。 */
  round: number;
  rounds: number;
  /** 本局最近的已显示聊天，每行“名字：内容”。 */
  recentChat: string[];
}

function header(context: ChainPromptContext): string {
  return [
    `你正在和大家玩“你画我猜”的接龙玩法。你是${context.self}，同桌：${context.others.join('、') || '无'}。`,
    '规则：每个人各起一个词，所有的词同时在桌上往下传。每一轮里每个人都拿到一条链：画的一轮照着词作画，猜的一轮只看上一位的画猜一个词，猜出的词再交给下一位去画。',
    '每个人只看得到自己这一棒拿到的东西，看不到别的链，也看不到更早的内容。最后大家一起回看每一条链，看一个词被画歪、猜歪成什么样。',
    `现在是第 ${context.round + 1} 轮，共 ${context.rounds} 轮。`,
    BANTER_RULES[context.banter],
    BOTTOM_LINE,
    context.recentChat.length ? `最近的聊天：\n${context.recentChat.join('\n')}` : '最近没有聊天。',
  ].join('\n');
}

/** 按给定的词作画。接龙里词是上一棒传下来的，不给选择。 */
export function chainDrawPrompt(context: ChainPromptContext, input: { word: string }): string {
  return [
    header(context),
    '',
    `这一棒你来画，题目是“${input.word}”。照这个词画，不要改成别的东西。`,
    `你有 ${context.roundSeconds} 秒作画时间。`,
    '',
    DRAW_RULES,
    'say 是你开画前在聊天区说的一句话（不能透露题目），可以留空。',
  ].join('\n');
}

export const chainDrawOutputSchema = z.object({
  strokes: z.array(z.unknown()).min(1).max(MAX_FIRST_STROKES),
  say,
});

/** 看画猜词。没有字数、类别和任何提示，也不能跳过：必须给一个词。 */
export function chainGuessPrompt(context: ChainPromptContext, input: { painter: string }): string {
  return [
    header(context),
    '',
    `这一棒你来猜。图片是${input.painter}上一棒画的画，你只能看到这幅画，没有任何提示。`,
    `看图写一个词，返回 {"guess": "词"}，最多 ${MAX_GUESS_CHARS} 个字，只写词本身。`,
    '必须给一个词，不能跳过也不能留空。看不出来就按你最直觉的理解写，猜歪了正是接龙的乐趣。',
    'say 是你在聊天区说的一句话，可以留空；不要在 say 里写你猜的词。',
  ].join('\n');
}

export const chainGuessOutputSchema = z.object({
  guess: z.string().min(1).max(40),
  say,
});

/** 给链上的一幅画投票。提示词里不含任何词，避免泄题。 */
export function chainVotePrompt(context: ChainPromptContext, input: { painter: string }): string {
  return [
    header(context),
    '',
    `这一局的链已经走完了，现在大家一起回看。图片是${input.painter}画的一幅画。`,
    '你觉得这幅画画得好、够传神或者够好笑，就点个赞：返回 {"like": true}；觉得一般就返回 {"like": false}。',
    '按你自己的眼光和性格来，不用照顾面子，也不必凑数。',
    'say 是你对这幅画的一句点评，点赞时可以写，最多一句，可以留空。',
  ].join('\n');
}

export const chainVoteOutputSchema = z.object({
  like: z.boolean(),
  say,
});

/** 回一句用户在聊天区说的话。接龙里聊天不参与答题。 */
export function chainChatPrompt(
  context: ChainPromptContext,
  input: { speaker: string; text: string },
): string {
  return [
    header(context),
    '',
    `${input.speaker}刚在聊天区说：“${input.text}”。你可以回一句，也可以不说话。`,
    '回复返回 {"say": "..."}；不说话返回 {"silent": true}。这里只能聊天，不能答题，也不要提你这一棒的内容。',
  ].join('\n');
}

export const chainChatOutputSchema = z.object({
  say,
  silent: z.boolean().optional(),
});
