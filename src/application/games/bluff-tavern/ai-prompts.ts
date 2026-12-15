import { z } from 'zod';
import {
  FACE_COUNT,
  FACE_NAMES,
  FACES,
  MAX_LINE_CHARS,
  MAX_PLAY,
  WILD_COUNT,
} from '../../../shared/games/bluff-tavern/scoring.ts';
import { cardsLeft, type SeatKnowledge } from './knowledge.ts';

/**
 * 谎言监狱的模型提示词与输出结构。提示词只由 SeatKnowledge（单个座位能知道的信息）拼装，
 * 不直接读对局状态，所以别人的手牌、未翻开的牌面和没公开的案底上限进不了提示词。
 */

export interface PromptSeat {
  id: string;
  name: string;
}

export interface PromptMeta {
  seats: readonly PromptSeat[];
  gameIndex: number;
  gameCount: number;
}

const BOTTOM_LINE = [
  '只针对这局牌里的出牌、拍桌和表现说话，用你自己的口吻。',
  '不涉及外貌、身份、地域、现实隐私，不提与用户的私聊或相处记忆。',
  '不使用侮辱性和歧视性的词语。',
].join('\n');

function nameOf(meta: PromptMeta, id: string): string {
  return meta.seats.find((seat) => seat.id === id)?.name ?? id;
}

function rulesText(known: SeatKnowledge): string {
  const others = FACES.filter((face) => face !== known.game.wild)
    .map((face) => FACE_NAMES[face])
    .join('、');
  return [
    `规则：牌面是四位 AI。本局 ${FACE_NAMES[known.game.wild]} 是万用牌，只有 ${WILD_COUNT} 张，算作任何一种；${others} 各 ${FACE_COUNT} 张。`,
    '每轮定一位 AI。轮到你时，要么扣下 1 到 3 张、声称都是本轮的那位，要么拍桌翻开桌上最近的一手。',
    '翻开的牌里只要有一张既不是本轮的那位也不是万用牌，出牌的人受罚；全是真的，拍桌的人受罚。',
    '受罚盖一个嫌疑章，攒到自己的案底上限就被收押出局。上限在 2 到 5 之间，谁都不知道，包括你自己。最后留在桌上的人赢。',
    '本轮第一手不能拍桌；只剩你一个人手里有牌时只能拍桌。',
  ].join('\n');
}

function tableText(known: SeatKnowledge, meta: PromptMeta, stamps: Record<string, number>) {
  const { game } = known;
  const rows = meta.seats.map((seat) => {
    const stat = game.stats[seat.id];
    const jailed = game.jailed.includes(seat.id);
    const self = seat.id === known.seat ? '（你）' : '';
    const status = jailed
      ? `已被收押（上限 ${game.limits[seat.id] ?? '?'} 个章）`
      : `手里 ${cardsLeft(game, seat.id)} 张，${stamps[seat.id] ?? 0} 个章`;
    const record = stat
      ? `本局出过 ${stat.plays} 手，被拍 ${stat.challenged} 次其中被拆穿 ${stat.caught} 次，拍别人 ${stat.calls} 次拍中 ${stat.hits} 次`
      : '';
    return `- ${seat.name}${self}：${status}。${record}`;
  });
  return rows.join('\n');
}

function historyText(known: SeatKnowledge, meta: PromptMeta): string {
  const recent = known.history.slice(-6);
  if (recent.length === 0) return '本局还没有翻过牌。';
  return recent
    .map((item) => {
      const faces = item.faces.map((face) => FACE_NAMES[face]).join('、');
      const result = item.lie
        ? `${nameOf(meta, item.accused)} 吹牛被拆穿`
        : `${nameOf(meta, item.accused)} 说的是真的，${nameOf(meta, item.challenger)} 冤枉了人`;
      return `第 ${item.round} 轮（出 ${FACE_NAMES[item.target]}）：共 ${item.plays.length} 手，${nameOf(meta, item.challenger)} 拍了 ${nameOf(meta, item.accused)}，翻开是 ${faces}，${result}，${nameOf(meta, item.loser)} 受罚${item.jailed ? '并被收押' : ''}。`;
    })
    .join('\n');
}

function pileText(known: SeatKnowledge, meta: PromptMeta): string {
  const { game } = known;
  if (game.pile.length === 0) return '本轮桌上还没有牌。';
  return game.pile
    .map((entry, index) => {
      const line = game.lines.find((item) => item.id === entry.lineId);
      return `${index + 1}. ${nameOf(meta, entry.seat)} 扣下 ${entry.count} 张，声称都是 ${FACE_NAMES[game.target]}${line ? `，说：“${line.text}”` : ''}`;
    })
    .join('\n');
}

