import type {
  TeamGroupAudience,
  TeamGroupRequest,
} from '../../../../shared/contracts/team-group.ts';
import type { TeamGroupDraft } from './team-group-draft.ts';

export type TeamGroupSend = {
  input: Extract<TeamGroupRequest, { op: 'send' }>;
  revision: number;
};

export function prepareGroupSend(
  sends: ReadonlyMap<string, TeamGroupSend>,
  roomId: string,
  draft: TeamGroupDraft,
  audience: TeamGroupAudience,
  options?: { plainText?: boolean },
): TeamGroupSend | null {
  if (sends.has(roomId) || !draft.text.trim()) return null;
  const plainText = options?.plainText === true;
  return {
    revision: draft.revision,
    input: {
      op: 'send',
      roomId,
      requestKey: crypto.randomUUID(),
      text: draft.text.trim(),
      audience: plainText ? { kind: 'none' } : audience,
      ...(!plainText && draft.quote ? { replyToId: draft.quote.id } : {}),
    },
  };
}

/** Only a settled, unconfirmed send can be abandoned; its draft stays untouched. */
export function abandonGroupSend(
  sends: ReadonlyMap<string, TeamGroupSend>,
  roomId: string,
  pending: boolean,
  error: string | null,
): ReadonlyMap<string, TeamGroupSend> {
  if (pending || error !== 'send-unconfirmed' || !sends.has(roomId)) return sends;
  const next = new Map(sends);
  next.delete(roomId);
  return next;
}
