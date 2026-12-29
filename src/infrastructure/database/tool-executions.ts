import { settleComputerAction } from './computer-actions.ts';
import { confirmGeneratedImage } from './image-generation.ts';
import { confirmMcpResult } from './mcp.ts';
import { deliverCommandToolResult } from './command-lifecycle.ts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import {
  parseToolInput,
  parseToolResult,
  toolNameSchema,
} from '../../shared/contracts/tools/tool.ts';
import { readToolExecution } from './tool-record.ts';
import { writeMessageParts } from './message-parts.ts';
import { fail } from './errors.ts';
import { createToolPolicyRecorder } from './tool-policies.ts';
import type { ReadResult } from '../../shared/contracts/tools/read.ts';
import { readModelViewCoverage } from './read-coverage.ts';

const id = z.string().min(1).max(192);
/** 所有执行状态都在短事务内提交；网络和磁盘读取不持有事务。 */
export function createToolRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): {
  [K in keyof ToolStore]: (...args: Parameters<ToolStore[K]>) => Awaited<ReturnType<ToolStore[K]>>;
} {
  const extended = db
    .prepare('PRAGMA table_info(tool_executions)')
    .all()
    .some((row) => row['name'] === 'error_message');
  const get = (key: string) => readToolExecution(db, id.parse(key));
  const required = (key: string) => get(key) ?? fail('tool-missing', '工具记录不存在');
  const active = (runId: string) => {
    if (db.prepare('SELECT status FROM runs WHERE run_id = ?').get(runId)?.['status'] !== 'running')
      fail('run-finished', '运行已结束');
  };
  return {
    captureToolPolicy: createToolPolicyRecorder(db, transact),
    getToolExecution: get,
    getLatestReadSnapshot(value) {
      const input = z
        .object({ sessionId: id, filePath: z.string().min(1).max(4096) })
        .strict()
        .parse(value);
      const row = db
        .prepare(
          "SELECT t.execution_id AS executionId, m.run_id AS runId, t.result_json AS resultJson FROM tool_executions t JOIN message_parts p ON p.tool_execution_id=t.execution_id JOIN messages m ON m.message_id=p.message_id WHERE m.session_id=? AND t.name='Read' AND t.status='succeeded' AND json_extract(t.result_json,'$.filePath')=? ORDER BY t.finished_at DESC,t.created_at DESC,p.ordinal DESC,t.execution_id DESC LIMIT 1",
        )
        .get(input.sessionId, input.filePath);
      if (!row?.['resultJson']) return null;
      const latest = parseToolResult('Read', JSON.parse(String(row['resultJson']))) as ReadResult;
      const coverage = readModelViewCoverage(db, {
        sessionId: input.sessionId,
        filePath: input.filePath,
        latest,
        latestExecutionId: String(row['executionId']),
        latestRunId: String(row['runId']),
      });
      return {
        ...latest,
        modelViewVisible: coverage.visible,
        modelViewComplete: coverage.complete,
      };
    },
    beginModelStep(value) {
      const input = z
        .object({
          runId: id,
          stepId: id,
          ordinal: z.number().int().min(0),
        })
        .strict()
        .parse(value);
      transact(() => {
        active(input.runId);
        db.prepare(
          "INSERT INTO model_steps(step_id,run_id,ordinal,status,started_at) VALUES (?,?,?,'streaming',?)",
        ).run(input.stepId, input.runId, input.ordinal, Date.now());
      });
    },
    finishModelStep(stepId) {
      transact(() => {
        const row = db
          .prepare('SELECT run_id AS runId,status FROM model_steps WHERE step_id = ?')
          .get(id.parse(stepId));
        if (!row) fail('step-missing', '模型步骤不存在');
        active(String(row['runId']));
        if (row['status'] === 'complete') return;
        if (row['status'] !== 'streaming') fail('step-finished', '模型步骤已中断');
        db.prepare(
          "UPDATE model_steps SET status = 'complete',finished_at = ? WHERE step_id = ?",
        ).run(Date.now(), stepId);
      });
    },
    beginTool(input) {
      id.parse(input.executionId);
      id.parse(input.callId);
      toolNameSchema.parse(input.name ?? 'Read');
      return transact(() => {
        active(input.runId);
        const existing = db
          .prepare(
            'SELECT execution_id AS executionId FROM tool_executions WHERE run_id = ? AND step_id = ? AND call_id = ?',
          )
          .get(input.runId, input.stepId, input.callId);
        if (existing) return required(String(existing['executionId']));
        const run = db
          .prepare('SELECT output_message_id AS messageId FROM runs WHERE run_id = ?')
          .get(input.runId);
        if (
          run?.['messageId'] !== input.messageId ||
          db
            .prepare('SELECT status FROM model_steps WHERE step_id = ? AND run_id = ?')
            .get(input.stepId, input.runId)?.['status'] !== 'streaming'
        )
          fail('tool-identity-conflict', '工具不属于当前模型步骤');
        db.prepare(
          "INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at) VALUES (?,?,?,?,?,?,?,?,'input-streaming',?)",
        ).run(
          input.executionId,
          input.runId,
          input.stepId,
          input.callId,
          input.messageId,
          input.partId,
          input.ordinal,
          input.name ?? 'Read',
          Date.now(),
        );
        writeMessageParts(db, input.messageId, input.revision, input.parts);
        return required(input.executionId);
      });
    },
    queueTool(input) {
      return transact(() => {
        const record = required(input.executionId);
        active(record.runId);
        if (
          db.prepare('SELECT status FROM model_steps WHERE step_id = ?').get(record.stepId)?.[
            'status'
          ] !== 'complete'
        )
          fail('step-incomplete', '不完整模型步骤不能执行工具');
        const json = input.input ? JSON.stringify(parseToolInput(record.name, input.input)) : null;
        if (!json && !input.errorCode) fail('invalid-tool-input', '工具参数无效');
        if (record.status !== 'input-streaming') {
          if (JSON.stringify(record.input ?? null) !== (json ?? 'null'))
            fail('tool-input-conflict', '重复工具参数不一致');
          return record;
        }
        db.prepare(
          'UPDATE tool_executions SET status = ?,input_json = ?,error_code = ?,finished_at = ? WHERE execution_id = ?',
        ).run(
          input.errorCode ? 'failed' : 'queued',
          json,
          input.errorCode ?? null,
          input.errorCode ? Date.now() : null,
          input.executionId,
        );
        return required(input.executionId);
      });
    },
    claimTool(executionId) {
      return transact(() => {
        const record = required(executionId);
        if (record.status !== 'queued') return { claimed: false, record };
        active(record.runId);
        const claimed =
          db
            .prepare(
              "UPDATE tool_executions SET status = 'running',started_at = ? WHERE execution_id = ? AND status = 'queued'",
            )
            .run(Date.now(), executionId).changes > 0;
        return { claimed, record: required(executionId) };
      });
    },
    finishTool(input) {
      return transact(() => {
        const record = required(input.executionId);
        const result =
          input.status === 'succeeded' ? parseToolResult(record.name, input.result) : null;
        const json = result ? JSON.stringify(result) : null;
        if (
          record.status === input.status &&
          JSON.stringify(record.result) === (json ?? 'null') &&
          record.errorCode === input.errorCode
        )
          return record;
        active(record.runId);
        if (
          record.status !== 'running' &&
          !(record.status === 'queued' && input.status !== 'succeeded')
        )
          fail('tool-finished', '工具不能改写终态或伪造未执行成功');
        if (result?.type === 'generated-image')
          confirmGeneratedImage(db, input.executionId, result.image.imageRefId);
        if (record.name === 'ComputerAct')
          settleComputerAction(
            db,
            input.executionId,
            input.status,
            result?.type === 'computer' ? result.outcome : undefined,
          );
        if (result?.type === 'mcp') confirmMcpResult(db, input.executionId, result);
        db.prepare(
          'UPDATE tool_executions SET status = ?,result_json = ?,error_code = ?,finished_at = ? WHERE execution_id = ?',
        ).run(input.status, json, input.errorCode ?? null, Date.now(), input.executionId);
        if (extended)
          db.prepare('UPDATE tool_executions SET error_message=? WHERE execution_id=?').run(
            input.errorMessage ?? null,
            input.executionId,
          );
        if (input.status === 'succeeded') deliverCommandToolResult(db, record, result);
        return required(input.executionId);
      });
    },
  };
}