function handText(known: SeatKnowledge): string {
  const { game } = known;
  if (game.hand.length === 0) return '你手里没有牌了。';
  return game.hand
    .map((card) => {
      const honest = card.face === game.target || card.face === game.wild;
      return `${card.id}：${FACE_NAMES[card.face]}${honest ? '（算真牌）' : ''}`;
    })
    .join('\n');
}

/** 轮到角色出牌或拍桌。 */
export function turnPrompt(
  known: SeatKnowledge,
  meta: PromptMeta,
  options: { canPlay: boolean; canChallenge: boolean },
): string {
  const self = nameOf(meta, known.seat);
  const { game } = known;
  const choices = !options.canPlay
    ? '只剩你一个人手里有牌，这次只能拍桌：action 填 "challenge"。'
    : !options.canChallenge
      ? `本轮第一手，不能拍桌：action 填 "play"，cards 填 1 到 ${MAX_PLAY} 张你手里的牌编号。`
      : `二选一：action 填 "play" 并在 cards 填 1 到 ${MAX_PLAY} 张你手里的牌编号；或者 action 填 "challenge" 拍桌翻开上一手。`;
  return [
    `你正在和大家玩“谎言监狱”，一款说谎出牌的桌游。你是${self}。`,
    rulesText(known),
    BOTTOM_LINE,
    '',
    `当前局面：第 ${meta.gameIndex + 1} / ${meta.gameCount} 局，第 ${game.round} 轮，本轮要出的是 ${FACE_NAMES[game.target]}。`,
    '桌上的人：',
    tableText(known, meta, game.stamps),
    '',
    '本轮出过的牌：',
    pileText(known, meta),
    '',
    '之前几轮的翻牌：',
    historyText(known, meta),
    '',
    '你的手牌（编号：牌面）：',
    handText(known),
    '',
    '轮到你了。' + choices,
    '可以吹牛：把不是本轮那位的牌混进去扣下。别人手里有几张、谁爱吹牛、谁拍得准，都可以用来判断上一手是真是假。章越多越危险，被收押就出局。',
    `say 填一句出牌或拍桌时说的话，最多 ${MAX_LINE_CHARS} 个字，像真人坐在牌桌边那样说，可以虚张声势，不要直接说出自己扣下的真实牌面。字段里只放要说的话。`,
  ].join('\n');
}

/** 翻牌之后的一句反应。只给翻牌结果，不给罚的结果（放过还是收押），不剧透悬念。 */
export function reactionPrompt(known: SeatKnowledge, meta: PromptMeta): string {
  const reveal = known.game.reveal!;
  const self = known.seat;
  const faces = reveal.cards.map((card) => FACE_NAMES[card.face]).join('、');
  const role =
    self === reveal.accused
      ? reveal.lie
        ? '你刚才那一手被拆穿了，你要受罚。'
        : `你刚才那一手是真的，${nameOf(meta, reveal.challenger)} 冤枉了你，要受罚的是他。`
      : reveal.lie
        ? `你拍桌拍中了，${nameOf(meta, reveal.accused)} 要受罚。`
        : '你拍桌拍错了，那一手是真的，你要受罚。';
  return [
    `你正在和大家玩“谎言监狱”，一款说谎出牌的桌游。你是${nameOf(meta, self)}。`,
    BOTTOM_LINE,
    '',
    `${nameOf(meta, reveal.challenger)} 拍桌翻开了 ${nameOf(meta, reveal.accused)} 的一手，本轮要出的是 ${FACE_NAMES[known.game.target]}，翻开是 ${faces}。`,
    role,
    `你现在有 ${known.stampsBeforeReveal[self] ?? 0} 个嫌疑章。警官马上要来盖章，攒满上限会被收押，但谁都不知道上限。`,
    `say 填一句你此刻的反应，最多 ${MAX_LINE_CHARS} 个字，只放要说的话；不想说话时把 silent 设为 true。不要猜测或宣布自己会不会被收押。`,
  ].join('\n');
}

export const turnOutputSchema = z.object({
  action: z.enum(['play', 'challenge']),
  cards: z.array(z.string().max(16)).max(8).optional(),
  say: z.string().max(400).optional(),
});

export const reactionOutputSchema = z.object({
  say: z.string().max(400).optional(),
  silent: z.boolean().optional(),
});

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}
