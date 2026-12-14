import { z } from 'zod';
import { roundLimit, undercoverCount } from '../../../shared/games/undercover/scoring.ts';
import {
  MAX_DESCRIBE_CHARS,
  MAX_REASON_CHARS,
  MAX_STATEMENT_CHARS,
  MAX_TIE_CHARS,
  seatOf,
  wordOf,
  type LogEntry,
  type MatchState,
} from './rules.ts';

/**
 * 谁是卧底的模型提示词与输出结构。
 * 每位角色只看到自己的词与本局公开信息，后台拼装部分绝不含另一个词和未公布身份。
 */

const BOTTOM_LINE = [
  '只针对游戏里的描述、发言和投票表现讨论，用你自己的口吻自然说话。',
  '不涉及外貌、身份、地域、现实隐私，不提与用户的私聊或相处记忆。',
  '不使用侮辱性和歧视性的词语。',
].join('\n');

export interface UndercoverPromptParts {
  /** 后台拼装的规则、局面与自己的词（绝不含另一个词和未公布身份）。 */
  systemContext: string;
  /** 本局公开发生过的描述、发言、公开投票和出局信息。 */
  publicHistory: string;
  /** 本次调用的具体任务说明。 */
  task: string;
}

function formatRole(role: 'civilian' | 'undercover'): string {
  return role === 'undercover' ? '卧底' : '平民';
}

function formatPublicHistory(state: MatchState): string {
  const { game } = state;
  if (game.log.length === 0) return '本局还没有人发言。';
  const name = (id: string) => state.seats.find((s) => s.id === id)?.name ?? id;
  const byRound = new Map<number, LogEntry[]>();
  for (const entry of game.log) {
    const list = byRound.get(entry.round) ?? [];
    list.push(entry);
    byRound.set(entry.round, list);
  }
  const sections: string[] = [];
  for (const [round, entries] of byRound) {
    const lines: string[] = [`【第 ${round + 1} 轮】`];
    for (const entry of entries) {
      if (entry.kind === 'describe')
        lines.push(`描述 · ${name(entry.seat)}：${entry.text ?? '（没想好）'}`);
      else if (entry.kind === 'statement')
        lines.push(`发言 · ${name(entry.seat)}：${entry.text ?? '（跳过发言）'}`);
      else if (entry.kind === 'tie')
        lines.push(`平票补充 · ${name(entry.seat)}：${entry.text ?? '（没想好）'}`);
      else if (entry.kind === 'vote') {
        const target = entry.target ? `投给 ${name(entry.target)}` : '弃权';
        const reason = entry.text ? `（理由：${entry.text}）` : '';
        lines.push(`投票 · ${name(entry.seat)} ${target}${reason}`);
      } else if (entry.kind === 'tied')
        lines.push(`结果：${entry.seats.map(name).join('、')} 平票`);
      else if (entry.kind === 'out')
        lines.push(`结果：${name(entry.seat)} 出局，公布身份是【${formatRole(entry.role)}】`);
      else lines.push('结果：本轮无人出局');
    }
    sections.push(lines.join('\n'));
  }
  return sections.join('\n');
}

function buildContext(state: MatchState, seatId: string): Omit<UndercoverPromptParts, 'task'> {
  const self = seatOf(state, seatId);
  const { game } = state;
  const ownWord = wordOf(game, seatId);
  const aliveNames = game.alive.map((id) => seatOf(state, id).name);
  const outEntries = Object.entries(game.out).map(
    ([id, info]) => `${seatOf(state, id).name}（已出局，身份：${formatRole(info.role)}）`,
  );
  const systemContext = [
    `你正在和大家玩“谁是卧底”。你是${self.name}。`,
    `规则：共 ${state.seats.length} 人，本局有 ${undercoverCount(state.seats.length)} 个卧底，最多打 ${roundLimit(state.seats.length)} 轮。每轮依次描述、发言、投票，得票最多者出局。`,
    `当前局面：第 ${game.index + 1} / ${state.gameCount} 局，第 ${game.round + 1} 轮。存活：${aliveNames.join('、')}。${outEntries.length ? `已出局：${outEntries.join('，')}。` : '目前无人出局。'}`,
    `你的词是：“${ownWord}”。你不知道自己是不是卧底，也不知道另一个词是什么，要从大家的描述和发言里自己推断。`,
    `铁律：任何时候都绝对不能直接说出你的词“${ownWord}”。`,
    BOTTOM_LINE,
  ].join('\n');
  return {
    systemContext,
    publicHistory: formatPublicHistory(state),
  };
}

