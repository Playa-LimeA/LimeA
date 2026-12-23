import {
  dailyReviews,
  type Usage,
  type Quota,
} from '../../../shared/games/limea-world/director.ts';
import { callBudget } from '../../../shared/games/limea-world/world.ts';
import type { WorldTransfer } from '../../ports/game-store.ts';
import { GameCenterError, type ModelCallRuntime } from '../kernel/model-calls.ts';
import {
  delegationRequest,
  delegationInput,
  executeAuthorized,
  resolveDelegation,
  type DelegationRequest,
} from './delegation.ts';
import {
  judgementBatches,
  judgementRequest,
  parseJudgements,
  type JudgementBatch,
} from './judgements.ts';
import { plan, resolveTurn, type Intent, type State, type Turn } from './rules.ts';
import { createWebLookup } from './web-lookup.ts';
import { prepareMail, unfinishedMail } from './handoffs.ts';

export type SpecialistWork =
  | { kind: 'judge'; batches: JudgementBatch[]; index: number }
  | { kind: 'employee'; request: DelegationRequest };

type Run = ModelCallRuntime & { state: State };

export function usageOf(run: Run): Usage {
  const usage = { team: 0, world: 0, site: 0, today: 0 };
  for (const { purpose, round, calls } of run.record.modelCallGroups ?? []) {
    if (purpose.startsWith('analysis-')) {
      usage.world += calls;
      if (round === run.state.day) usage.today += calls;
    } else if (purpose === 'site-draft') usage.site += calls;
    else usage.team += calls;
  }
  return usage;
}

export function remaining(run: Run, work?: SpecialistWork) {
  const available = callBudget - run.modelCalls;
  const director = run.state.director;
  if (!director) return available;
  const group: keyof Quota =
    work?.kind === 'judge' ? 'world' : work?.request.kind === 'build' ? 'site' : 'team';
  const used = usageOf(run);
  if (group === 'world' && !director.model) return 0;
  return Math.min(
    available,
    director.limits[group] - used[group],
    group === 'world' ? dailyReviews - used.today : available,
  );
}

// 同一时刻只有一项待办。专岗任务把已批准输入与批次位置写入回合，恢复时不重做前序岗位。
export function prepareTurn(run: Run, cmd: Intent, id: string): Turn {
  const s = run.state;
  const turn = plan(s, cmd, id, callBudget - remaining(run));
  if (prepareMail(s, turn) && turn.contact?.kind !== 'directory') return turn;
  if (!s.director) return turn;
  if (cmd.kind === 'advance' && s.director.model) {
    const batches = judgementBatches(s);
    if (batches.length) turn.work = { kind: 'judge', batches, index: 0 };
  }
  if (cmd.kind === 'ask' && cmd.role !== 'meeting') {
    const request = delegationRequest(s, cmd);
    if (request) {
      // 开出明确的经营委托单时，“档期”等合同字段不单独触发人员查询。
      delete turn.contact;
      turn.work = { kind: 'employee', request };
    }
  }
  if (turn.work) turn.failed = false;
  return turn;
}

export function needsReply(run: Run, turn: Turn) {
  const work = turn.work;
  if (!work) return !!turn.actors.length;
  if (work.kind === 'employee' && (!turn.actors.length || work.request.kind === 'clarify'))
    return false;
  return remaining(run, work) > 0;
}

export function specialistInput(
  run: Run,
  work: SpecialistWork,
  catalog: Parameters<typeof createWebLookup>[0],
) {
  const left = remaining(run, work);
  if (left <= 0) throw new GameCenterError('game-rule');
  const s = run.state;
  if (work.kind === 'employee') {
    return {
      seat: work.request.role,
      purpose: work.request.kind === 'build' ? 'site-draft' : 'staff-order',
      ...delegationInput(s, work.request),
    };
  }
  const batch = work.batches[work.index]!;
  // 调查占用的续答次数也计入当日上限，先给其余岗位各留一次。
  const spare = left - (work.batches.length - work.index);
  const analysisModel = s.director?.model;
  if (!analysisModel) throw new GameCenterError('game-model-unavailable');
  return {
    seat: 'analyst-' + batch.role,
    purpose: 'analysis-' + batch.role,
    analysisModel,
    ...judgementRequest(batch),
    ...(spare > 0 ? { web: createWebLookup(catalog, s, spare >= 2) } : {}),
  };
}

/** 模型只能补充本次请求的答复。资金操作留到玩家确认或推进当日时统一处理。 */
export function finishTurn(
  run: Run,
  turn: Turn,
  transfers: WorldTransfer[],
  answer?: { value: unknown },
): State {
  const work = turn.work;
  let state = run.state;
  if (turn.handoff || turn.contact) return unfinishedMail(state, turn);
  if (work) {
    state = structuredClone(state);
    state.taskState = null;
    if (answer && answer.value === undefined) throw new GameCenterError('game-rule');
    if (work.kind === 'employee') {
      resolveDelegation(state, work.request, answer?.value);
      return state;
    }
    if (answer) {
      const batch = work.batches[work.index]!;
      state.director!.judgements.push(...parseJudgements(batch, answer.value));
      if (work.index + 1 < work.batches.length && remaining(run, work) > 0) {
        state.taskState = { ...turn, work: { ...work, index: work.index + 1 } };
        return state;
      }
    }
  }
  if (state.delegation && turn.command.kind === 'advance') {
    state = executeAuthorized(state, transfers);
  }
  return resolveTurn(state, turn, transfers);
}
