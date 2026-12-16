import { z } from 'zod';
import type { ScriptData } from '../../../shared/games/mystery-script/format.ts';
import type { MysteryLineRecord } from '../../ports/game-store.ts';
import { SAY_MAX_CHARS, type MatchState } from './flow.ts';
import type { SeatKnowledge } from './knowledge.ts';

/**
 * 剧本杀的模型提示词与输出结构。只由 SeatKnowledge 拼装，不直接读对局状态。
 * 顺序从稳定到易变（设计 6.1），便于命中提示词缓存。
 */

export const sayOutputSchema = z.object({
  say: z.string().max(600).optional(),
  /** 点名的人物名。 */
  to: z.string().max(40).optional(),
  pass: z.boolean().optional(),
});

export const reportOutputSchema = z.object({ say: z.string().max(600) });

export const memoryOutputSchema = z.object({
  claims: z.array(z.object({ text: z.string().max(200) })).max(12),
  suspicions: z.array(z.object({ role: z.string().max(40), text: z.string().max(200) })).max(8),
  pressure: z.array(z.string().max(200)).max(8),
});

export const choiceOutputSchema = z.object({
  option: z.string().max(16),
  note: z.string().max(200),
});

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}

function labelOf(script: ScriptData, state: MatchState, seat: string | null): string {
  if (!seat) return `主持人（${script.host.name}）`;
  const found = state.seats.find((item) => item.id === seat);
  if (!found) return '某人';
  const role = script.roles.find((item) => item.id === found.role);
  return `${found.name}（${role?.name ?? found.role}）`;
}

function roleName(script: ScriptData, roleId: string): string {
  return script.roles.find((item) => item.id === roleId)?.name ?? roleId;
}

function castText(script: ScriptData, state: MatchState, known: SeatKnowledge): string {
  const self = state.seats.find((seat) => seat.id === known.seat)!;
  const user = state.seats.find((seat) => seat.kind === 'user')!;
  const others = state.seats.filter((seat) => seat.id !== self.id && seat.kind === 'character');
  const assignments = state.seats
    .filter((seat) => seat.id !== self.id)
    .map((seat) => `${seat.name}扮演${roleName(script, seat.role)}`)
    .join('，');
  return [
    `你是${self.name}。你正在和${user.name}${others.length ? `，还有${others.map((seat) => seat.name).join('、')}` : ''}一起玩剧本杀《${script.title}》。`,
    `这局里你被分到的人物是${known.role.name}（${known.role.summary}）。${assignments}。主持人是${script.host.name}。`,
    `发言时以${known.role.name}的身份说话；剧情事实只按你的角色本来，不编造角色本以外的关键事实；说话方式保持你自己的习惯。`,
    '称呼别人时用剧本里的人物名。你只知道自己的角色本和桌上已公开的线索，别人的角色本你看不到。',
  ].join('\n');
}

function bookText(known: SeatKnowledge): string {
  const parts = known.fragments.map((fragment) => `## ${fragment.title}\n${fragment.text}`);
  const guide: string[] = [];
  if (known.advice.length) guide.push(`本幕行动建议：\n${known.advice.join('\n')}`);
  if (known.holds.length)
    guide.push(
      `暂时不能主动说出的事（别人拿出证据逼问时，再按角色本的意思应对）：\n${known.holds.map((hold) => `- ${hold.text}`).join('\n')}`,
    );
  return [`【你的角色本（截至目前）】\n${parts.join('\n\n')}`, ...guide].join('\n\n');
}

function cluesText(known: SeatKnowledge): string {
  if (!known.clues.length) return '【桌上的线索】还没有公开线索。';
  const rows = known.clues.map(({ clue, current }) =>
    current
      ? `${clue.id}｜${clue.title}\n${clue.text}`
      : `${clue.id}｜${clue.title}：${clue.brief ?? clue.text.slice(0, 200)}`,
  );
  return `【桌上的线索】\n${rows.join('\n\n')}`;
}

function memoryText(known: SeatKnowledge): string {
  const memory = known.memory;
  if (!memory || (!memory.claims.length && !memory.suspicions.length && !memory.pressure.length))
    return '';
  const rows: string[] = [];
  if (memory.claims.length)
    rows.push(
      `你之前对外说过（保持口径一致）：\n${memory.claims.map((item) => `- ${item.text}`).join('\n')}`,
    );
  if (memory.suspicions.length)
    rows.push(
      `你怀疑的人：\n${memory.suspicions.map((item) => `- ${item.role}：${item.text}`).join('\n')}`,
    );
  if (memory.pressure.length)
    rows.push(`别人对你的追问：\n${memory.pressure.map((item) => `- ${item}`).join('\n')}`);
  return `【你记得的事】\n${rows.join('\n')}`;
}

