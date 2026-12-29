import { catalogLimit } from './web-directory.ts';
import {
  directorCommand,
  worldModelSchema,
  callLimitSchema,
  speechCallLimitSchema,
  type Director,
  type Usage,
} from './director.ts';
import { delegationCommand, type Delegation } from './delegation.ts';
import type { JudgementRole } from './judgements.ts';
import { shopCommand, type Commerce } from './commerce.ts';
import { hostingCommand } from './hosting.ts';
import { promotionCommand } from './promotions.ts';
import { marketActions, type MarketView, type MarketOffer } from './market.ts';
import { lastDay, monthEnd, monthStart } from './calendar.ts';
import {
  canAssign,
  departmentStaff,
  productionDays,
  staffWages,
  type Staffing,
} from './staffing.ts';
import { z } from 'zod';
import type { ReplyTable } from '../reply-table.ts';
import type { Handoff } from './handoff.ts';
import type { PostChannel } from './chat-post.ts';
import type { AssetSelection, PostAssetId } from './post-assets.ts';

export const roles = [
  'assistant',
  'product',
  'studio',
  'growth',
  'rivalA',
  'rivalB',
  'forum',
  'video',
  'press',
  'blogA',
  'blogB',
  'buyer',
  'teams',
  'fans',
] as const;
export type Role = (typeof roles)[number];
export const staff = ['assistant', 'product', 'studio', 'growth'] as const;
export const openings = ['mixed', 'software', 'media'] as const;
export type Opening = (typeof openings)[number];
export const openingIdeas = {
  mixed: ['photo', 'friday'],
  software: ['photo', 'sunset'],
  media: ['friday', 'radio'],
} as const satisfies Record<Opening, readonly [string, string]>;
export const channels = ['forum', 'video'] as const;
export type Channel = (typeof channels)[number];
export { lastDay };
export const overhead = 20000;
export const initialCash = 100000;
const role = z.enum(roles);
const assignment = z.strictObject({
  role,
  characterId: z.string().min(1).max(128).optional(),
  instruction: z.string().trim().max(240),
});
export type Assignment = z.infer<typeof assignment>;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const project = z.number().int().positive();
const channel = z.enum(channels);
const command = z.discriminatedUnion('kind', [
  directorCommand,
  z.strictObject({ kind: z.literal('call-limit'), callLimit: callLimitSchema }),
  delegationCommand,
  ...marketActions,
  shopCommand,
  hostingCommand,
  promotionCommand,
  z.strictObject({ kind: z.literal('hire'), candidate: id }),
  z.strictObject({ kind: z.literal('rest'), worker: id }),
  z.strictObject({ kind: z.literal('raise'), worker: id }),
  z.strictObject({
    kind: z.literal('approve'),
    project,
    channel,
    workers: z.number().int().min(1).max(3).optional(),
  }),
  z.strictObject({ kind: z.literal('reject'), project }),
  z.strictObject({ kind: z.literal('revise'), project, brief: z.string().trim().min(1).max(140) }),
  z.strictObject({ kind: z.literal('pitch'), role: z.enum(['product', 'studio', 'growth']) }),
  z.strictObject({
    kind: z.literal('ask'),
    role: z.enum([...staff, 'meeting']),
    text: z.string().trim().min(1).max(360),
    attachmentId: z.uuid().optional(),
    handoffId: z.number().int().positive().optional(),
  }),
  z.strictObject({ kind: z.literal('advance') }),
  z.strictObject({ kind: z.literal('cancel') }),
  z.strictObject({ kind: z.literal('retry') }),
  z.strictObject({ kind: z.literal('local') }),
]);
export type Command = z.infer<typeof command>;
export type ChatRoom = Extract<Command, { kind: 'ask' }>['role'];
// 仅开局或读档传递已锁定的公开搜索文档，不进入 command 或存档。
const webCatalog = z.string().min(1).max(catalogLimit).optional();
export const worldRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list-matches') }),
  z.strictObject({
    op: z.literal('create-match'),
    // 旧客户端没有此字段，继续使用原本的一次性销售规则。
    market: z.union([z.literal(true), z.literal('commerce'), z.literal('director')]).optional(),
    opening: z.enum(openings).optional(),
    worldModel: worldModelSchema.optional(),
    callLimit: callLimitSchema.optional(),
    speechCallLimit: speechCallLimitSchema.optional(),
    webCatalog,
    company: z.string().trim().min(1).max(24),
    assignments: z.array(assignment).max(roles.length),
    userName: z.string().max(64).optional(),
    models: z
      .record(
        z.string().min(1).max(128),
        z.strictObject({
          profileId: z.string().min(1).max(128),
          offeringId: z.string().min(1).max(256),
        }),
      )
      .optional(),
  }),
  z.strictObject({ op: z.literal('get-match'), matchId: id }),
  z.strictObject({ op: z.literal('resume'), matchId: id, webCatalog }),
  z.strictObject({ op: z.literal('pause'), matchId: id }),
  z.strictObject({
    op: z.literal('act'),
    matchId: id,
    sequence: z.number().int().nonnegative(),
    clientActionId: id.min(8),
    command,
  }),
]);
export type WorldRequest = z.infer<typeof worldRequestSchema>;
export interface Project {
  id: number;
  /** 未记录提案日期的旧项目都属于首月。 */
  proposedDay?: number;
  title: string;
  author: Role;
  kind: 'content' | 'product';
  /** 公开摘要，供市场评估及发布。 */
  description: string;
  /** 内部图文企划。旧项目和仅提供摘要的答复可以没有正文。 */
  readme?: string;
  cost: number;
  days: number;
  price: number;
  channel: Channel;
  status: 'idea' | 'active' | 'sold' | 'rejected';
  started?: number;
  workerIds?: string[];
  due: number;
  reach: number;
  orders: number;
  refunds: number;
  revenue: number;
  followers: number;
}
export function monthlyProposalLimitReached(projects: Project[], day: number) {
  const first = monthStart(day);
  return projects.filter((p) => (p.proposedDay ?? 1) >= first).length >= 60;
}
export function canPropose(projects: Project[], day: number) {
  return (
    !monthlyProposalLimitReached(projects, day) &&
    projects.filter((p) => p.status === 'idea').length < 6
  );
}

