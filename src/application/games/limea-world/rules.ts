import { callsLeft, type Usage } from '../../../shared/games/limea-world/director.ts';
import { graceDays, monthEnd, monthStart } from '../../../shared/games/limea-world/calendar.ts';
import { trimBusinessHistory } from './business-history.ts';
import {
  approvalProblem,
  projectSchedule,
  monthlyPayroll,
  canPropose,
  monthlyProposalLimitReached,
  channels,
  initialCash,
  lastDay,
  overhead,
  staff,
  openingIdeas,
  type Opening,
  type Command,
  type Role,
  type World,
  type WorldReplyFailure,
  type Project,
  type Channel,
} from '../../../shared/games/limea-world/world.ts';
import {
  candidates,
  careAction,
  departments,
  departmentStaff,
  canAssign,
  raiseAmount,
} from '../../../shared/games/limea-world/staffing.ts';
import {
  channelNames,
  platformBrands,
  rivalLabels,
} from '../../../shared/games/limea-world/brands.ts';
import { GameCenterError } from '../kernel/model-calls.ts';
import { randomInt } from '../kernel/rng.ts';
import type { ResponseData } from './agents.ts';
import { isFollowup, type Followup } from './discussion.ts';
import type { ChatProposal } from '../../../shared/games/limea-world/chat-proposal.ts';
import type { Handoff } from '../../../shared/games/limea-world/handoff.ts';
import { ideas } from './briefs.ts';
import { finishPublication, postRequest } from './publications.ts';
import { decisionRequest } from './proposal-decision.ts';
import { hasProposalAction } from './proposal-target.ts';
import { localRevision, revisionRequest, validateRevision } from './proposal-revision.ts';
import { advanceBusiness, refreshBusiness, isBusiness, type Economy } from './economy.ts';
import { adjustBusiness } from './commissions.ts';
import { commerceAction, type CommercialAction } from './commerce.ts';
import { photoChannel } from './demand.ts';
import { publicResearch } from './research.ts';
import type { MarketAction } from '../../../shared/games/limea-world/market.ts';
import type { DirectorCommand } from '../../../shared/games/limea-world/director.ts';
import type { DelegationCommand } from '../../../shared/games/limea-world/delegation.ts';
import type { SpecialistWork } from './specialists.ts';
import type { Contact } from './mail-intent.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';

type StaffCommand = Extract<Command, { kind: 'hire' | 'rest' | 'raise' }>;
export type Intent = Exclude<
  Command,
  | MarketAction
  | StaffCommand
  | CommercialAction
  | { kind: 'call-limit' }
  | DirectorCommand
  | DelegationCommand
  | { kind: 'cancel' | 'local' | 'retry' }
>;
export interface Turn {
  contact?: Contact;
  handoff?: Handoff;
  work?: SpecialistWork;
  id: string;
  command: Intent;
  actors: Role[];
  answers: Partial<Record<Role, ResponseData>>;
  followups?: Followup[];
  failed: boolean;
  failure?: WorldReplyFailure;
}
export interface State extends World {
  economy?: Economy;
  seed: number;
  taskState: Turn | null;
}
const topics = [
  '毕业合影修复需求上升',
  '白噪音剪辑悄悄走红',
  '免费办公工具遭遇隐私质疑',
  '极简桌面改造引发讨论',
  '城市漫步路线被频繁收藏',
  '创作者寻找轻量协作软件',
];

const starters = {
  sunset: ['studio', ideas[0]],
  photo: ['product', ideas[1]],
  friday: ['growth', ideas[2]],
  radio: ['growth', ideas[3]],
} as const;

