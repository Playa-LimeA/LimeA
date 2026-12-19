import type { ChatRoom, Project } from '../../../shared/games/limea-world/world.ts';
import type { State, Turn } from './rules.ts';

// 定位与读取预算共用编号语法，避免把“3 号”当金额或回退到另一张卡。
export const projectNumber =
  /(?:[#＃]|编号|提案\s*第?|proposal)\s*(\d+)(?!\d|\s*[元块万千])|(?:第\s*)?(\d+)\s*号/gi;

export function proposalReference(message: string) {
  const body = message.replace(/^[ \t]*>.*$/gm, '').trim();
  const quoted = [...message.matchAll(/^[ \t]*> .*? · (?:提案|Proposal) #(\d+)《/gim)].map((m) =>
    Number(m[1]),
  );
  return { body, quoted, hasQuote: body !== message.trim() };
}

export function resolveProject(
  s: State,
  room: ChatRoom,
  reference: ReturnType<typeof proposalReference>,
  action: 'revise' | 'approve' | 'reject',
) {
  const { body: text, quoted, hasQuote } = reference;
  if (action !== 'revise' && hasQuote && !quoted.length) return;
  // 序号、批量操作或未识别的编号都需要确认，不能猜成最近一份。
  if (
    /上一份|上一个|前一份|第.+?[份个]|[那这]几份|所有提案|全部提案|都改|都降|[零一二三四五六七八九十两]\s*号/.test(
      text,
    )
  )
    return;
  const ids = new Set(quoted);
  for (const match of text.replace(/《[^》]+》/g, '').matchAll(projectNumber))
    ids.add(Number(match[1] ?? match[2]));
  // 新标题不参与定位，引用旧卡即使已改名也以编号为准。
  const subject = action === 'revise' ? text.split(/改名为?|改成|改为|换成|命名为/)[0]! : text;
  const titles = [...subject.matchAll(/《([^》]+)》/g)].map((m) => m[1]!);
  if (titles.some((title) => !s.projects.some((p) => p.title === title))) return;
  for (const p of s.projects) {
    if (titles.length ? titles.includes(p.title) : action === 'revise' && subject.includes(p.title))
      ids.add(p.id);
  }
  if (ids.size) return ids.size === 1 ? s.projects.find((p) => ids.has(p.id)) : undefined;
  const last = s.messages.findLast((line) => line.room === room && line.proposalId !== undefined);
  if (last) return s.projects.find((p) => p.id === last.proposalId);
  // 没有卡片或明确指向时不能默认批准或驳回唯一待办。
  if (action !== 'revise') return;
  const pending = s.projects.filter(
    (p) => p.status === 'idea' && (room === 'meeting' || room === 'assistant' || p.author === room),
  );
  return pending.length === 1 ? pending[0] : undefined;
}

export function proposalSeat(t: Turn, room: ChatRoom, project: Project) {
  if (room !== 'meeting' && room !== 'assistant' && project.author !== room) return;
  const delegate =
    room === 'assistant' ||
    (room === 'meeting' && !t.actors.includes(project.author) && t.actors.includes('assistant'));
  return delegate ? 'assistant' : project.author;
}

export function hasProposalAction(t: Turn) {
  return Object.values(t.answers).some(
    (a) => a?.approval || a?.rejection || a?.proposal || a?.revision,
  );
}
