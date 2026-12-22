import type {
  GameMatchRecord,
  GameStore,
  MysteryLineInput,
  WorldTransfer,
} from '../../ports/game-store.ts';
import { CallQueue } from './call-queue.ts';
import { GameCenterError, type SeatModelAssignment } from './model-calls.ts';

/** 游戏中心共用的对局运行时：载入、同局串行、期望序号与幂等提交、推送、暂停和启动恢复。 */

export type ActiveMatchStatus = 'active' | 'paused' | 'finished' | 'abandoned';

export interface MatchRuntime<TState, TExtra = undefined> {
  id: string;
  record: GameMatchRecord;
  state: TState;
  status: ActiveMatchStatus;
  modelLabel: string;
  seatModels: Record<string, SeatModelAssignment>;
  queue: CallQueue;
  chain: Promise<unknown>;
  modelCalls: number;
  extra: TExtra;
}

export interface MatchChange {
  seat: string | null;
  actor: 'user' | 'character' | 'system';
  action: unknown;
  /** 剧本杀：随这次动作同一事务写入的发言。 */
  mysteryLines?: MysteryLineInput[];
  worldTransfers?: WorldTransfer[];
}

export interface MatchRuntimeOptions<TState, TView, TExtra = undefined> {
  game: string;
  ruleVersion: number | ((record: GameMatchRecord) => boolean);
  callConcurrency: number;
  store: GameStore;
  now: () => number;
  emit: (view: TView) => void;
  loadExtra: (record: GameMatchRecord) => Promise<TExtra> | TExtra;
  isFinished: (state: TState) => boolean;
  eventsOf?: (state: TState) => unknown;
  resultOf: (state: TState) => unknown;
  view: (runtime: MatchRuntime<TState, TExtra>) => TView;
  schedule?: (runtime: MatchRuntime<TState, TExtra>) => Promise<void>;
  onPause: (runtime: MatchRuntime<TState, TExtra>, at: number) => TState;
  onRecover?: (runtime: MatchRuntime<TState, TExtra>, record: GameMatchRecord) => TState;
}

export function createMatchRuntime<TState, TView, TExtra = undefined>(
  options: MatchRuntimeOptions<TState, TView, TExtra>,
) {
  const runtimes = new Map<string, MatchRuntime<TState, TExtra>>();

  async function load(id: string): Promise<MatchRuntime<TState, TExtra>> {
    const cached = runtimes.get(id);
    if (cached) return cached;
    const record = await options.store.getGameMatch(id);
    if (!record || record.game !== options.game) throw new GameCenterError('game-not-found');
    const extra = await options.loadExtra(record);
    const meta = record.options as {
      modelLabel?: string;
      seatModels?: Record<string, SeatModelAssignment>;
    } | null;
    const runtime: MatchRuntime<TState, TExtra> = {
      id,
      record,
      state: record.state as TState,
      status: record.status === 'incompatible' ? 'abandoned' : record.status,
      modelLabel: meta?.modelLabel ?? '',
      seatModels: meta?.seatModels ?? {},
      queue: new CallQueue(options.callConcurrency, options.now),
      chain: Promise.resolve(),
      modelCalls: record.modelCalls,
      extra,
    };
    runtimes.set(id, runtime);
    return runtime;
  }

  /** 同一局的操作逐个执行，避免序号冲突。 */
  function serial<T>(runtime: MatchRuntime<TState, TExtra>, task: () => Promise<T>): Promise<T> {
    const next = runtime.chain.then(task, task);
    runtime.chain = next.catch(() => undefined);
    return next;
  }

  async function commit(
    runtime: MatchRuntime<TState, TExtra>,
    next: TState,
    change: MatchChange,
    clientActionId: string | null = null,
    status: ActiveMatchStatus = runtime.status,
  ): Promise<'ok' | 'duplicate'> {
    const finished = options.isFinished(next);
    const finalStatus = finished && status === 'active' ? 'finished' : status;
    const result = await options.store.commitGameAction({
      matchId: runtime.id,
      expectedSequence: runtime.record.sequence,
      seatId: change.seat,
      actor: change.actor,
      action: change.action,
      events: options.eventsOf ? options.eventsOf(next) : {},
      clientActionId,
      state: next,
      status: finalStatus,
      ...(finished ? { result: options.resultOf(next) } : {}),
      ...(change.mysteryLines?.length ? { mysteryLines: change.mysteryLines } : {}),
      ...(change.worldTransfers?.length ? { worldTransfers: change.worldTransfers } : {}),
      now: options.now(),
    });
    if (result.ok === false) {
      if (result.reason === 'duplicate') return 'duplicate';
      runtimes.delete(runtime.id);
      throw new GameCenterError(result.reason === 'missing' ? 'game-not-found' : 'game-conflict');
    }
    runtime.record = { ...runtime.record, sequence: result.sequence };
    runtime.state = next;
    runtime.status = finalStatus;
    if (finalStatus !== 'active') runtime.queue.abortAll();
    return 'ok';
  }

  function publish(runtime: MatchRuntime<TState, TExtra>): void {
    options.emit(options.view(runtime));
  }

  async function act(
    matchId: string,
    task: (runtime: MatchRuntime<TState, TExtra>) => Promise<void>,
    clientActionId?: string,
  ): Promise<TView> {
    const runtime = await load(matchId);
    await serial(runtime, async () => {
      // 网络重试送来的同一动作：返回当前视图，不重复执行。
      if (
        clientActionId &&
        (await options.store.findGameAction({ matchId, clientActionId })) !== null
      )
        return;
      await task(runtime);
      await options.schedule?.(runtime);
    });
    publish(runtime);
    return options.view(runtime);
  }

  async function pauseOne(runtime: MatchRuntime<TState, TExtra>): Promise<void> {
    runtime.queue.abortAll();
    const next = options.onPause(runtime, options.now());
    await commit(
      runtime,
      next,
      { seat: null, actor: 'system', action: { op: 'pause' } },
      null,
      'paused',
    );
  }

  async function pauseAll(): Promise<void> {
    for (const runtime of runtimes.values())
      await serial(runtime, async () => {
        if (runtime.status === 'active') await pauseOne(runtime);
      }).catch(() => undefined);
  }

  async function recover(matchIds?: readonly string[]): Promise<void> {
    const ids = matchIds ?? (await options.store.recoverGameMatches()).matchIds;
    for (const id of ids) {
      const record = await options.store.getGameMatch(id);
      if (!record || record.game !== options.game) continue;
      if (
        typeof options.ruleVersion === 'number'
          ? record.ruleVersion !== options.ruleVersion
          : !options.ruleVersion(record)
      )
        continue;
      const runtime = await load(id);
      await serial(runtime, () => {
        const next = options.onRecover
          ? options.onRecover(runtime, record)
          : options.onPause(runtime, record.updatedAt);
        return commit(
          runtime,
          next,
          { seat: null, actor: 'system', action: { op: 'recover' } },
          null,
          'paused',
        );
      }).catch(() => undefined);
    }
  }

  async function deleteMatch(matchId: string): Promise<void> {
    const runtime = runtimes.get(matchId);
    runtime?.queue.close();
    runtimes.delete(matchId);
    await options.store.deleteGameMatch(matchId);
  }

  function close(): void {
    for (const runtime of runtimes.values()) runtime.queue.close();
    runtimes.clear();
  }

  return {
    get: (id: string) => runtimes.get(id),
    load,
    serial,
    commit,
    publish,
    act,
    pauseOne,
    pauseAll,
    recover,
    deleteMatch,
    close,
  };
}