export function initial(
  company: string,
  people: World['people'],
  seed: number,
  opening: Opening = 'mixed',
): State {
  const s: State = {
    company,
    people,
    seed,
    day: 1,
    cash: initialCash,
    followers: 0,
    closed: false,
    projects: [],
    ledger: [],
    posts: [],
    log: [],
    messages: [],
    heat: { forum: 65, video: 78 },
    rivals: [
      { name: rivalLabels.rivalA, score: 56 },
      { name: rivalLabels.rivalB, score: 68 },
    ],
    taskState: null,
  };
  for (const key of openingIdeas[opening]) {
    const [author, idea] = starters[key];
    pitch(s, author, undefined, idea);
  }
  s.posts.push(
    {
      day: 1,
      author: 'forum',
      channel: 'forum',
      text: '毕业照总有人闭眼，有没有一次就能修好的工具？评论里已经有人在问报价。',
    },
    {
      day: 1,
      author: 'video',
      channel: 'video',
      text: '周末散步与租房改造热度上涨，品牌方正在寻找本地生活账号。',
    },
  );
  return s;
}
function requireRule(valid: unknown): asserts valid {
  if (!valid) throw new GameCenterError('game-rule');
}
function entry(s: State, label: string, amount: number) {
  s.cash += amount;
  s.ledger.push({ day: s.day, label, amount });
}
function startProject(
  s: State,
  p: Project,
  channel: Channel,
  transfers: WorldTransfer[],
  workers?: number,
) {
  requireRule(!s.closed && p.status === 'idea' && !approvalProblem(s, p, workers));
  const schedule = projectSchedule(s, p, workers);
  p.channel = channel;
  p.days = schedule.days;
  p.due = schedule.due;
  if (s.staffing) p.workerIds = schedule.workerIds;
  if (s.market) p.started = s.day;
  p.status = 'active';
  entry(s, p.title, -p.cost);
  if (s.market)
    transfers.push({
      id: 'project:' + p.id,
      from: 'company',
      to: 'supplies',
      amount: p.cost * 100,
      day: s.day,
      kind: 'project',
    });
}
function rejectProject(s: State, p: Project) {
  requireRule(!s.closed && p.status === 'idea');
  p.status = 'rejected';
}
type Brief = Pick<ResponseData, 'title' | 'note' | 'readme' | 'cost' | 'price' | 'channel'>;
function projectDays(cost: number) {
  return cost <= 5000 ? 2 : cost <= 10000 ? 3 : 4;
}
export function pitch(s: State, author: Role, answer?: Brief, starter?: (typeof ideas)[number]) {
  const n = s.projects.length;
  const content = author === 'growth';
  const index = content ? [2, 3, 5, 7][n % 4]! : [0, 1, 4, 6][n % 4]!;
  const [title, description, localReadme] = starter ?? ideas[index]!;
  const readme = answer ? answer.readme : localReadme;
  const cost = answer?.cost ?? (content ? 3000 : 9000);
  const p: Project = {
    id: n + 1,
    proposedDay: s.day,
    title: answer?.title ?? (n >= 4 ? `${title} · ${n + 1}` : title),
    description: answer?.note ?? description,
    ...(readme ? { readme } : {}),
    author,
    kind: content ? 'content' : 'product',
    cost,
    price: content ? 0 : (answer?.price ?? 29),
    days: projectDays(cost),
    status: 'idea',
    channel: answer?.channel ?? (content ? 'video' : 'forum'),
    due: 0,
    reach: 0,
    orders: 0,
    refunds: 0,
    revenue: 0,
    followers: 0,
  };
  s.projects.push(p);
  return p;
}
const active = (s: State) => s.projects.filter((p) => p.status === 'active');
export const launching = (s: State) => active(s).filter((p) => p.due === s.day + 1);
const publishers: Role[] = ['press', 'blogA', 'blogB'];
export function dayRoles(s: State): Role[] {
  if (s.market) return [];
  const day = s.day + 1;
  const due = launching(s);
  const actors: Role[] = [day % 2 ? 'rivalA' : 'rivalB', publishers[day % 3]!];
  for (const c of channels)
    if (c === (day % 2 ? 'video' : 'forum') || due.some((p) => p.channel === c)) actors.push(c);
  if (due.length) actors.push('buyer', 'teams', 'fans');
  if (
    day % 4 === 0 &&
    s.projects.filter((p) => p.status === 'idea').length < 4 &&
    day <= 26 &&
    s.projects.length < 60
  )
    actors.push(day % 8 === 0 ? 'growth' : 'product');
  return actors;
}
export function plan(s: State, cmd: Intent, id: string, calls: number, usage?: Usage): Turn {
  requireRule(!s.closed);
  let roles: Role[] = [];
  if (cmd.kind === 'pitch') {
    requireRule(canPropose(s.projects, s.day));
    roles = [cmd.role];
  } else if (cmd.kind === 'advance') roles = dayRoles(s);
  else if (cmd.kind === 'ask') roles = cmd.role === 'meeting' ? [...staff] : [cmd.role];
  else {
    const p = s.projects.find((item) => item.id === cmd.project);
    requireRule(p?.status === 'idea');
    if (cmd.kind === 'approve') requireRule(!approvalProblem(s, p, cmd.workers));
    if (cmd.kind === 'revise') roles = [p.author];
  }
  const actors = roles.filter((r) => s.people.some((a) => a.role === r && a.characterId));
  return {
    id,
    command: cmd,
    actors,
    answers: {},
    failed: actors.length > callsLeft(s, calls, usage, 'team'),
  };
}

