import { randomUUID } from 'node:crypto';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import {
  teamGroupRequestSchema,
  type TeamGroupChange,
  type TeamGroupRequest,
  type TeamGroupResult,
  type TeamGroupRoom,
} from '../../shared/contracts/team-group.ts';
import type { BackendModelContext } from '../../shared/protocol/backend.ts';
import type {
  TeamGroupClaim,
  TeamGroupRouting,
  TeamGroupRoutingChoice,
  TeamGroupRoutingRef,
  TeamGroupRun,
  TeamGroupStore,
} from '../ports/team-group-store.ts';
import { errorCode } from './session-input-service.ts';

const liveUpdateInterval = 80;
const routingTimeoutMs = 5000;
const fallbackRouting: TeamGroupRoutingChoice = { kind: 'fallback' };

interface RoomDispatch {
  pending: boolean;
  task?: Promise<void>;
  preparation?: { claim: TeamGroupClaim; controller: AbortController };
  routing?: { target: TeamGroupRoutingRef; controller: AbortController };
}

function sameRouting(current: TeamGroupRoutingRef | null, target: TeamGroupRoutingRef) {
  return current?.batchId === target.batchId && current.generation === target.generation;
}

interface LiveReply {
  owner: TeamGroupRun;
  runId?: string;
  text: string;
  timer?: ReturnType<typeof setTimeout>;
}

