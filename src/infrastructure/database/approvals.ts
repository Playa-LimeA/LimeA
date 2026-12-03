import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  teamGroupApprovalScopeSchema,
  type ApprovalDecision,
  type TeamGroupApprovalScope,
  type ToolApproval,
} from '../../shared/contracts/approvals.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { matchesPendingTeamGroupApproval } from './team-group-approvals.ts';
import { isTeamGroupPluginExecutionActive } from './team-group-plugin-grants.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(192);
export function createApprovalRepositories(db: DatabaseSync, transact: <T>(action: () => T) => T) {
  const extended = db
    .prepare('PRAGMA table_info(tool_approvals)')
    .all()
    .some((row) => row['name'] === 'kind');
  const hasActor = db
    .prepare('PRAGMA table_info(tool_approvals)')
    .all()
    .some((row) => row['name'] === 'actor_name');
  const hasOrigin = db
    .prepare('PRAGMA table_info(tool_approvals)')
    .all()
    .some((row) => row['name'] === 'origin');
  const getApproval = (value: string, group?: TeamGroupApprovalScope): ToolApproval | null => {
    if (
      group &&
      !matchesPendingTeamGroupApproval(db, value, teamGroupApprovalScopeSchema.parse(group))
    )
      return null;
    const row = db
      .prepare(
        `SELECT ${hasActor ? 'a.actor_name AS actorName,' : ''}${hasOrigin ? 'a.origin,' : ''}${extended ? 'a.kind,a.access_mode AS accessMode,' : "'file' AS kind,'read' AS accessMode,"}a.approval_id AS approvalId,a.execution_id AS executionId,a.path,a.input_json AS inputJson,a.status,a.automatic,a.created_at AS createdAt,t.call_id AS toolCallId,t.name AS toolName,t.run_id AS runId,r.session_id AS sessionId FROM tool_approvals a JOIN tool_executions t ON t.execution_id=a.execution_id JOIN runs r ON r.run_id=t.run_id WHERE a.approval_id=?`,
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
        : row['kind'] === 'mcp-tool'
          ? 'Permit this remote MCP tool for the current request'
          : row['kind'] === 'connection-write'
            ? 'Permit this plugin operation for the current request'
            : row['kind'] === 'knowledge-base'
              ? 'Access the selected knowledge base for this session'
              : row['kind'] === 'browser'
                ? 'Use the signed-in browser for this run, including website third-party resources and requests'
                : row['origin'] === 'sandbox-block'
                  ? 'The command was blocked by the sandbox; permit this directory for this run'
                  : row['accessMode'] === 'write'
                    ? `${String(row['toolName'])} may write this file for this run`
                    : row['kind'] === 'directory'
                      ? 'Recursively read this directory for this run'
                      : 'Read a file outside the workspace for this run',
      isAutomatic: automatic,
    };
    return {
      ...(hasActor
        ? {
            actorName: String(row['actorName'] ?? 'LimeA'),
          }
        : {}),
      ...(row['origin'] === 'sandbox-block' ? { origin: 'sandbox-block' as const } : {}),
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
      toolName: String(row['toolName']) as NonNullable<ToolApproval['toolName']>,
      kind: row['kind'] as NonNullable<ToolApproval['kind']>,
      accessMode: row['accessMode'] as 'read' | 'write',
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
      kind?: ToolApproval['kind'];
      accessMode?: 'read' | 'write';
      origin?: 'sandbox-block';
    }): ToolApproval {
      const input = z
        .object({
          approvalId: id,
          executionId: id,
          path: z.string().min(1).max(4096),
          inputJson: z.string().max(2 * 1024 * 1024),
          automatic: z.boolean(),
          kind: z
            .enum([
              'file',
              'command',
              'directory',
              'domain',
              'browser',
              'knowledge-base',
              'connection-write',
              'mcp-tool',
            ])
            .default('file'),
          accessMode: z.enum(['read', 'write']).default('read'),
          origin: z.literal('sandbox-block').optional(),
        })
        .strict()
        .parse(value);
      return transact(() => {
        const execution = db
          .prepare(
            'SELECT t.input_json AS inputJson,r.status,r.session_id AS sessionId FROM tool_executions t JOIN runs r ON r.run_id=t.run_id WHERE t.execution_id=?',
          )
          .get(input.executionId);
        if (
          !execution ||
          execution['status'] !== 'running' ||
          execution['inputJson'] !== input.inputJson
        )
          fail('approval-invalid', '审批调用或参数已失效');
        if (
          isTeamGroupSessionId(String(execution['sessionId'])) &&
          (input.kind !== 'connection-write' ||
            input.accessMode !== 'write' ||
            input.automatic ||
            !isTeamGroupPluginExecutionActive(db, input.executionId))
        ) {
          fail('approval-invalid', '群内操作未获授权');
        }
        const previous = db
          .prepare(
            'SELECT approval_id AS id FROM tool_approvals WHERE execution_id=?' +
              (extended ? ' AND kind=? AND path=? AND access_mode=?' : ''),
          )
          .get(input.executionId, ...(extended ? [input.kind, input.path, input.accessMode] : []));
        if (previous) {
          const record = getApproval(String(previous['id']))!;
          if (record.path !== input.path || record.inputJson !== input.inputJson)
            fail('approval-conflict', '审批目标已改变');
          return record;
        }
        db.prepare(
          extended
            ? 'INSERT INTO tool_approvals(approval_id,execution_id,path,input_json,status,automatic,created_at,decided_at,kind,access_mode) VALUES (?,?,?,?,?,?,?,?,?,?)'
            : 'INSERT INTO tool_approvals(approval_id,execution_id,path,input_json,status,automatic,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?)',
        ).run(
          input.approvalId,
          input.executionId,
          input.path,
          input.inputJson,
          input.automatic ? 'approved' : 'pending',
          Number(input.automatic),
          Date.now(),
          input.automatic ? Date.now() : null,
          ...(extended ? [input.kind, input.accessMode] : []),
        );
        if (hasActor) {
          const actor = db
            .prepare(
              "SELECT json_extract(v.summary,'$.name') AS name FROM tool_executions t JOIN run_characters c ON c.run_id=t.run_id JOIN character_revisions v ON v.character_id=json_extract(c.snapshot,'$.characterId') AND v.revision=json_extract(c.snapshot,'$.revision') WHERE t.execution_id=?",
            )
            .get(input.executionId);
          db.prepare('UPDATE tool_approvals SET actor_name=? WHERE approval_id=?').run(
            String(actor?.['name'] ?? 'LimeA'),
            input.approvalId,
          );
        }
        if (hasOrigin && input.origin)
          db.prepare('UPDATE tool_approvals SET origin=? WHERE approval_id=?').run(
            input.origin,
            input.approvalId,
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
    decideApproval(value: ApprovalDecision): ToolApproval {
      const input = z
        .strictObject({
          approvalId: id,
          approved: z.boolean(),
          group: teamGroupApprovalScopeSchema.optional(),
        })
        .parse(value);
      return transact(() => {
        const approval =
          getApproval(input.approvalId) ?? fail('approval-missing', '审批请求不存在');
        if (
          isTeamGroupSessionId(approval.sessionId) !== Boolean(input.group) ||
          (input.group && !matchesPendingTeamGroupApproval(db, input.approvalId, input.group))
        )
          fail('approval-expired', '群内操作已失效');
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