function record(
  s: State,
  turn: Turn,
  role: Role,
  note: string,
  purpose: World['log'][number]['purpose'],
  subject: string,
) {
  s.log.push({
    day: s.day,
    role,
    note,
    source: turn.answers[role] ? 'model' : 'local',
    purpose,
    subject,
  });
}
function localStaffAdvice(s: State, role: Role, text: string) {
  if (!s.staffing || !/精力|加薪|涨薪|休整|离职/.test(text)) return;
  const jobs = { product: '产品策划', studio: '制作主管', growth: '内容运营' };
  const staff =
    role === 'assistant'
      ? departments.flatMap((r) => departmentStaff(s, r))
      : departmentStaff(s, role);
  const rows = staff
    .filter((m, i) => staff.findIndex((other) => other.id === m.id) === i)
    .map((m) => {
      const name = m.name || jobs[m.role];
      if (m.leftDay) return name + '已于第 ' + m.leftDay + ' 天离职。';
      const item = m.assignment
        ? '负责《' + m.assignment.title + '》'
        : m.resting
          ? '今天休整'
          : canAssign(m)
            ? '可以接新工作'
            : '需要恢复';
      const pay = m.raiseDue
        ? '，申请日薪增加 ' +
          raiseAmount(m.dailyWage) +
          ' 元，请在第 ' +
          m.raiseDue +
          ' 天收工前答复，逾期会交接离职'
        : m.leaving
          ? '，交接完成后离职'
          : m.raisedDay
            ? '，已加薪至每天 ' + m.dailyWage + ' 元'
            : '';
      return name + '精力 ' + m.energy + '，' + item + pay + '。';
    });
  return [...rows, '你可以在「团队 → 招聘与排期」安排休整或确认加薪。'].join('\n');
}

