import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  callBudget,
  lastDay,
  roles,
  type WorldRequest,
  type WorldSummary,
  type WorldView,
} from '../../../shared/games/limea-world/world.ts';
import type { GameMatchRecord, GameSeatRecord, GameStore } from '../../ports/game-store.ts';
import type { RoutedGameService } from '../kernel/game-router.ts';
import { createMatchRuntime, type MatchRuntime } from '../kernel/match-runtime.ts';
import {
  callCharacterModel,
  GameCenterError,
  type GameCharacterSource,
  type GameModelGateway,
  type SeatModelAssignment,
} from '../kernel/model-calls.ts';
import { prompt, responseFor, type ResponseData } from './agents.ts';
import { initial, plan, resolveTurn, turnMessages, type State, type Turn } from './rules.ts';

interface Deps {
  store: GameStore;
  model: GameModelGateway;
  characters: GameCharacterSource;
  emit: (view: WorldView) => void;
  log: (message: string) => void;
}
type Runtime = MatchRuntime<State>;
const game = 'limea-world';
const now = () => Date.now();
function summary(record: GameMatchRecord): WorldSummary {
  const state = record.state as State;
  return {
    id: record.matchId,
    company: state.company,
    cash: state.cash,
    roundIndex: state.day - 1,
    roundCount: lastDay,
    seatNames: record.seats.map((x) => x.displayName),
    updatedAt: record.updatedAt,
    status: record.status,
  };
}
function nextActor(t: Turn) {
  return t.actors.find((r) => !t.answers[r]);
}
function view(rt: Runtime): WorldView {
  const { seed: _seed, taskState: t, ...world } = rt.state;
  const role = t && nextActor(t);
  return {
    ...world,
    id: rt.id,
    status: rt.status,
    sequence: rt.record.sequence,
    calls: rt.modelCalls,
    task:
      t && role
        ? {
            failed: t.failed,
            role,
            step: Object.keys(t.answers).length + 1,
            total: t.actors.length,
            ...(t.command.kind === 'ask'
              ? { room: t.command.role, pendingMessages: turnMessages(rt.state, t, role) }
              : {}),
          }
        : null,
  };
}
async function create(deps: Deps, input: Extract<WorldRequest, { op: 'create-match' }>) {
  const id = randomUUID();
  if (new Set(input.assignments.map((p) => p.role)).size !== input.assignments.length)
    throw new GameCenterError('game-invalid-request');
  const library = input.assignments.some((p) => p.characterId) ? await deps.characters.list() : [];
  const people: State['people'] = [];
  const seats: GameSeatRecord[] = [
    {
      seatId: 'owner',
      position: 0,
      kind: 'user',
      displayName: input.userName?.slice(0, 64) || '老板',
    },
  ];
  const seatModels: Record<string, SeatModelAssignment> = {};
  for (const role of roles) {
    const pick = input.assignments.find((x) => x.role === role);
    if (!pick?.characterId) {
      people.push({ role, name: '', instruction: '', model: '' });
      continue;
    }
    const card = library.find((x) => x.characterId === pick.characterId);
    if (!card) throw new GameCenterError('game-character-missing');
    const selection = input.models?.[pick.characterId];
    const info = await deps.model.describe(selection);
    if (!info) throw new GameCenterError('game-model-unavailable');
    seats.push({
      seatId: role,
      kind: 'character',
      position: seats.length,
      displayName: card.name.slice(0, 80),
      characterId: card.characterId,
      characterRevision: card.revision,
    });
    seatModels[role] = { label: info.label, ...(selection ? { selection } : {}) };
    people.push({ ...pick, name: card.name, model: info.label });
  }
  await deps.store.createGameMatch({
    matchId: id,
    game,
    ruleVersion: 1,
    seats,
    state: initial(input.company, people, randomInt(0x100000000)),
    options: { seatModels },
    now: now(),
  });
  return id;
}

