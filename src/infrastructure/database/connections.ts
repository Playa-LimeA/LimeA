import type { DatabaseSync } from 'node:sqlite';
import {
  connectionStateSchema,
  connectionRunBindingSchema,
  DEFAULT_CONNECTION_STATE,
  type ConnectionStore,
} from '../../application/ports/connection-store.ts';
import { fail } from './errors.ts';

export function createConnectionRepositories(db: DatabaseSync): {
  [K in keyof ConnectionStore]: (
    ...args: Parameters<ConnectionStore[K]>
  ) => Awaited<ReturnType<ConnectionStore[K]>>;
} {
  const getConnectionState = () => {
    const row = db.prepare('SELECT payload FROM connection_state WHERE singleton=1').get();
    return row
      ? connectionStateSchema.parse(JSON.parse(String(row['payload'])))
      : structuredClone(DEFAULT_CONNECTION_STATE);
  };
  return {
    beginConnectionRead(input) {
      const value = connectionRunBindingSchema.parse(
        JSON.parse(
          String(
            db
              .prepare('SELECT payload FROM connection_run_bindings WHERE run_id=?')
              .get(input.runId)?.['payload'] ?? 'null',
          ),
        ),
      );
      if (
        value.sessionId !== input.sessionId ||
        value.connectionId !== input.connectionId ||
        value.generation !== input.generation ||
        !['search', 'page', 'children'].includes(input.operation)
      )
        fail('connection-read-invalid', '连接读取无效');
      db.prepare(
        'INSERT INTO connection_reads(id,run_id,execution_id,connection_id,generation,operation,status,created_at) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        input.id,
        input.runId,
        input.executionId,
        input.connectionId,
        input.generation,
        input.operation,
        'pending',
        input.createdAt,
      );
    },
    finishConnectionRead(input) {
      if (!['completed', 'failed'].includes(input.status))
        fail('connection-read-invalid', '连接读取无效');
      db.prepare(
        "UPDATE connection_reads SET status=?, error_code=? WHERE id=? AND status='pending'",
      ).run(input.status, input.code, input.id);
    },
    recoverConnectionReads() {
      db.prepare(
        "UPDATE connection_reads SET status='unknown', error_code='connection-interrupted' WHERE status='pending'",
      ).run();
    },
    getConnectionState,
    saveConnectionState(input) {
      const state = connectionStateSchema.parse(input.state);
      const payload = JSON.stringify(state);
      if (state.revision !== input.expectedRevision + 1 || Buffer.byteLength(payload) > 1024 * 1024)
        fail('connection-state-invalid', '连接记录无效');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (getConnectionState().revision !== input.expectedRevision)
          fail('connection-state-conflict', '连接状态已变化');
        db.prepare(
          'INSERT INTO connection_state(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        ).run(payload);
        db.exec('COMMIT');
        return state;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    bindConnectionRun(input) {
      const value = connectionRunBindingSchema.parse(input);
      const run = db.prepare('SELECT session_id, status FROM runs WHERE run_id=?').get(value.runId);
      if (
        !run ||
        run['session_id'] !== value.sessionId ||
        !['queued', 'running', 'waiting'].includes(String(run['status']))
      )
        fail('connection-run-invalid', '运行已失效');
      db.prepare(
        'INSERT INTO connection_run_bindings(run_id,payload) VALUES(?,?) ON CONFLICT(run_id) DO NOTHING',
      ).run(value.runId, JSON.stringify(value));
    },
    getConnectionRun(runId) {
      const row = db
        .prepare('SELECT payload FROM connection_run_bindings WHERE run_id=?')
        .get(runId);
      return row ? connectionRunBindingSchema.parse(JSON.parse(String(row['payload']))) : null;
    },
    finishConnectionRun(runId) {
      db.prepare('DELETE FROM connection_run_bindings WHERE run_id=?').run(runId);
    },
  };
}