function localAdvice(s: State, role: Role) {
  const payroll = monthlyPayroll(s);
  const reserve = s.cash - payroll - (s.market ? s.market.held - s.market.wageReserve : 0);
  if (s.market && role === 'assistant') {
    const m = s.market;
    if (m.arrears) {
      const deadline = monthStart(s.day) + graceDays - 1;
      return `上月工资与房租还差 **${m.arrears} 元**，最晚第 ${deadline} 天收工时补齐。可用资金已冻结，已接项目继续履约，回款会自动补缴。到期仍欠款，公司将停止经营。`;
    }
    const last = m.reports.at(-1);
    const job = m.offers.find((o) => !o.blocked && !o.bid);
    return [
      '预留 ' +
        payroll +
        ' 元工资与房租，扣除其他冻结款后，' +
        (reserve < 0 ? '还差 **' + -reserve + ' 元**。' : '还有 **' + reserve + ' 元** 可以安排。'),
      last
        ? '昨天成交 ' +
          last.orders +
          ' 单，退款 ' +
          last.returned +
          ' 元，媒体分成 ' +
          last.media +
          ' 元。'
        : '毕业合影在前七天最旺。这届摄影师常在' +
          channelNames[photoChannel(s.seed)] +
          '找工具，建议先去看看。',
      job
        ? '《' +
          job.title +
          '》第 ' +
          job.deadline +
          ' 天截标，预算 ' +
          job.budget +
          ' 元。可在财务里报价。'
        : '投标、合同和项目都要占用人手，别把同一段工期许给两位客户。',
    ].join('\n\n');
  }
  const hot = s.heat.forum > s.heat.video ? channelNames.forum : channelNames.video;
  const idea = s.projects.find((p) => p.status === 'idea');
  if (role === 'growth')
    return `${hot}当前热度更高。先发小规模演示，别把浏览量当成成交。已有 ${s.followers} 人关注我们。`;
  if (role === 'studio')
    return `第 ${monthEnd(s.day)} 天发薪。${reserve < 10000 ? '控制成本，暂缓新开发。' : '可以并行做内容和工具，给每位负责人留足工期。'}`;
  if (role === 'product' && idea)
    return `《${idea.title}》需要 ${projectSchedule(s, idea).days} 天。${idea.price ? '至少要卖出 ' + Math.ceil(idea.cost / idea.price) + ' 份才够本。' : '得先拿到品牌合作才能覆盖制作费。'}`;
  return `预留 ${payroll} 元工资与房租后还剩 ${reserve} 元。${active(s).length} 个项目执行中，${idea ? '有提案等待决定。' : '可向团队征集新提案。'}`;
}
// 在轮到某个岗位前，只展示排在它前面的发言。整轮完成或选择本地继续时才写入历史。
export function turnMessages(s: State, t: Turn, before?: Role): World['messages'] {
  const cmd = t.command;
  if (cmd.kind !== 'ask') return [];
  const room = cmd.role;
  const lines: World['messages'] = [{ room, role: 'owner', text: cmd.text, day: s.day }];
  // 补充发言者已经在首轮说过话，仍需看到完整的首轮和排在前面的补充。
  const opening = before && !isFollowup(t);
  for (const r of room === 'meeting' ? staff : [room]) {
    if (opening && (r === before || (t.actors.includes(r) && !t.answers[r]))) break;
    const answer = t.answers[r];
    const text =
      answer?.note ??
      publicResearch(s, t) ??
      (room === 'meeting' ? undefined : localStaffAdvice(s, r, cmd.text)) ??
      localAdvice(s, r);
    lines.push({
      room,
      role: r,
      text,
      day: s.day,
      ...(answer?.table ? { table: answer.table } : {}),
    });
  }
  if (room === 'meeting' && !opening) {
    for (const extra of t.followups ?? []) {
      if (!extra.note) break;
      lines.push({
        room,
        role: extra.role,
        followupFrom: extra.from,
        text: extra.note,
        day: s.day,
        ...(extra.table && { table: extra.table }),
      });
    }
  }
  return lines;
}
export function canSubmitProposal(s: State, t: Turn, role: Role) {
  if (
    t.command.kind !== 'ask' ||
    isFollowup(t) ||
    !canPropose(s.projects, s.day) ||
    postRequest(t) ||
    publicResearch(s, t)
  )
    return false;
  if (hasProposalAction(t) || decisionRequest(s, t) || revisionRequest(s, t)) return false;
  // 开会时优先让实际负责的员工起草。只绑定了助理的对局也能开会征集。
  return role === 'assistant'
    ? t.command.role !== 'meeting' || t.actors.length === 1
    : role === 'product' || role === 'studio' || role === 'growth';
}

// 本地模拟只接受直接的起草请求。只看当前发言，不把引用、回顾和查询当成指令。
function requestsDraft(sentence: string) {
  if (/^(?:please )?(?:draft|write|create|submit) (?:a |one )?(?:new )?proposal\b/i.test(sentence))
    return true;
  const request = sentence.replace(
    /^(?:麻烦|请|能不能|能否|可以|让|你|帮我|直接|再|先|产品策划|制作主管|内容运营|助理|\s)+/,
    '',
  );
  const action = /^(?:给我)?(?:写|起草|生成|提交|拟|做|来[一份个]|征集|出[一份个])|^给我[一份个]/;
  if (
    !action.test(request) ||
    /已有|现有|之前|上次|待批|列表|清单|怎么|如何|写的|写过|写了/.test(request)
  )
    return false;
  return /(?:提案|企划|方案)(?:书)?(?:吧|吗|可以吗|给我|给我看看)?$/.test(request);
}