export function createWorldService(deps: Deps): RoutedGameService<WorldRequest> {
  const rt = createMatchRuntime<State, WorldView>({
    game,
    ruleVersion: 1,
    callConcurrency: 1,
    store: deps.store,
    now,
    emit: deps.emit,
    loadExtra: (record) => {
      if (record.ruleVersion !== 1) throw new GameCenterError('game-invalid-request');
      return undefined;
    },
    isFinished: (s) => s.closed,
    resultOf: (s) => ({ cash: s.cash, followers: s.followers }),
    view,
    onPause: ({ state }) => ({
      ...state,
      taskState: state.taskState ? { ...state.taskState, failed: true } : null,
    }),
  });
  // 即使同一存档被同时重连，也只建立一条提交队列。
  const loading = new Map<string, Promise<Runtime>>();
  async function load(id: string) {
    const existing = loading.get(id);
    if (existing) return existing;
    const promise = rt.load(id);
    loading.set(id, promise);
    try {
      return await promise;
    } finally {
      loading.delete(id);
    }
  }
  function start(run: Runtime, id: string) {
    const current = () =>
      run.status === 'active' && run.state.taskState?.id === id && !run.state.taskState.failed;
    async function fail() {
      await rt
        .serial(run, async () => {
          if (!current()) return;
          await rt.commit(
            run,
            { ...run.state, taskState: { ...run.state.taskState!, failed: true } },
            { actor: 'system', seat: null, action: { op: 'interrupted' } },
          );
          rt.publish(run);
        })
        .catch(() => deps.log('world-task-save-failed'));
    }
    run.queue.enqueue({
      priority: 0,
      onExpire: () => void fail(),
      run: async (signal) => {
        try {
          while (!signal.aborted && current()) {
            const task = run.state.taskState!;
            const seat = nextActor(task)!;
            if (run.modelCalls >= callBudget) {
              await fail();
              return;
            }
            const response = responseFor(task, seat);
            const raw = await callCharacterModel({ ...deps, now }, run, {
              seat,
              purpose: 'world-' + task.command.kind,
              round: run.state.day,
              prompt: prompt(run.state, task, seat),
              schema: z.toJSONSchema(response),
              timeoutMs: 45000,
              signal,
            });
            const answer: ResponseData = response.parse(raw);
            await rt.serial(run, async () => {
              if (signal.aborted || !current()) return;
              const updated = { ...task, answers: { ...task.answers, [seat]: answer } };
              const state = nextActor(updated)
                ? { ...run.state, taskState: updated }
                : resolveTurn(run.state, updated);
              await rt.commit(run, state, {
                actor: 'character',
                seat,
                action: { op: 'response', id },
              });
              rt.publish(run);
            });
          }
        } catch {
          if (!signal.aborted) await fail();
        }
      },
    });
  }

  async function act(run: Runtime, input: Extract<WorldRequest, { op: 'act' }>) {
    const cmd = input.command;
    if (run.status !== 'active') throw new GameCenterError('game-not-active');
    if (input.sequence !== run.record.sequence) throw new GameCenterError('game-conflict');
    const task = run.state.taskState;
    let next: State;
    if (cmd.kind === 'cancel' || cmd.kind === 'retry' || cmd.kind === 'local') {
      if (!task || (cmd.kind !== 'cancel' && !task.failed)) throw new GameCenterError('game-rule');
      if (cmd.kind === 'retry') {
        if (run.modelCalls >= callBudget) throw new GameCenterError('game-rule');
        next = { ...run.state, taskState: { ...task, id: randomUUID(), failed: false } };
      } else
        next =
          cmd.kind === 'local' ? resolveTurn(run.state, task) : { ...run.state, taskState: null };
    } else {
      if (task) throw new GameCenterError('game-rule');
      const turn = plan(run.state, cmd, randomUUID(), run.modelCalls);
      next = turn.actors.length ? { ...run.state, taskState: turn } : resolveTurn(run.state, turn);
    }
    const saved = await rt.commit(
      run,
      next,
      { seat: 'owner', actor: 'user', action: cmd },
      input.clientActionId,
    );
    if (saved === 'duplicate') return;
    if (cmd.kind === 'cancel') run.queue.abortAll();
    if (next.taskState && !next.taskState.failed) start(run, next.taskState.id);
  }
  return {
    summary,
    pauseAll: rt.pauseAll,
    recover: rt.recover,
    close: rt.close,
    async request(input) {
      if (input.op === 'list-matches') {
        const list = await deps.store.listGameMatches({ game, limit: 30 });
        return {
          op: 'list-matches',
          game,
          matches: list.filter((r) => r.ruleVersion === 1).map(summary),
        };
      }
      const id = input.op === 'create-match' ? await create(deps, input) : input.matchId;
      const runtime = await load(id);
      if (input.op === 'get-match' || input.op === 'create-match')
        return { op: 'match', game, view: view(runtime) };
      const updated = await rt.act(
        id,
        async (run) => {
          if (input.op === 'act') await act(run, input);
          if (input.op === 'pause' && run.status === 'active') await rt.pauseOne(run);
          if (input.op === 'resume' && run.status === 'paused')
            await rt.commit(
              run,
              run.state,
              { actor: 'user', seat: 'owner', action: { op: 'resume' } },
              null,
              'active',
            );
        },
        input.op === 'act' ? input.clientActionId : undefined,
      );
      return { op: 'match', game, view: updated };
    },
  };
}