export function assemblePrompt(parts: UndercoverPromptParts): string {
  return [parts.systemContext, '', '本局已公开记录：', parts.publicHistory, '', parts.task].join(
    '\n',
  );
}

export function describePromptParts(
  state: MatchState,
  seatId: string,
  stage: 'describe' | 'tie',
): UndercoverPromptParts {
  const base = buildContext(state, seatId);
  const max = stage === 'tie' ? MAX_TIE_CHARS : MAX_DESCRIBE_CHARS;
  const task =
    stage === 'tie'
      ? [
          `你正处于平票补充阶段（平票座位：${state.game.tied.map((id) => seatOf(state, id).name).join('、')}）。`,
          `请再补充一句描述你手里词的特征，最多 ${max} 个字，不能重复你之前说过的话，绝对不能出现你自己的词。`,
          '把这句话本身填进 text 字段，字段里只放要说的话，不要再写 JSON 或字段名。',
        ].join('\n')
      : [
          `现在轮到你描述自己的词（最多 ${max} 个字）。`,
          '像真人一样说一个具体但不过分直白的特征，不要照抄别人已经说过的句子；如果你怀疑自己可能是卧底，可以说得含糊些、尽量贴近大家的描述方向。',
          `绝对不能说出你自己的词。一句话说完，不要超过 ${max} 个字。`,
          '把这句话本身填进 text 字段，字段里只放要说的话，不要再写 JSON 或字段名。',
        ].join('\n');
  return { ...base, task };
}

export function statementPromptParts(state: MatchState, seatId: string): UndercoverPromptParts {
  const base = buildContext(state, seatId);
  const task = [
    `描述阶段已结束，现在轮到你在投票前发言（最多 ${MAX_STATEMENT_CHARS} 个字）。`,
    '说说你怀疑谁、替自己辩解，或者回应前面别人的说法；绝对不能说出你自己的词。',
    '把要说的话本身填进 say 字段，字段里不要再写 JSON 或字段名；确实不想发言时把 silent 设为 true。',
  ].join('\n');
  return { ...base, task };
}

export function votePromptParts(
  state: MatchState,
  seatId: string,
  candidates: readonly string[],
): UndercoverPromptParts {
  const base = buildContext(state, seatId);
  const candidateNames = candidates.map((id) => seatOf(state, id).name);
  const isRevote = state.game.stage === 'revote';
  const task = [
    isRevote
      ? `现在进入平票重投。本轮可投的人（只能从这里选一个名字）：${candidateNames.join('、')}。`
      : `现在进入投票阶段。本轮可投的人（只能从这里选一个名字，不能投自己）：${candidateNames.join('、')}。`,
    `vote 字段填你要投的人的名字，reason 字段填不超过 ${MAX_REASON_CHARS} 个字的理由（只写理由本身）；弃权时把 abstain 设为 true。`,
    '理由里同样不能说出你自己的词。',
  ].join('\n');
  return { ...base, task };
}

// 输出长度在 zod 放宽到 400，由后台按规则截断至 30/40/30 字，不因超长触发重试。
export const describeOutputSchema = z.object({
  text: z.string().max(400),
});

export const statementOutputSchema = z.object({
  say: z.string().max(400).optional(),
  silent: z.boolean().optional(),
});

export const voteOutputSchema = z.object({
  vote: z.string().max(80).optional(),
  reason: z.string().max(400).optional(),
  abstain: z.boolean().optional(),
});

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}