function localProposal(t: Turn): ChatProposal['proposal']['author'] | undefined {
  if (t.command.kind !== 'ask' || t.actors.length) return;
  const text = t.command.text.replace(/^[ \t]*>.*$|「[^」]*」|“[^”]*”/gm, '').trim();
  if (!text.split(/[，,。！？!?；;\n]/).some((part) => requestsDraft(part.trim()))) return;
  const room = t.command.role;
  if (room !== 'meeting' && room !== 'assistant') return room;
  if (text.includes('制作主管')) return 'studio';
  if (text.includes('产品策划')) return 'product';
  if (text.includes('内容运营')) return 'growth';
  return /视频|自媒体|赞助/.test(text) && !/工具|软件/.test(text) ? 'growth' : 'product';
}

function reviseFromChat(s: State, t: Turn, lines: World['messages']) {
  const request = revisionRequest(s, t);
  if (!request) return false;
  const line = lines.find((m) => m.role === request.seat)!;
  const answer = t.answers[request.seat];
  if (answer && !answer.revision) return true;
  if ('problem' in request) {
    line.text = request.problem;
    return true;
  }
  if (!answer && t.actors.includes(request.seat)) {
    // 模型中断后选择本地继续，不能用猜测的预算代替失败的修改。
    line.text = '这次修改没有完成，原提案保持不变。';
    return true;
  }
  const p = request.project;
  const revision = answer?.revision ?? localRevision(p, request.text);
  if (typeof revision === 'string') {
    line.text = revision;
    return true;
  }
  // 与会议消息一起提交，完成前不改原项目。仅应用经过校验的局部字段。
  const { changes } = validateRevision(p, { ...revision, note: line.text });
  const previousCost = p.cost;
  Object.assign(p, changes);
  p.days = projectDays(p.cost);
  line.proposalId = p.id;
  line.proposalRevision = { previousCost, cost: p.cost };
  if (!answer)
    line.text = `《${p.title}》的预算已调到 **${p.cost} 元**，工期 ${p.days} 天，等你审批。`;
  record(s, t, request.seat, p.title, 'revise', '对话修订');
  return true;
}

function decideFromChat(s: State, t: Turn, lines: World['messages'], transfers: WorldTransfer[]) {
  const request = decisionRequest(s, t);
  if (!request) return false;
  const line = lines.find((m) => m.role === request.seat)!;
  if ('problem' in request) {
    line.text = request.problem;
    return true;
  }
  const p = request.project;
  const answer = t.answers[request.seat];
  const rejecting = request.kind === 'reject';
  const action = rejecting ? answer?.rejection : answer?.approval;
  // 绑定模型时，口头答应或者失败后选“本地继续”均不能代替工具调用。
  if (t.actors.length && !action) {
    line.text = rejecting
      ? '这次没有完成驳回，提案仍待决定。也可以在提案详情中驳回。'
      : '这次没有完成立项，预算未扣除。请联系负责人或助理确认，也可以在提案详情中批准。';
    return true;
  }
  if (action) requireRule(action.projectId === p.id);
  line.proposalId = p.id;
  if (rejecting) {
    rejectProject(s, p);
    line.proposalRejection = true;
    if (!answer) line.text = `收到，《${p.title}》已驳回，原提案会保留在列表里。`;
    return true;
  }
  startProject(s, p, p.channel, transfers);
  line.proposalApproval = { cost: p.cost, due: p.due };
  if (!answer)
    line.text = `收到，《${p.title}》按原方案开工，预计第 ${p.due} 天在${channelNames[p.channel]}发布。`;
  return true;
}

function talk(s: State, t: Turn, transfers: WorldTransfer[]) {
  const lines = turnMessages(s, t);
  const handled =
    !!publicResearch(s, t) ||
    finishPublication(s, t, lines) ||
    decideFromChat(s, t, lines, transfers) ||
    reviseFromChat(s, t, lines);
  const local = handled ? undefined : localProposal(t);
  const speaker = t.command.kind === 'ask' && t.command.role === 'assistant' ? 'assistant' : local;
  for (const line of lines) {
    if (line.role === 'owner') continue;
    if (line.followupFrom) {
      record(s, t, line.role, '已补充', 'talk', '远程会议');
      continue;
    }
    const draft = handled ? undefined : t.answers[line.role]?.proposal;
    const author = draft?.author ?? (line.role === speaker ? local : undefined);
    if (author) {
      if (canPropose(s.projects, s.day)) {
        const project = pitch(s, author, draft && { ...draft, note: draft.description });
        line.proposalId = project.id;
        if (!draft)
          line.text = `我选了一份本地样例《${project.title}》，预算 **${project.cost} 元**，工期 ${project.days} 天。请看提案。`;
        record(s, t, line.role, project.title, 'pitch', '对话征集');
      } else {
        line.text = monthlyProposalLimitReached(s.projects, s.day)
          ? '本月已达到 60 个项目的上限。'
          : '已有 6 份待决定的提案，先处理一份再来征集吧。';
      }
    }
    record(s, t, line.role, '已回复', 'talk', line.room === 'meeting' ? '远程会议' : '单独咨询');
  }
  s.messages = s.messages.concat(lines).slice(-100);
}

