import type {
  TeamGroupAudience,
  TeamGroupGuidanceTarget,
  TeamGroupRequest,
} from '../../../../shared/contracts/team-group.ts';
import type { TeamGroupDraft } from './team-group-draft.ts';

export type TeamGroupSend = {
  input: Extract<TeamGroupRequest, { op: 'send' }>;
  revision: number;
  status: 'sending' | 'unconfirmed';
};

export type TeamGroupSends = ReadonlyMap<string, TeamGroupSend>;

export function prepareGroupSend(
  sends: TeamGroupSends,
  roomId: string,
  draft: TeamGroupDraft,
  audience: TeamGroupAudience,
  options?: { guidanceTarget?: TeamGroupGuidanceTarget },
): TeamGroupSend | null {
  if (sends.has(roomId) || !draft.text.trim()) return null;
  const guidanceTarget = draft.guidanceTarget ?? options?.guidanceTarget;
  return {
    revision: draft.revision,
    status: 'sending',
    input: {
      op: 'send',
      roomId,
      requestKey: crypto.randomUUID(),
      text: draft.text.trim(),
      audience: guidanceTarget ? { kind: 'none' } : audience,
      ...(guidanceTarget ? { guidanceTarget } : {}),
      ...(!guidanceTarget && draft.quote ? { replyToId: draft.quote.id } : {}),
    },
  };
}

export function isGroupSendUnconfirmed(sends: TeamGroupSends, roomId: string): boolean {
  return sends.get(roomId)?.status === 'unconfirmed';
}

/** The send settled without a receipt; keep the snapshot so it can be verified or abandoned. */
export function markGroupSendUnconfirmed(sends: TeamGroupSends, roomId: string): TeamGroupSends {
  const submitted = sends.get(roomId);
  if (!submitted || submitted.status === 'unconfirmed') return sends;
  return new Map(sends).set(roomId, { ...submitted, status: 'unconfirmed' });
}

/** The send received a definite answer; drop its snapshot. */
export function settleGroupSend(sends: TeamGroupSends, roomId: string): TeamGroupSends {
  if (!sends.has(roomId)) return sends;
  const next = new Map(sends);
  next.delete(roomId);
  return next;
}

/** Only a settled, unconfirmed send can be abandoned; its draft stays untouched. */
export function abandonGroupSend(
  sends: TeamGroupSends,
  roomId: string,
  pending: boolean,
): TeamGroupSends {
  if (pending || !isGroupSendUnconfirmed(sends, roomId)) return sends;
  return settleGroupSend(sends, roomId);
}