export function linesText(
  script: ScriptData,
  state: MatchState,
  lines: readonly MysteryLineRecord[],
): string {
  if (!lines.length) return '（还没有人发言）';
  return lines
    .map((line) => {
      const to = line.addressee ? ` → ${labelOf(script, state, line.addressee)}` : '';
      const tag = line.kind === 'report' ? '［汇报］' : line.kind === 'recite' ? '［朗读］' : '';
      return `${labelOf(script, state, line.seatId)}${to}${tag}：${line.content}`;
    })
    .join('\n');
}

function base(script: ScriptData, state: MatchState, known: SeatKnowledge): string[] {
  return [
    castText(script, state, known),
    bookText(known),
    cluesText(known),
    memoryText(known),
  ].filter(Boolean);
}

export function sayPrompt(
  script: ScriptData,
  state: MatchState,
  known: SeatKnowledge,
  context: { group: string[] | null; addressedBy: string | null; topic?: string | null },
): string {
  if (context.topic)
    return [
      ...base(script, state, known),
      `【前面的人说了】\n${linesText(script, state, known.lines)}`,
      `【本次任务】现在大家按顺序轮流发言，轮到你了：${context.topic}。用你人物的口吻说，只说角色本允许你公开的内容。`,
      `输出 JSON：{"say": "一段口语发言，不超过 ${SAY_MAX_CHARS} 字"}。不要输出其他内容。`,
    ].join('\n\n');
  const where = context.group
    ? `现在是分组讨论，你和${context.group.map((seat) => labelOf(script, state, seat)).join('、')}一组，组里说的话别的组听不到。`
    : '现在是全桌公开讨论。';
  const task = context.addressedBy
    ? `${labelOf(script, state, context.addressedBy)}刚才点名问你，请回应。`
    : '轮到你了：可以追问某个人、回应别人的话，或者说出你的判断；没什么想说的就 pass。';
  return [
    ...base(script, state, known),
    `【最近的发言】\n${linesText(script, state, known.lines)}`,
    `【本次任务】${where}${task}`,
    `输出 JSON：{"say": "一段口语发言，不超过 ${SAY_MAX_CHARS} 字", "to": "点名的人物名（可省略）"}，或者 {"pass": true}。不要输出其他内容。`,
  ].join('\n\n');
}

export function reportPrompt(
  script: ScriptData,
  state: MatchState,
  known: SeatKnowledge,
  group: string[],
): string {
  return [
    ...base(script, state, known),
    `【你们组的讨论】\n${linesText(script, state, known.lines)}`,
    `【本次任务】分组讨论结束，你代表你们组（${group.map((seat) => labelOf(script, state, seat)).join('、')}）向全桌汇报。组里说过的话哪些公开、哪些不说，由你按自己人物的立场决定。`,
    `输出 JSON：{"say": "汇报内容，不超过 ${SAY_MAX_CHARS} 字"}。`,
  ].join('\n\n');
}

export function memoryPrompt(script: ScriptData, state: MatchState, known: SeatKnowledge): string {
  return [
    ...base(script, state, known),
    `【这一幕你听到的发言】\n${linesText(script, state, known.lines)}`,
    '【本次任务】这一幕结束了。整理你要记住的事，下一幕要用：',
    '- claims：你这一幕对外说过的关键陈述，包括为了隐瞒而说的话，每条一句；',
    '- suspicions：你现在怀疑谁、为什么（role 填人物名）；',
    '- pressure：别人追问过你、让你难回答的事。',
    '只写这一幕新增的内容，每条不超过 60 字。输出 JSON：{"claims": [{"text": "..."}], "suspicions": [{"role": "...", "text": "..."}], "pressure": ["..."]}。',
  ].join('\n\n');
}

export function choicePrompt(script: ScriptData, state: MatchState, known: SeatKnowledge): string {
  const choice = script.choices.find((item) => item.role === known.role.id)!;
  return [
    ...base(script, state, known),
    `【最近的发言】\n${linesText(script, state, known.lines)}`,
    `【本次任务】${choice.prompt}`,
    choice.options.map((option) => `${option.id}：${option.text}`).join('\n'),
    `按${known.role.name}此刻的内心选择。输出 JSON：{"option": "选项编号", "note": "最后一句话，不超过 ${choice.noteMaxChars} 字"}。`,
  ].join('\n\n');
}

/** 台词命中仍然有效的暴露点关键词时返回命中的那一条。 */
export function leakedHold(known: SeatKnowledge, text: string): string | null {
  for (const hold of known.holds)
    if (hold.keywords.some((keyword) => text.includes(keyword))) return hold.text;
  return null;
}

/** 把模型给的人物名映射回座位。 */
export function seatByRoleName(
  script: ScriptData,
  state: MatchState,
  name: string | undefined,
): string | null {
  if (!name) return null;
  const trimmed = name.trim();
  const role = script.roles.find((item) => item.name === trimmed || item.id === trimmed);
  const seat = role
    ? state.seats.find((item) => item.role === role.id)
    : state.seats.find((item) => item.name === trimmed);
  return seat?.id ?? null;
}