// 同日同渠道的作品竞争同一个曝光池。消费者用同一笔可支配资金比价，退款不再释放当日预算。
function sell(s: State, t: Turn, due: Project[]) {
  const competing = s.rivals.reduce((sum, r) => sum + r.score, 0);
  let spending = 35000 + randomInt(s, 0, 12000);
  const demand = ['buyer', 'teams', 'fans'] as const;
  for (const c of channels) {
    const items = due.filter((p) => p.channel === c);
    const pool = s.heat[c] * 320;
    const recommendation = t.answers[c];
    const weights = items.map(
      (p) =>
        (p.channel === (p.kind === 'content' ? 'video' : 'forum') ? 90 : 58) *
        (recommendation ? (recommendation.pick === p.id ? 1.6 : 0.45) : 1),
    );
    const total = competing + weights.reduce((a, b) => a + b, 0);
    for (const [i, p] of items.entries()) {
      p.reach = Math.floor((pool * weights[i]!) / total);
      const interest =
        demand.reduce((sum, r) => {
          const vote = t.answers[r];
          return sum + (vote ? (vote.pick === p.id ? vote.score : 0) : randomInt(s, 20, 95));
        }, 0) / 300;
      p.followers = Math.floor(p.reach * interest * (p.kind === 'content' ? 0.21 : 0.04));
      s.followers += p.followers;
      if (p.kind === 'content') {
        p.revenue = Math.min(
          spending,
          Math.floor(interest * (p.reach * 1.25 + Math.min(2000, s.followers) * 1.5)),
        );
        spending -= p.revenue;
      } else {
        p.orders = Math.min(
          Math.floor(spending / p.price),
          Math.floor(p.reach * interest * 0.145 * Math.min(1, 39 / p.price)),
        );
        spending -= p.orders * p.price;
        p.refunds = Math.floor((p.orders * randomInt(s, 2, 15)) / 100);
        p.revenue = (p.orders - p.refunds) * p.price;
      }
      p.status = 'sold';
      entry(s, p.title, p.revenue);
      s.posts.push({
        day: s.day,
        author: p.author,
        channel: c,
        text: `${s.company} 发布《${p.title}》。${p.description}`,
      });
    }
  }
}
// 退役的平台名也不分配给新公司，避免旧帖子里的名称指向新对手。
const retiredBrands = ['谷鸽', 'Guge', 'OpenAY', 'AnthroPeak', '英维达'];
const reservedNames = new Set<string>(
  [...platformBrands, ...retiredBrands, ...Object.values(rivalLabels)].map((name) =>
    name.toLowerCase(),
  ),
);
function usableCompanyName(s: State, title: string): boolean {
  const name = title.toLowerCase();
  return (
    /^[\p{L}\p{N}][\p{L}\p{N} &·.-]{1,23}$/u.test(title) &&
    /\p{L}/u.test(title) &&
    !/(?:简报|报告|公告|动态|快讯|待定|未命名|公司名称|^公司$|^匿名$|^none$|^null$|^unknown$)/u.test(
      name,
    ) &&
    !reservedNames.has(name) &&
    name !== s.company.toLowerCase() &&
    !s.rivals.some((other) => name === other.name.toLowerCase())
  );
}
function nextDay(s: State, t: Turn) {
  const actors = dayRoles(s);
  const due = launching(s);
  s.day++;
  for (const r of actors) {
    const a = t.answers[r];
    if (r === 'product' || r === 'growth') {
      const p = pitch(s, r, a);
      record(s, t, r, p.title, 'pitch', '市场调研');
      continue;
    }
    const channel: Channel = r === 'video' || r === 'rivalB' || r === 'blogB' ? 'video' : 'forum';
    let text = a?.note;
    if (r === 'rivalA' || r === 'rivalB') {
      const rival = s.rivals[r === 'rivalA' ? 0 : 1]!;
      if (rival.name === rivalLabels[r] && a && usableCompanyName(s, a.title)) {
        rival.name = a.title;
      }
      rival.score = a?.score ?? randomInt(s, 22, 94);
      text ??=
        rival.score > 65
          ? '宣布新一轮渠道推广，将加大对热门品类的投入。'
          : '缩减广告投入，开始招募下一批测试用户。';
      text = `${rival.name} · ${text}`;
    } else if (r === 'forum' || r === 'video') {
      s.heat[r] = a?.score ?? randomInt(s, 32, 98);
      text ??= topics[randomInt(s, 0, topics.length - 1)]!;
    } else if (publishers.includes(r)) {
      const previous = s.posts.at(-3);
      text ??= previous
        ? `社区跟进 · ${previous.text.replace(/^社区跟进 · /, '').slice(0, 56)}`
        : '本周热门产品开始争夺推荐位。';
    }
    record(
      s,
      t,
      r,
      text ?? '按价格及需求分配消费预算',
      'market',
      due.map((p) => p.title).join(' / ') || '公开市场动态',
    );
    if (text && !['buyer', 'teams', 'fans'].includes(r))
      s.posts.push({ author: r, day: s.day, channel, text });
  }
  sell(s, t, due);
  if (s.day === lastDay) {
    entry(s, '工资与房租', -overhead);
    s.closed = true;
  }
}