export function projectDue(w: Pick<World, 'day' | 'market'>, days: number) {
  return w.day + days - (w.market ? 1 : 0);
}
type SchedulingWorld = Pick<World, 'day' | 'projects' | 'market' | 'people' | 'staffing'>;

/** 待批时用于预览，立项后只读已锁定的排期。 */
export function projectSchedule(w: SchedulingWorld, p: Project, workers = 1) {
  if (p.status !== 'idea') return { workerIds: p.workerIds ?? [], days: p.days, due: p.due };
  const team = departmentStaff(w, p.author).filter(canAssign).slice(0, workers);
  const ability = team.reduce((sum, member) => sum + member.ability, 0);
  const days = ability ? productionDays(p.days, ability) : p.days;
  return { workerIds: team.map((member) => member.id), days, due: projectDue(w, days) };
}

export function accruedWages(w: Pick<World, 'staffing' | 'day'>) {
  return staffWages(w.staffing, w.day);
}
export function monthlyPayroll(w: Pick<World, 'staffing' | 'day'>) {
  return overhead + staffWages(w.staffing, monthEnd(w.day));
}
export function offerRole(kind: MarketOffer['kind']) {
  return kind === 'service' ? 'studio' : 'growth';
}
export function hasSample(w: Pick<World, 'projects' | 'market'>, exceptProject?: number) {
  return w.projects.some(
    (p) =>
      p.kind === 'content' &&
      p.status === 'sold' &&
      p.id !== exceptProject &&
      !w.market?.paused.includes(p.id),
  );
}
export function canPauseListing(w: Pick<World, 'projects' | 'market'>, project: Project): boolean {
  return (
    project.kind !== 'content' ||
    !w.market?.offers.some((o) => o.kind === 'sponsor' && o.bid) ||
    hasSample(w, project.id)
  );
}
export function occupied(
  w: Pick<World, 'people' | 'projects' | 'market' | 'staffing'>,
  role: Role,
  exceptOffer?: number,
) {
  if (w.staffing)
    return departmentStaff(w, role).every(
      (worker) =>
        !canAssign(worker) &&
        !(worker.assignment?.kind === 'bid' && worker.assignment.id === exceptOffer),
    );
  const key = (r: Role) => {
    const card = w.market && w.people.find((p) => p.role === r)?.characterId;
    return card ? 'person:' + card : 'role:' + r;
  };
  const same = (r: Role) => key(role) === key(r);
  return (
    w.projects.some((p) => p.status === 'active' && same(p.author)) ||
    w.market?.contracts.some((c) => c.status === 'working' && same(offerRole(c.kind))) ||
    w.market?.offers.some((o) => o.id !== exceptOffer && o.bid && same(offerRole(o.kind)))
  );
}
/** 待批提案在详情页和聊天中遵循相同的立项条件。 */
export function approvalProblem(
  w: SchedulingWorld & Pick<World, 'cash'>,
  p: Project,
  workers?: number,
) {
  if (p.cost > w.cash - (w.market?.held ?? 0)) return 'noMoney';
  const schedule = projectSchedule(w, p, workers);
  if (!w.market && schedule.due > lastDay) return 'late';
  if (w.staffing) {
    if (!schedule.workerIds.length || schedule.workerIds.length !== (workers ?? 1))
      return 'occupied';
  } else if (workers !== undefined || occupied(w, p.author)) return 'occupied';
  return null;
}
export interface Decision {
  role: Role;
  source: 'model' | 'local';
  day: number;
  note: string;
  purpose: 'pitch' | 'market' | 'talk' | 'revise';
  subject: string;
}
export interface World {
  callLimit?: number | null;
  staffing?: Staffing;
  handoffs?: Handoff[];
  director?: Director;
  delegation?: Delegation;
  commerce?: Commerce;
  market?: MarketView;
  company: string;
  day: number;
  cash: number;
  followers: number;
  closed: boolean;
  people: (Assignment & { name: string; model: string })[];
  projects: Project[];
  ledger: { day: number; amount: number; label: string }[];
  posts: {
    day: number;
    author: Role;
    channel: PostChannel;
    text: string;
    /** 团队投稿独立填写标题。旧动态及自动上线的项目沿用原有摘要。 */
    title?: string;
    assetId?: PostAssetId;
    /** 本机资产库的稳定引用。只有渲染端解析图片，不随动态传给模型。 */
    libraryId?: string;
    svg?: string;
  }[];
  messages: {
    day: number;
    role: Role | 'owner';
    room: ChatRoom;
    followupFrom?: Role;
    text: string;
    table?: ReplyTable;
    assets?: AssetSelection;
    /** 本局动态按顺序追加，回执沿用电脑里 live-N 的下标。 */
    postIndex?: number;
    ticketId?: number;
    handoffId?: number;
    draftId?: number;
    /** 仅在发言和提案一起落盘后关联，详情跟随项目当前状态。 */
    proposalId?: number;
    /** 回执记录本次调整，点击时仍读取原提案的最新内容。 */
    proposalRevision?: { previousCost: number; cost: number };
    /** 整轮结算后保存实际扣款和发布日期。 */
    proposalApproval?: { cost: number; due: number };
    /** 保留原卡片和企划书，驳回回执只引用原编号。 */
    proposalRejection?: true;
  }[];
  log: Decision[];
  heat: Record<Channel, number>;
  rivals: { name: string; score: number }[];
}
export type WorldReplyFailure = 'unavailable' | 'request' | 'timeout' | 'format';
export type WorldActivity =
  'search' | 'read' | 'table' | 'assets' | 'correct' | 'colleagues' | 'workload';

export interface WorldView extends World {
  usage?: Usage;
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  calls: number;
  task: {
    handoff?: Handoff;
    work?: JudgementRole | 'order' | 'build';
    role: Role;
    failed: boolean;
    failure?: WorldReplyFailure;
    activity?: WorldActivity;
    followupFrom?: Role;
    step: number;
    total: number;
    room?: ChatRoom;
    pendingMessages?: World['messages'];
    /** 仅当前发言人的未定稿正文，revision 在本次对局动作序号内递增。 */
    preview?: { text: string; revision: number };
  } | null;
}
export interface WorldSummary {
  market?: boolean;
  packVersion?: number;
  id: string;
  company: string;
  seatNames: string[];
  roundIndex: number;
  roundCount: number;
  updatedAt: number;
  status: string;
  cash: number;
}