export function createTeamGroupService(options: {
  store: TeamGroupStore;
  ready: Promise<unknown>;
  resolveModel(characterId: string): Promise<BackendModelContext | null>;
  route?(input: TeamGroupRouting, signal: AbortSignal): Promise<TeamGroupRoutingChoice>;
  start(claim: TeamGroupClaim, model: BackendModelContext): Promise<{ runId: string }>;
  cancel(runId: string): void;
  changed(change: TeamGroupChange): void;
  onError(error: unknown): void;
  createToolTitleFormatter?: () => (item: { tool?: string; title?: string }) => string;
}) {
  const instanceId = randomUUID();
  const dispatches = new Map<string, RoomDispatch>();
  const live = new Map<string, LiveReply>();
  const unconfirmed = new Map<string, TeamGroupRun>();
  const versions = new Map<string, number>();
  const terminalEvents = new Set<Promise<void>>();
  let recovery: Promise<void> | undefined;
  let paused = false;
  let closed = false;

  function changed(change: TeamGroupChange) {
    if (closed) return;
    if (change.roomId) versions.set(change.roomId, (versions.get(change.roomId) ?? 0) + 1);
    options.changed(change);
  }

  function recover() {
    return (recovery ??= options.ready
      .then(() => options.store.recoverTeamGroupReplies())
      .catch((error) => {
        recovery = undefined;
        throw error;
      }));
  }

  function clearLive(sessionId: string) {
    const reply = live.get(sessionId);
    if (reply?.timer) clearTimeout(reply.timer);
    live.delete(sessionId);
  }

  const refOf = ({ replyId, attempt, generation }: TeamGroupRun) => ({
    replyId,
    attempt,
    generation,
  });

  async function routePending(
    state: RoomDispatch,
    { roomId, batchId, generation }: TeamGroupRoutingRef,
  ) {
    const target = { roomId, batchId, generation };
    const controller = new AbortController();
    state.routing = { target, controller };
    try {
      const current = await options.store.readTeamGroupRouting(roomId);
      if (
        !current ||
        !sameRouting(current, target) ||
        controller.signal.aborted ||
        paused ||
        closed
      )
        return;
      let choice = fallbackRouting;
      if (
        options.route &&
        !current.fallbackOnly &&
        current.candidates.length > 1 &&
        (await options.store.claimTeamGroupRouting(target)) &&
        !controller.signal.aborted
      ) {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(routingTimeoutMs)]);
        const deadline = new Promise<TeamGroupRoutingChoice>((resolve) => {
          signal.addEventListener('abort', () => resolve(fallbackRouting), { once: true });
        });
        choice = await Promise.race([
          options.route(current, signal).catch(() => fallbackRouting),
          deadline,
        ]);
      }
      if (controller.signal.aborted || paused || closed) return;
      const selection = { ...target, choice };
      try {
        await options.store.resolveTeamGroupRouting(selection);
      } catch (error) {
        options.onError(error);
        if (controller.signal.aborted || paused || closed) return;
        try {
          await options.store.resolveTeamGroupRouting(selection);
        } catch (retryError) {
          options.onError(retryError);
          pause();
          return;
        }
      }
      state.pending = true;
      changed({ roomId });
    } finally {
      controller.abort();
      delete state.routing;
    }
  }

  async function dispatch(roomId: string, state: RoomDispatch) {
    while (state.pending && !closed && !paused) {
      state.pending = false;
      const routing = await options.store.readTeamGroupRouting(roomId);
      if (routing) {
        if (!closed && !paused) await routePending(state, routing);
        continue;
      }
      const claim = await options.store.claimTeamGroupReply(roomId);
      if (!claim || closed || paused) continue;
      const controller = new AbortController();
      state.preparation = { claim, controller };
      const ref = refOf(claim);
      changed({ roomId });
      try {
        const model = await Promise.race([
          options.resolveModel(claim.characterId).catch(() => null),
          new Promise<null>((resolve) => {
            controller.signal.addEventListener('abort', () => resolve(null), { once: true });
          }),
        ]);
        if (controller.signal.aborted || !(await options.store.canStartTeamGroupReply(ref)))
          continue;
        if (closed || paused || controller.signal.aborted) continue;
        if (!model) {
          if (await options.store.failTeamGroupReply({ ...ref, errorCode: 'model-unavailable' }))
            state.pending = true;
          continue;
        }
        for (const [sessionId, reply] of live)
          if (reply.owner.roomId === roomId) clearLive(sessionId);
        const reply: LiveReply = { owner: claim, text: '' };
        live.set(claim.sessionId, reply);
        const started = await options.start(claim, model);
        reply.runId = started.runId;
      } catch (error) {
        clearLive(claim.sessionId);
        const code = errorCode(error);
        if (code === 'conversation-storage-failed') {
          pause();
        } else if (
          await options.store.failTeamGroupReply({ ...ref, errorCode: code || 'dispatch-failed' })
        )
          state.pending = true;
      } finally {
        controller.abort();
        delete state.preparation;
        changed({ roomId, departments: true });
      }
    }
  }

  function wake(roomId: string) {
    if (closed || paused) return;
    const current = dispatches.get(roomId);
    if (current) {
      current.pending = true;
      return;
    }
    const state: RoomDispatch = { pending: true };
    dispatches.set(roomId, state);
    state.task = dispatch(roomId, state)
      .catch(options.onError)
      .finally(() => {
        dispatches.delete(roomId);
        if (state.pending) wake(roomId);
      });
  }

  async function handleChanges(roomIds: string[], cancelRunIds: string[]) {
    for (const runId of cancelRunIds) options.cancel(runId);
    for (const roomId of roomIds) {
      changed({ roomId, departments: true });
      const dispatch = dispatches.get(roomId);
      const routing = dispatch?.routing;
      if (routing) {
        try {
          if (!sameRouting(await options.store.readTeamGroupRouting(roomId), routing.target))
            routing.controller.abort();
        } catch (error) {
          options.onError(error);
        }
      }
      const prep = dispatch?.preparation;
      if (prep) {
        try {
          if (!(await options.store.canStartTeamGroupReply(refOf(prep.claim))))
            prep.controller.abort();
        } catch (error) {
          options.onError(error);
        }
      }
      wake(roomId);
    }
  }

  function defaultToolTitle(item: { tool?: string; title?: string }) {
    const title = item.title?.trim();
    if (title) return title;
    return item.tool ? item.tool.replace(/^plugin_[a-f0-9]+_/i, '') : '';
  }

  function snapshot(room: TeamGroupRoom, version: number): TeamGroupRoom {
    const reply = [...live.values()].find(({ owner }) => owner.roomId === room.roomId);
    const uncertain = unconfirmed.get(room.roomId);
    const batch =
      room.batch &&
      ((paused && room.batch.status === 'routing') ||
        (uncertain?.batchId === room.batch.id && uncertain.generation === room.batch.generation))
        ? { ...room.batch, status: 'unconfirmed' as const }
        : room.batch;
    const hasTools = room.messages.some((message) =>
      message.replies.some((value) => value.tools?.length),
    );
    const formatTitle = hasTools
      ? (options.createToolTitleFormatter?.() ?? defaultToolTitle)
      : defaultToolTitle;
    const messages =
      reply?.text || uncertain || hasTools
        ? room.messages.map((message) => ({
            ...message,
            replies: message.replies.map((value) => {
              const tools = value.tools?.length
                ? value.tools.map((item) => ({
                    title: formatTitle(item as { tool?: string; title?: string }),
                    status: item.status,
                    count: item.count,
                  }))
                : undefined;
              const projected = tools ? { ...value, tools } : value;
              if (
                uncertain?.replyId === value.id &&
                uncertain.attempt === value.attempt &&
                value.status === 'running'
              )
                return { ...projected, status: 'unconfirmed' as const, text: null };
              return reply?.owner.replyId === value.id &&
                reply.owner.attempt === value.attempt &&
                value.status === 'running'
                ? { ...projected, text: reply.text }
                : projected;
            }),
          }))
        : room.messages;
    return { ...room, batch, messages, instanceId, version };
  }

  function pause() {
    if (paused) return;
    paused = true;
    for (const [roomId, state] of dispatches) {
      state.preparation?.controller.abort();
      state.routing?.controller.abort();
      changed({ roomId });
    }
  }

  async function terminal(event: RunEvent, owner?: TeamGroupRun) {
    const resolved = owner ?? (await options.store.teamGroupRun(event.runId));
    if (!resolved || closed) return;
    const current = live.get(event.sessionId);
    if (current?.owner.attempt === resolved.attempt) clearLive(event.sessionId);
    if (event.type === 'run-unconfirmed') {
      try {
        await options.store.markTeamGroupRunUnconfirmed(event.runId);
      } catch (error) {
        unconfirmed.set(resolved.roomId, resolved);
        options.onError(error);
      }
    }
    changed({ roomId: resolved.roomId, departments: true });
    wake(resolved.roomId);
  }

  return {
    recover,
    pause,
    onScheduleChanged(roomId: string) {
      changed({ roomId, plans: true });
    },
    async wakeScheduled(roomId: string) {
      await recover();
      wake(roomId);
    },
    async request(raw: TeamGroupRequest): Promise<TeamGroupResult> {
      const command = teamGroupRequestSchema.parse(raw);
      await recover();
      const roomId = 'roomId' in command ? command.roomId : undefined;
      const version = roomId ? (versions.get(roomId) ?? 0) : 0;
      const { result, cancelRunIds, changedRoomIds } = await options.store.teamGroupCommand(
        command,
        paused ? true : undefined,
      );
      await handleChanges(changedRoomIds, cancelRunIds);
      if (command.op === 'open') wake(command.roomId);
      return result.kind === 'room'
        ? { kind: 'room', room: snapshot(result.room, version) }
        : result;
    },
    onRunEvent(event: RunEvent) {
      if (closed) return;
      const reply = live.get(event.sessionId);
      if (event.type === 'run-finished' || event.type === 'run-unconfirmed') {
        const owner = reply?.runId === event.runId ? reply.owner : undefined;
        const task = terminal(event, owner).catch(options.onError);
        terminalEvents.add(task);
        void task.finally(() => terminalEvents.delete(task));
        return;
      }
      if (event.type === 'tool-updated' && reply?.runId === event.runId) {
        changed({ roomId: reply.owner.roomId });
        return;
      }
      if (
        event.type !== 'output-delta' ||
        reply?.runId !== event.runId ||
        event.offset !== reply.text.length
      )
        return;
      reply.text += event.delta;
      reply.timer ??= setTimeout(() => {
        delete reply.timer;
        changed({ roomId: reply.owner.roomId });
      }, liveUpdateInterval);
    },
    async onCharacterChanged(characterId: string) {
      await recover();
      if (closed) return;
      const [roomIds, cancelRunIds] = await Promise.all([
        options.store.listTeamGroupRoomsForCharacter(characterId),
        options.store.listRevokedTeamGroupRuns(),
      ]);
      await handleChanges(roomIds, cancelRunIds);
    },
    async dispose() {
      closed = true;
      pause();
      for (const sessionId of live.keys()) clearLive(sessionId);
      await Promise.allSettled([
        ...[...dispatches.values()].map(({ task }) => task),
        ...terminalEvents,
      ]);
    },
  };
}