export function businessCommand(
  prev: State,
  cmd: MarketAction | CommercialAction | StaffCommand,
  transfers: WorldTransfer[],
) {
  const s = structuredClone(prev);
  requireRule(isBusiness(s) && !s.closed && !s.taskState);
  if (cmd.kind === 'hire') {
    requireRule(!s.market.arrears);
    const candidate = candidates.find((person) => person.id === cmd.candidate);
    requireRule(s.staffing && candidate && !s.staffing.hires.some((h) => h.id === candidate.id));
    s.staffing.hires.push({ ...candidate, hiredDay: s.day });
  } else if (cmd.kind === 'rest' || cmd.kind === 'raise') {
    requireRule(s.staffing && careAction(s, cmd.kind, cmd.worker));
  } else if (cmd.kind === 'shop' || cmd.kind === 'promotion' || cmd.kind === 'hosting')
    commerceAction(s, cmd, transfers);
  else adjustBusiness(s, cmd, transfers);
  refreshBusiness(s);
  return s;
}

export function resolveTurn(prev: State, t: Turn, transfers: WorldTransfer[] = []): State {
  const s = structuredClone(prev);
  s.taskState = null;
  const cmd = t.command;
  switch (cmd.kind) {
    case 'ask':
      talk(s, t, transfers);
      break;
    case 'advance':
      if (isBusiness(s)) {
        advanceBusiness(s, transfers);
        trimBusinessHistory(s);
      } else nextDay(s, t);
      break;
    case 'pitch': {
      const p = pitch(s, cmd.role, t.answers[cmd.role]);
      record(s, t, cmd.role, p.title, 'pitch', '征集提案');
      break;
    }
    default: {
      const p = s.projects.find((item) => item.id === cmd.project)!;
      if (cmd.kind === 'approve') startProject(s, p, cmd.channel, transfers, cmd.workers);
      else if (cmd.kind === 'reject') rejectProject(s, p);
      else {
        const a = t.answers[p.author];
        p.description = a?.note ?? `${p.description.slice(0, 95)} · ${cmd.brief}`;
        p.title = a?.title ?? p.title;
        p.cost = a?.cost ?? Math.max(1000, Math.round(p.cost * 0.8));
        p.days = projectDays(p.cost);
        if (a) {
          if (a.readme) p.readme = a.readme;
          else delete p.readme;
          p.channel = a.channel;
          if (p.kind === 'product') p.price = a.price;
        }
        record(s, t, p.author, p.title, 'revise', '按要求修订');
      }
    }
  }
  if (isBusiness(s)) refreshBusiness(s);
  s.log = s.log.slice(-180);
  return s;
}
