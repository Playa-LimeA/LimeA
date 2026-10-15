import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(192);
export function createApprovalRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const getApproval = (value: string): ToolApproval | null => {
    const row = db
      .prepare(
        'SELECT a.approval_id AS approvalId,a.execution_id AS executionId,a.path,a.input_json AS inputJson,a.status,a.automatic,a.created_at AS createdAt,t.call_id AS toolCallId,t.run_id AS runId,r.session_id AS sessionId FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id JOIN runs r ON r.run_id=t.run_id WHERE a.approval_id=?',
      )
      .get(id.parse(value));
    if (!row) return null;
    const automatic = Boolean(row['automatic']);
    const request: ToolApproval['request'] = {
      type: 'tool-approval-request',
      approvalId: String(row['approvalId']),
      toolCallId: String(row['toolCallId']),
      reason: automatic
        ? 'Allowed by the saved run policy'
        : 'Read a file outside the workspace for this run',
      isAutomatic: automatic,
    };
    return {
      request,
      response: ['approved', 'denied'].includes(String(row['status']))
        ? {
            type: 'tool-approval-response',
            approvalId: request.approvalId,
            approved: row['status'] === 'approved',
          }
        : null,
      executionId: String(row['executionId']),
      sessionId: String(row['sessionId']),
      runId: String(row['runId']),
      path: String(row['path']),
      inputJson: String(row['inputJson']),
      status: row['status'] as ToolApproval['status'],
      createdAt: Number(row['createdAt']),
    };
  };
  return {
    getApproval,
    createApproval(value: {
      approvalId: string;
      executionId: string;
      path: string;
      inputJson: string;
      automatic: boolean;
    }): ToolApproval {
      const input = z
        .object({
          approvalId: id,
          executionId: id,
          path: z.string().min(1).max(4096),
          inputJson: z.string().max(65536),
          automatic: z.boolean(),
        })
        .strict()
        .parse(value);
      return transact(() => {
        const execution = db
          .prepare(
            'SELECT t.input_json AS inputJson,r.status FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=?',
          )
          .get(input.executionId);
        if (
          !execution ||
          execution['status'] !== 'running' ||
          execution['inputJson'] !== input.inputJson
        )
          fail('approval-invalid', '审批调用或参数已失效');
        const previous = db
          .prepare('SELECT approval_id AS id FROM tool_approvals WHERE execution_id=?')
          .get(input.executionId);
        if (previous) {
          const record = getApproval(String(previous['id']))!;
          if (record.path !== input.path || record.inputJson !== input.inputJson)
            fail('approval-conflict', '审批目标已改变');
          return record;
        }
        db.prepare(
          'INSERT INTO tool_approvals(approval_id,execution_id,path,input_json,status,automatic,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?)',
        ).run(
          input.approvalId,
          input.executionId,
          input.path,
          input.inputJson,
          input.automatic ? 'approved' : 'pending',
          Number(input.automatic),
          Date.now(),
          input.automatic ? Date.now() : null,
        );
        return getApproval(input.approvalId)!;
      });
    },
    listApprovals(sessionId: string): ToolApproval[] {
      return db
        .prepare(
          "SELECT a.approval_id AS id FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id JOIN runs r ON r.run_id=t.run_id WHERE r.session_id=? AND r.status='running' AND a.status='pending' ORDER BY a.created_at LIMIT 4",
        )
        .all(id.parse(sessionId))
        .map((row) => getApproval(String(row['id']))!);
    },
    decideApproval(value: { approvalId: string; approved: boolean }): ToolApproval {
      const input = z.object({ approvalId: id, approved: z.boolean() }).strict().parse(value);
      return transact(() => {
        const approval =
          getApproval(input.approvalId) ?? fail('approval-missing', '审批请求不存在');
        if (
          db.prepare('SELECT status FROM runs WHERE run_id=?').get(approval.runId)?.['status'] !==
          'running'
        )
          fail('approval-expired', '审批运行已结束');
        const target = input.approved ? 'approved' : 'denied';
        if (approval.status !== 'pending') {
          if (approval.status !== target) fail('approval-conflict', '审批已作出不同决定');
          return approval;
        }
        db.prepare(
          "UPDATE tool_approvals SET status=?,decided_at=? WHERE approval_id=? AND status='pending'",
        ).run(target, Date.now(), input.approvalId);
        return getApproval(input.approvalId)!;
      });
    },
  };
}
