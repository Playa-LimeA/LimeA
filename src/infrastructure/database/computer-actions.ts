import type { DatabaseSync } from 'node:sqlite';
import type { ComputerStore, ActionStatus } from '../../application/ports/computer-store.ts';
import { computerInputSchema } from '../../shared/contracts/computer-use.ts';
type SyncStore = {
  [K in keyof ComputerStore]: (
    ...args: Parameters<ComputerStore[K]>
  ) => Awaited<ReturnType<ComputerStore[K]>>;
};
export function computerRepository(db: DatabaseSync, transact: <T>(act: () => T) => T): SyncStore {
  const pending = () => {
    const row = db
      .prepare(
        "SELECT execution_id,action,created_at FROM computer_actions WHERE status IN ('pending','responded','unknown') OR review=1 LIMIT 1",
      )
      .get();
    return row
      ? { id: String(row.execution_id), action: String(row.action), at: Number(row.created_at) }
      : null;
  };
  return {
    pendingComputerAction: pending,
    beginComputerAction(id) {
      return transact(() => {
        if (pending()) return false;
        const row = db
          .prepare(
            "SELECT t.input_json,t.run_id FROM tool_executions t JOIN runs r USING(run_id) WHERE t.execution_id=? AND t.name='ComputerAct' AND t.status='running' AND r.status='running'",
          )
          .get(id);
        if (!row) throw Error('电脑操作未领取');
        const { action } = computerInputSchema.parse(JSON.parse(String(row.input_json)));
        if (!action) throw Error('电脑操作参数无效');
        db.prepare(
          "INSERT INTO computer_actions(execution_id,run_id,action,status,created_at) VALUES(?,?,?,'pending',?)",
        ).run(id, String(row.run_id), action, Date.now());
        return true;
      });
    },
    recordComputerReply(id, status, review) {
      if (
        db
          .prepare(
            "UPDATE computer_actions SET status=?,review=? WHERE execution_id=? AND status='pending'",
          )
          .run(status, Number(review), id).changes !== 1
      )
        throw Error('电脑操作无法结算');
    },
    computerActionStatus(id) {
      return (
        (db.prepare('SELECT status FROM computer_actions WHERE execution_id=?').get(id)?.status as
          ActionStatus | undefined) ?? null
      );
    },
    resolveComputerAction(id, effective) {
      if (
        db
          .prepare(
            "UPDATE computer_actions SET status='resolved',review=0,effective=?,resolved_at=? WHERE execution_id=? AND (status IN ('pending','responded','unknown') OR review=1) AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.run_id=computer_actions.run_id AND runs.status='running')",
          )
          .run(Number(effective), Date.now(), id).changes !== 1
      )
        throw Error('请先结束本轮操作');
    },
  };
}
export function settleComputerAction(
  db: DatabaseSync,
  id: string,
  status: string,
  outcome?: string,
) {
  if (status === 'succeeded' && (outcome === 'responded' || outcome === 'review')) {
    if (
      db
        .prepare(
          "UPDATE computer_actions SET status='completed' WHERE execution_id=? AND status='responded' AND review=?",
        )
        .run(id, Number(outcome === 'review')).changes !== 1
    )
      throw Error('电脑操作缺少回执');
  } else
    db.prepare(
      "UPDATE computer_actions SET status='unknown' WHERE execution_id=? AND status IN ('pending','responded')",
    ).run(id);
}
