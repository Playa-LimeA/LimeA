import type { DatabaseSync } from 'node:sqlite';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamHostInput, isTeamUserRun } from '../../shared/contracts/team-notice.ts';

/** Read the actual persisted foreground input, never model history or a tool-provided quote. */
export function directUserInput(db: DatabaseSync, runId: string) {
  const row = db
    .prepare(
      "SELECT r.session_id,r.request_key,r.input_message_id,m.content FROM runs r JOIN messages m ON m.message_id=r.input_message_id AND m.session_id=r.session_id AND m.role='user' WHERE r.run_id=? AND r.status='running' AND r.source='user' AND r.conversation_mode IN ('work','chat','learn') AND NOT EXISTS (SELECT 1 FROM run_origins o WHERE o.run_id=r.run_id) AND NOT EXISTS (SELECT 1 FROM side_chats s WHERE s.side_session_id=r.session_id) AND NOT EXISTS (SELECT 1 FROM team_work_tasks t WHERE t.work_run_id=r.run_id)",
    )
    .get(runId);
  if (!row || typeof row['content'] !== 'string') return null;
  if (String(row['request_key']).startsWith('team-work-dispatch:')) return null;
  if (
    isTeamDirectSession(String(row['session_id'])) &&
    (!isTeamUserRun(String(row['request_key'])) || isTeamHostInput(String(row['input_message_id'])))
  )
    return null;
  return { sessionId: String(row['session_id']), content: row['content'] };
}

export function hasRunSteering(db: DatabaseSync, runId: string): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM session_inputs WHERE target_run_id=? AND state IN ('steering','frozen','requested','delivered') LIMIT 1",
      )
      .get(runId),
  );
}
