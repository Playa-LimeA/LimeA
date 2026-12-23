import type { StaffRole } from '../../../shared/games/limea-world/chat-invite.ts';
import { staff, type Role } from '../../../shared/games/limea-world/world.ts';
import type { ReplyTable } from '../../../shared/games/reply-table.ts';
import type { ResponseData } from './agents.ts';
import { decisionRequest } from './proposal-decision.ts';
import { revisionRequest } from './proposal-revision.ts';
import { postRequest } from './publications.ts';
import type { State, Turn } from './rules.ts';

// 首轮答复可能暂存提案等动作。补充只记录发言，永远不覆盖同一席位的首轮答复。
export interface Followup {
  from: Role;
  role: StaffRole;
  note?: string;
  table?: ReplyTable;
}

export function isGreeting(t: Turn) {
  const cmd = t.command;
  return (
    cmd.kind === 'ask' &&
    !cmd.attachmentId &&
    /^(?:(?:大家|各位|你们|人)?(?:都)?在[吗么嘛不]|有人[吗么嘛]|大家好|你们好|你好[呀啊]?|早上好|下午好|晚上好|嗨|哈喽|hello|hi)[\s？?！!。~～]*$/iu.test(
      cmd.text.trim(),
    )
  );
}

export function pendingSpeakers(t: Turn): Role[] {
  const first = t.actors.filter((r) => !t.answers[r]);
  const extra = t.followups?.filter((f) => !f.note).map((f) => f.role) ?? [];
  return [...first, ...extra];
}

export function nextSpeaker(t: Turn) {
  return pendingSpeakers(t)[0];
}

export function currentFollowup(t: Turn) {
  if (t.actors.some((r) => !t.answers[r])) return;
  return t.followups?.find((f) => !f.note);
}

export function isFollowup(t: Turn) {
  return !!currentFollowup(t);
}

function eligibleRoles(t: Turn, seat: Role): StaffRole[] {
  const cmd = t.command;
  if (
    cmd.kind !== 'ask' ||
    cmd.role !== 'meeting' ||
    cmd.attachmentId ||
    t.work ||
    isGreeting(t) ||
    postRequest(t) ||
    (t.followups?.length ?? 0) >= 2
  )
    return [];
  return staff.filter(
    (r) =>
      r !== seat && t.actors.includes(r) && t.answers[r] && !t.followups?.some((f) => f.role === r),
  );
}

export function inviteRoles(s: State, t: Turn, seat: Role): StaffRole[] {
  if (!s.director || seat !== nextSpeaker(t)) return [];
  const roles = eligibleRoles(t, seat);
  if (!roles.length || decisionRequest(s, t) || revisionRequest(s, t)) return [];
  return roles;
}

/** 已校验的点名和发言一起暂存。排队顺序随回合保存，重试只接着未完成的发言。 */
export function recordSpeech(t: Turn, seat: Role, answer: ResponseData, invite?: StaffRole): Turn {
  if (seat !== nextSpeaker(t) || (invite && !eligibleRoles(t, seat).includes(invite)))
    throw new Error('game-reply-invalid-speaker');
  const current = currentFollowup(t);
  const next = { ...t };
  if (current) {
    const reply = { ...current, note: answer.note, ...(answer.table && { table: answer.table }) };
    next.followups = t.followups!.map((f) => (f === current ? reply : f));
  } else {
    next.answers = { ...t.answers, [seat]: answer };
  }
  if (invite) next.followups = [...(next.followups ?? []), { from: seat, role: invite }];
  return next;
}
