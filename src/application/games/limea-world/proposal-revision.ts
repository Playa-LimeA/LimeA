import {
  chatRevisionSchema,
  type ChatRevision,
} from '../../../shared/games/limea-world/chat-proposal.ts';
import type { Project, Role } from '../../../shared/games/limea-world/world.ts';
import type { State, Turn } from './rules.ts';

export type Revision = Pick<ChatRevision, 'projectId' | 'changes'>;
type Request = { seat: Role; text: string } & ({ project: Project } | { problem: string });

// 定位与读取预算共用编号语法，避免把“3 号”当金额或回退到另一张卡。
const projectNumber =
  /(?:[#＃]|编号|提案\s*第?|proposal)\s*(\d+)(?!\d|\s*[元块万千])|(?:第\s*)?(\d+)\s*号/gi;

// 只识别本轮老板的指令。卡片引用可定位提案，引用里的动词不能触发修订。
function asksToRevise(text: string, referenced: boolean) {
  const negated =
    /不要|不用|不想|先不|暂不|别[把再改动调降减压砍]|不[改调降减]|不需要|不必|没让|\b(?:don't|not|never)\b/i;
  const discussion =
    /能改吗|改过|改了吗|改了什么|为什么|怎么|如何|假如|如果|要不要|是否|会不会|多少合适|讨论|建议一下|可行吗|合适吗|你觉得|\b(?:why|how|what if)\b/i;
  if (negated.test(text) || discussion.test(text)) return false;
  if (/(?:写|提交|起草|生成|做)(?:一[份个]|.{0,8}新的?).*提案/.test(text)) return false;
  const subject =
    /提案|企划|方案|预算|单价|定价|售价|价格|标题|名称|渠道|简介|简报|正文|说明书|readme|proposal|budget|price/i;
  // 允许紧跟卡片的简短指令，日常经营讨论中的“增加”“降低”本身不代表改提案。
  if (!referenced && !subject.test(text))
    return /^(?:请|帮我|把它|麻烦|再|给我|你|\s)*(?:修改|修订|改改|改下|调低|降低|降|压|砍|减|改|调)(?:一点|一些|一下|点|些|到|成|为)?[\s¥￥\d,，元块吧。！]*$/.test(
      text,
    );
  const edit =
    /修改|修订|调整|重写|改[一改下成为到低高小大掉个名版写]|换[一下成个]|(?:改|调|降|压|减)(?:预算|单价|价格|标题|简介|渠道|方案|提案|正文)/;
  const amount =
    /调[低高小大到一]|降[低到下一点]|压[低到缩下一]|砍[掉到一]|减[少到去一]|提高|增加|便宜[点些一]|控制在/;
  return (
    edit.test(text) ||
    amount.test(text) ||
    /\b(?:revise|change|reduce|lower|cut|update|edit)\b/i.test(text)
  );
}

function resolveProject(s: State, room: string, text: string, quoted: number[]) {
  // 序号、批量修改或未识别的编号都需要确认，不能猜成最近一份。
  if (
    /上一份|上一个|前一份|第.+?[份个]|[那这]几份|所有提案|全部提案|都改|都降|[零一二三四五六七八九十两]\s*号/.test(
      text,
    )
  )
    return;
  const ids = new Set(quoted);
  for (const match of text.matchAll(projectNumber)) ids.add(Number(match[1] ?? match[2]));
  // 新标题不参与定位，引用旧卡即使已改名也以编号为准。
  const subject = text.split(/改名为?|改成|改为|换成|命名为/)[0]!;
  const titles = [...subject.matchAll(/《([^》]+)》/g)].map((m) => m[1]!);
  if (titles.some((title) => !s.projects.some((p) => p.title === title))) return;
  for (const p of s.projects) {
    if (titles.length ? titles.includes(p.title) : subject.includes(p.title)) ids.add(p.id);
  }
  if (ids.size) return ids.size === 1 ? s.projects.find((p) => ids.has(p.id)) : undefined;
  const last = s.messages.findLast((line) => line.room === room && line.proposalId !== undefined);
  if (last) return s.projects.find((p) => p.id === last.proposalId);
  const pending = s.projects.filter(
    (p) => p.status === 'idea' && (room === 'meeting' || room === 'assistant' || p.author === room),
  );
  return pending.length === 1 ? pending[0] : undefined;
}

export function revisionRequest(s: State, t: Turn): Request | undefined {
  const cmd = t.command;
  if (cmd.kind !== 'ask') return;
  const body = cmd.text.replace(/^[ \t]*>.*$/gm, '').trim();
  const text = body.replace(/「[^」]*」|“[^”]*”/g, '').trim();
  const quoted = [...cmd.text.matchAll(/^[ \t]*> .*? · (?:提案|Proposal) #(\d+)《/gim)].map((m) =>
    Number(m[1]),
  );
  const referenced =
    quoted.length > 0 ||
    !!text.match(projectNumber) ||
    text.includes('《') ||
    s.projects.some((p) => body.includes(p.title));
  if (!asksToRevise(text.replace(/《[^》]*》/g, ''), referenced)) return;
  const project = resolveProject(s, cmd.role, body, quoted);
  const seat = cmd.role === 'meeting' ? 'assistant' : cmd.role;
  if (!project)
    return { seat, text, problem: '请引用要修改的提案卡，或告诉我提案编号和修改要求。' };
  if (project.status !== 'idea')
    return { seat, text, problem: '《' + project.title + '》已经处理过了，只能修改待决定的提案。' };
  if (cmd.role !== 'meeting' && cmd.role !== 'assistant' && project.author !== cmd.role)
    return {
      seat,
      text,
      problem: '《' + project.title + '》由其他成员负责，请找负责人或助理修改。',
    };
  const delegate =
    cmd.role === 'assistant' ||
    (cmd.role === 'meeting' &&
      !t.actors.includes(project.author) &&
      t.actors.includes('assistant'));
  return { seat: delegate ? 'assistant' : project.author, project, text };
}

export function revisionTarget(s: State, t: Turn, seat: Role) {
  if (Object.values(t.answers).some((answer) => answer?.proposal || answer?.revision)) return;
  const request = revisionRequest(s, t);
  if (request?.seat === seat && 'project' in request) return request.project;
}

export function validateRevision(project: Project, input: ChatRevision): ChatRevision {
  const { note, changes, projectId } = chatRevisionSchema.parse(input);
  if (project.id !== projectId || project.status !== 'idea')
    throw new Error('game-revision-target');
  if (
    changes.price !== undefined &&
    (project.kind === 'content' ? changes.price !== 0 : changes.price < 5)
  )
    throw new Error('game-revision-price');
  for (const key of Object.keys(changes) as (keyof typeof changes)[]) {
    if (changes[key] === undefined || changes[key] === project[key]) delete changes[key];
  }
  if (!Object.keys(changes).length) throw new Error('game-revision-unchanged');
  return { note, projectId, changes };
}

/** 本地模拟只处理确定的预算操作，其他要求留给绑定的模型。 */
export function localRevision(project: Project, text: string): Revision | string {
  const words = text
    .replace(projectNumber, '')
    .replace(/《[^》]*》/g, '')
    .replace(/(\d)[,，](?=\d{3}\b)/g, '$1');
  const amounts = words.match(/\d+(?:\.\d+)?/g) ?? [];
  const clarify = '本地模拟可以调整预算。请说一个目标金额，例如“预算改到 5000 元”。';
  const otherFields = /单价|定价|售价|价格|标题|渠道|名称|简介|正文|工期|涨价|price|title|readme/i;
  const unsupportedUnits = /[零一二三四五六七八九十两半]成|[折千百萬万%％]/;
  if (otherFields.test(words) || unsupportedUnits.test(words) || amounts.length > 1) return clarify;
  const amount = Number(amounts[0]);
  let cost: number;
  // “压缩提案篇幅”“降低风险”也有降幅动词，不能擅自变成预算调整。
  const budget = /预算|太贵|便宜|budget/i.test(words);
  const reduction = /降|压|砍|减|调低|太高|有点高|太贵|便宜|lower|reduce|cut/i;
  if (!amounts.length && budget && reduction.test(words)) {
    cost = Math.max(1000, Math.round(project.cost * 0.8));
  } else if (
    amount &&
    /(?:改|调|降|压|砍|减|控制|降低|调整)(?:至|在|成|为|到)\s*[¥￥]?\s*\d+\s*(?:元|块)?(?:[。！\s]|$)|\bto\s+\d+\b/i.test(
      words,
    )
  ) {
    cost = amount;
  } else if (amount && /(?:减少|减去|降低|压缩|砍掉|减)\s*\d+\s*元/.test(words)) {
    cost = project.cost - amount;
  } else return clarify;
  if (!Number.isInteger(cost) || cost < 1000 || cost > 18000)
    return '预算需要在 1000 到 18000 元之间，请换个整数金额。';
  if (cost === project.cost) return '这份提案的预算已经是 ' + cost + ' 元了。';
  return { projectId: project.id, changes: { cost } };
}
