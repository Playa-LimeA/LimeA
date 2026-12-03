import type { DatabaseSync } from 'node:sqlite';
import type {
  TeamGroupToolFact,
  TeamGroupToolSummary,
} from '../../application/ports/team-group-store.ts';

function safeLabel(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').trim();
}

/** Called in the reply claim transaction. Only host receipts can confirm a business action. */
export function readTeamGroupToolSummary(
  db: DatabaseSync,
  roomId: string,
  messageId: string,
  ordinal: number,
  scope: 'earlier' | 'own',
): TeamGroupToolSummary {
  const rows = db
    .prepare(
      `
    WITH facts AS (
      SELECT q.character_id AS memberId,substr(q.character_name,1,80) AS speaker,q.ordinal,e.name AS tool,
        CASE WHEN e.name GLOB 'plugin_*' AND json_extract(e.result_json,'$.type')='plugin'
          THEN substr(json_extract(e.result_json,'$.title'),1,80) END AS title,
        CASE
          WHEN s.execution_id IS NOT NULL THEN 'schedule-created'
          WHEN w.status='completed' AND e.status='succeeded' THEN 'write-confirmed'
          WHEN w.status IN ('pending','unknown','resolved','completed') OR e.status='unknown' THEN 'outcome-unknown'
          WHEN e.status='succeeded' THEN 'call-succeeded'
          WHEN e.status='cancelled' THEN 'call-cancelled'
          ELSE 'call-failed' END AS status
      FROM team_group_replies q JOIN team_group_attempts a ON a.reply_id=q.reply_id
      JOIN tool_executions e ON e.run_id=a.run_id
      LEFT JOIN connection_writes w ON w.execution_id=e.execution_id
      LEFT JOIN team_group_schedule_receipts s ON s.execution_id=e.execution_id AND s.reply_id=q.reply_id
        AND s.room_id=q.room_id AND s.message_id=q.message_id
      WHERE q.room_id=? AND q.message_id=? AND q.ordinal ${scope === 'own' ? '=' : '<'} ?
        AND e.started_at IS NOT NULL
        AND (e.status IN ('succeeded','failed','cancelled','unknown') OR s.execution_id IS NOT NULL OR w.execution_id IS NOT NULL)
    ), grouped AS (
      SELECT memberId,speaker,ordinal,tool,max(title) AS title,status,count(*) AS count
      FROM facts GROUP BY memberId,speaker,ordinal,tool,status
    )
    SELECT memberId,speaker,tool,title,status,count,count(*) OVER () AS total FROM grouped
    ORDER BY CASE status WHEN 'outcome-unknown' THEN 0 WHEN 'write-confirmed' THEN 1
      WHEN 'schedule-created' THEN 1 ELSE 2 END, ordinal DESC,tool,status LIMIT 8
  `,
    )
    .all(roomId, messageId, ordinal) as unknown as (TeamGroupToolFact & { total: number })[];
  const facts = rows.map(({ memberId, speaker, tool, title, status, count }) => ({
    memberId: safeLabel(memberId),
    speaker: safeLabel(speaker),
    tool,
    ...(title && safeLabel(title) ? { title: safeLabel(title) } : {}),
    status,
    count,
  }));
  return { facts, omitted: (rows[0]?.total ?? 0) - facts.length };
}
