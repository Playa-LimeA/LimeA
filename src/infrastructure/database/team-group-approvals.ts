import type { DatabaseSync } from 'node:sqlite';
import type {
  TeamGroupApprovalScope,
  TeamGroupPendingApproval,
} from '../../shared/contracts/approvals.ts';
import { isTeamGroupPluginExecutionActive } from './team-group-plugin-grants.ts';

/** Only routing identities leave SQLite with a group snapshot. The trusted card reads the operation separately. */
export function pendingTeamGroupApprovals(
  db: DatabaseSync,
  roomId: string,
): TeamGroupPendingApproval[] {
  const rows = db
    .prepare(
      `
    SELECT a.approval_id AS approvalId, q.session_id AS sessionId,
      q.room_id AS roomId, q.message_id AS batchId, q.character_id AS characterId,
      q.reply_id AS replyId, q.attempt, t.generation, r.run_id AS runId, e.execution_id AS executionId
    FROM team_group_batches b
    JOIN team_group_replies q ON q.room_id=b.room_id AND q.message_id=b.message_id
    JOIN team_group_attempts t ON t.reply_id=q.reply_id AND t.attempt=q.attempt AND t.generation=b.generation
    JOIN runs r ON r.run_id=t.run_id AND r.session_id=q.session_id
    JOIN tool_executions e ON e.run_id=r.run_id
    JOIN tool_approvals a ON a.execution_id=e.execution_id
    WHERE b.room_id=? AND b.state='running' AND q.state='running' AND q.revoked=0
      AND r.status='running' AND e.status='queued' AND a.status='pending'
      AND a.kind='connection-write' AND a.access_mode='write' AND a.automatic=0
    ORDER BY a.created_at
  `,
    )
    .all(roomId) as Array<TeamGroupApprovalScope & { approvalId: string; sessionId: string }>;
  return rows
    .filter((row) => isTeamGroupPluginExecutionActive(db, row.executionId))
    .map(({ approvalId, sessionId, ...group }) => ({ approvalId, sessionId, group }));
}

export function matchesPendingTeamGroupApproval(
  db: DatabaseSync,
  approvalId: string,
  expected: TeamGroupApprovalScope,
): boolean {
  return pendingTeamGroupApprovals(db, expected.roomId).some(
    ({ approvalId: id, group }) =>
      id === approvalId &&
      group.batchId === expected.batchId &&
      group.characterId === expected.characterId &&
      group.replyId === expected.replyId &&
      group.attempt === expected.attempt &&
      group.generation === expected.generation &&
      group.runId === expected.runId &&
      group.executionId === expected.executionId,
  );
}
