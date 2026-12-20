import type { ModelMessage } from 'ai';
import type { RunCoordination } from '../../harness/ports/run-coordination.ts';
import type { SessionInputStore } from '../ports/session-input-store.ts';

/**
 * 用户引导接入运行内核的步骤边界：本步固定批次 → 发起请求前记录请求意图 → 成功响应后记录送达。
 * 完成前检查由仓储的联合关闭事务负责，这里不另开收件箱。
 */
export function coordinateSessionInputs(
  store: Pick<SessionInputStore, 'freezeSessionSteers' | 'markSessionSteers'>,
  inner: RunCoordination,
  changed: (sessionId: string) => void = () => {},
): RunCoordination {
  return {
    ...inner,
    async beforeStep(run, stepId, beforePartOrdinal, captureHumanSteers) {
      const messages = await inner.beforeStep(run, stepId, beforePartOrdinal, captureHumanSteers);
      const steers = await store.freezeSessionSteers({
        runId: run.runId,
        stepId,
        ...(beforePartOrdinal === undefined ? {} : { beforePartOrdinal }),
      });
      if (steers.length) changed(run.sessionId);
      if (steers.length) captureHumanSteers?.(steers.map((steer) => steer.content));
      // 用户正文保持用户来源，不套用运行观察或工具结果的包装。
      return [
        ...messages,
        ...steers.map((steer): ModelMessage => ({ role: 'user', content: steer.content })),
      ];
    },
    async requestStarting(run, stepId) {
      await inner.requestStarting?.(run, stepId);
      if (await store.markSessionSteers({ runId: run.runId, stepId, state: 'requested' }))
        changed(run.sessionId);
    },
    async afterStep(run, stepId) {
      await inner.afterStep(run, stepId);
      if (await store.markSessionSteers({ runId: run.runId, stepId, state: 'delivered' }))
        changed(run.sessionId);
    },
  };
}
