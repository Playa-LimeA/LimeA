import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  TeamGroupAudience,
  TeamGroupGuidanceTarget,
  TeamGroupReplyMode,
  TeamGroupRequest,
  TeamGroupRoom,
} from '../../../../shared/contracts/team-group';
import {
  emptyTeamGroupDraft,
  retainGroupGuidanceTarget,
  type TeamGroupDraft,
} from './team-group-draft';
import { loadCompany } from './team-company-store';
import {
  abandonGroupSend,
  isGroupSendUnconfirmed,
  markGroupSendUnconfirmed,
  prepareGroupSend,
  settleGroupSend,
  type TeamGroupSend,
  type TeamGroupSends,
} from './team-group-send';

type Send = Extract<TeamGroupRequest, { op: 'send' }>;
type RoundAction = Extract<
  TeamGroupRequest,
  { op: 'stop' | 'continue' | 'cancelRemaining' | 'retry' }
>;
type SetReplyMode = Extract<TeamGroupRequest, { op: 'setReplyMode' }>;

export function useTeamGroupChat(services: DesktopApi, roomId: string | null) {
  const [drafts, setDrafts] = useState<Record<string, TeamGroupDraft>>({});
  const [errors, setErrors] = useState<
    Record<string, { code: string; op: TeamGroupRequest['op'] } | null>
  >({});
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [view, setView] = useState<{
    roomId: string;
    room: TeamGroupRoom | null;
    failed: boolean;
  } | null>(null);
  const [sends, setSends] = useState<TeamGroupSends>(() => new Map());
  const requests = useRef(new Set<string>());
  const refresh = useRef<{
    roomId: string;
    read: () => void;
    apply: (room: TeamGroupRoom) => void;
  } | null>(null);

  useEffect(() => {
    if (!roomId) return;
    let closed = false;
    let reading = false;
    let readAgain = false;
    let generation = 0;
    const show = (room: TeamGroupRoom) =>
      setView((current) => {
        if (
          current?.room?.roomId === room.roomId &&
          current.room.instanceId === room.instanceId &&
          (current.room.version ?? 0) > (room.version ?? 0)
        )
          return current;
        return { roomId, room, failed: false };
      });
    const read = () => {
      if (closed) return;
      if (reading) {
        readAgain = true;
        return;
      }
      reading = true;
      const started = generation;
      void services
        .teamGroup({ op: 'open', roomId })
        .then((result) => {
          if (closed || started !== generation) return;
          if (result.kind !== 'room' || result.room.roomId !== roomId)
            throw new Error('Group conversation unavailable');
          show(result.room);
        })
        .catch(() => {
          if (!closed && started === generation)
            setView((current) => ({
              roomId,
              room: current?.roomId === roomId ? current.room : null,
              failed: true,
            }));
        })
        .finally(() => {
          reading = false;
          if (readAgain) {
            readAgain = false;
            read();
          }
        });
    };
    const off = services.onTeamGroupChanged((change) => {
      if (change.roomId === roomId) read();
    });
    refresh.current = {
      roomId,
      read,
      apply: (room) => {
        generation += 1;
        show(room);
      },
    };
    read();
    return () => {
      closed = true;
      refresh.current = null;
      off();
    };
  }, [roomId, services]);

  const draft = (roomId && drafts[roomId]) || emptyTeamGroupDraft;
  const setDraft = (next: TeamGroupDraft) => {
    if (!roomId) return;
    const batch = view?.roomId === roomId ? view.room?.batch : null;
    const target = batch ? { batchId: batch.id, generation: batch.generation } : null;
    setDrafts((previous) => ({ ...previous, [roomId]: retainGroupGuidanceTarget(next, target) }));
  };
  const read = (target: string) => {
    if (refresh.current?.roomId === target) refresh.current.read();
  };

  async function execute(input: Send | RoundAction | SetReplyMode, submitted?: TeamGroupSend) {
    const id = input.roomId;
    if (requests.current.has(id)) return;
    requests.current.add(id);
    setPending(new Set(requests.current));
    setErrors((previous) => ({ ...previous, [id]: null }));
    try {
      const result = await services.teamGroup(input);
      if (
        (result.kind === 'departments' && input.op !== 'setReplyMode') ||
        (result.kind === 'room' && (input.op === 'setReplyMode' || result.room.roomId !== id))
      )
        throw new Error('Unexpected group operation result');
      if (input.op === 'send') {
        setSends((previous) => settleGroupSend(previous, id));
        if (result.kind === 'room' && submitted)
          setDrafts((previous) => {
            const current = previous[id];
            if (!current || current.revision !== submitted.revision) return previous;
            return {
              ...previous,
              [id]: {
                ...emptyTeamGroupDraft,
                revision: current.revision + 1,
                inputVersion: current.inputVersion + 1,
              },
            };
          });
      }
      if (result.kind === 'error') {
        setErrors((previous) => ({ ...previous, [id]: { code: result.code, op: input.op } }));
        // The guidance was not sent; keep the text but release the stale target so the
        // next send is a fresh, deliberate choice instead of another rejected attempt.
        if (result.code === 'team-group-guidance-target-changed')
          setDrafts((previous) => {
            const current = previous[id];
            if (!current?.guidanceTarget) return previous;
            const { guidanceTarget: _released, ...rest } = current;
            return { ...previous, [id]: rest };
          });
        if (
          result.code === 'team-group-audience-changed' ||
          result.code === 'team-group-invalid-member' ||
          result.code === 'team-group-members-changed'
        )
          await loadCompany({ preserveOnFailure: true }).catch(() => undefined);
      } else if (result.kind === 'room' && refresh.current?.roomId === id)
        refresh.current.apply(result.room);
    } catch {
      if (input.op === 'send') setSends((previous) => markGroupSendUnconfirmed(previous, id));
      setErrors((previous) => ({
        ...previous,
        [id]: {
          code: input.op === 'send' ? 'send-unconfirmed' : 'team-group-unavailable',
          op: input.op,
        },
      }));
    } finally {
      requests.current.delete(id);
      setPending(new Set(requests.current));
      read(id);
    }
  }

  function send(
    audience: TeamGroupAudience,
    options?: { guidanceTarget?: TeamGroupGuidanceTarget },
  ) {
    if (!roomId || requests.current.has(roomId)) return;
    const submitted = prepareGroupSend(sends, roomId, draft, audience, options);
    if (!submitted) return;
    setSends((previous) => new Map(previous).set(roomId, submitted));
    void execute(submitted.input, submitted);
  }

  function abandonSend(): boolean {
    if (!roomId || requests.current.has(roomId) || !isGroupSendUnconfirmed(sends, roomId))
      return false;
    const id = roomId;
    // Update from the latest queue so another room's pending receipt is never overwritten.
    setSends((previous) => abandonGroupSend(previous, id, requests.current.has(id)));
    setErrors((previous) => ({ ...previous, [id]: null }));
    return true;
  }

  function verifySend() {
    const submitted = roomId ? sends.get(roomId) : undefined;
    if (submitted && submitted.status === 'unconfirmed') void execute(submitted.input, submitted);
  }

  const roomView = view?.roomId === roomId ? view : null;
  const error = roomId ? errors[roomId] : null;
  return {
    draft,
    setDraft,
    room: roomView?.room ?? null,
    failed: roomView?.failed ?? false,
    refresh: () => {
      if (roomId) read(roomId);
    },
    pending: !!roomId && pending.has(roomId),
    error: error?.op === 'setReplyMode' ? null : (error?.code ?? null),
    replyModeError: error?.op === 'setReplyMode' ? error.code : null,
    unconfirmed: !!roomId && isGroupSendUnconfirmed(sends, roomId),
    send,
    verifySend,
    abandonSend,
    act: (input: RoundAction) => void execute(input),
    setReplyMode: (replyMode: TeamGroupReplyMode) => {
      if (!roomView?.room || sends.has(roomView.room.roomId)) return;
      void execute({
        op: 'setReplyMode',
        roomId: roomView.room.roomId,
        replyMode,
        expectedRevision: roomView.room.replyModeRevision,
      });
    },
  };
}
