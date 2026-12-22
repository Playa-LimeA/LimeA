import { z } from 'zod';
import type { ChatRoom, World } from './world.ts';
import { listed } from './commerce.ts';
import { revisionLimit } from './hosting.ts';

export const ticketLimit = 120;
export const delegationCommand = z.strictObject({
  kind: z.literal('delegate'),
  action: z.enum(['execute', 'authorize', 'revoke', 'publish']),
  id: z.number().int().positive().max(ticketLimit),
});
export type DelegationCommand = z.infer<typeof delegationCommand>;

interface Item {
  id: number;
  day: number;
  role: Exclude<ChatRoom, 'meeting'>;
  source: 'model' | 'local';
  title: string;
}

export interface Ticket extends Item {
  summary: string;
  /** 限一次动作，包含实际支出与资金冻结。 */
  cap: number;
  status: 'pending' | 'authorized' | 'done' | 'revoked' | 'failed' | 'expired';
  receipt?: string;
  paid?: number;
  held?: number;
  request: string;
  /** 从原文、当前报价与标的版本得到的快照，重验时比较，不从此字段反序列化命令。 */
  quote: string;
}
export interface Draft extends Item {
  body: string;
  project: number;
  price: number;
  previous?: number;
  baseVersion: number;
  published?: number;
}

export interface Delegation {
  tickets: Ticket[];
  drafts: Draft[];
}
export function initialDelegation(): Delegation {
  return { tickets: [], drafts: [] };
}

type Workspace = Pick<World, 'commerce' | 'delegation' | 'market' | 'projects' | 'closed'>;
function currentDraft(w: Workspace, d: Draft): boolean {
  const hosting = w.commerce?.hosting;
  const drafts = w.delegation?.drafts;
  return (
    !!hosting &&
    !!drafts &&
    !!w.market &&
    !w.closed &&
    hosting.versions.length < revisionLimit &&
    drafts.findLast((row) => row.project === d.project)?.id === d.id &&
    listed({ projects: w.projects, market: w.market }).some(
      (p) => p.id === d.project && p.price === d.price,
    ) &&
    (hosting.live.find((site) => site.project === d.project)?.version ?? 0) ===
      (d.published ?? d.baseVersion)
  );
}

export function canPublishDraft(w: Workspace, d: Draft): boolean {
  return !d.published && currentDraft(w, d);
}
export function canReviseDraft(w: Workspace, d: Draft): boolean {
  return currentDraft(w, d) && w.delegation!.drafts.length < revisionLimit;
}
