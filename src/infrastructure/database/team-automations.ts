import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { Automation } from '../../shared/contracts/automations.ts';
import { isTeamUserRun, teamScheduleInputId } from '../../shared/contracts/team-notice.ts';
import { enqueueSessionInput, afterInputRemoval } from './session-inputs.ts';
import { teamDirectory } from './team-notices.ts';
import { hasGroupSchedules, suspendUnavailableGroupSchedules } from './group-schedule-delivery.ts';

export function availableScheduleOwner(db: DatabaseSync, id: string) {
  if (id === BLANK_CHARACTER_ID && !db.prepare('SELECT 1 FROM team_company_roster').get())
    return true;
  return teamDirectory(db).some((member) => member.id === id);
}

export function teamAutomationActor(db: DatabaseSync, executionId: string) {
  const execution = db
    .prepare(
      `SELECT r.request_key,r.session_id,c.character_id
    FROM tool_executions e JOIN runs r USING(run_id) JOIN conversation_characters c USING(session_id)
    JOIN run_characters rc USING(run_id)
    WHERE e.execution_id=? AND e.name='Automation' AND e.status='running' AND r.status='running'
    AND json_extract(rc.snapshot,'$.characterId')=c.character_id`,
    )
    .get(executionId);
  const id = execution?.character_id;
  if (
    typeof id !== 'string' ||
    !isTeamUserRun(String(execution?.request_key)) ||
    teamDirectSessionId(id) !== execution?.session_id ||
    !availableScheduleOwner(db, id)
  )
    throw new Error('当前成员无法管理此私聊的提醒');
  return id;
}

// Called inside the claim transaction. Admission and completion are recorded by migration 0094.
export function queueTeamSchedule(db: DatabaseSync, plan: Automation, runId: string, now: number) {
  if (plan.groupRoomId) {
    db.prepare('UPDATE automation_runs SET team_content=? WHERE run_id=?').run(
      JSON.stringify({ title: plan.title, prompt: plan.prompt }),
      runId,
    );
    return;
  }
  const id = plan.ownerCharacterId;
  if (!id) return;
  const sessionId = teamDirectSessionId(id);
  const session = db
    .prepare(
      `SELECT 1 FROM sessions s JOIN conversation_characters c USING(session_id)
      WHERE session_id=? AND character_id=?`,
    )
    .get(sessionId, id);
  const inputId = teamScheduleInputId(runId);
  const content = JSON.stringify({
    type: 'team-schedule',
    title: plan.title,
    content: plan.prompt,
  });
  if (
    !session ||
    !availableScheduleOwner(db, id) ||
    !enqueueSessionInput(
      db,
      {
        inputId,
        sessionId,
        requestKey: runId,
        content,
      },
      now,
    )
  ) {
    const error = '私聊不可用或队列已满';
    db.prepare(
      "UPDATE automation_runs SET dispatch_status='failed_to_dispatch',error=?,updated_at=? WHERE run_id=?",
    ).run(error, now, runId);
    db.prepare(
      "UPDATE automations SET dispatch_status='idle',lifecycle_status=CASE WHEN next_run_at IS NULL THEN 'failed' ELSE 'paused' END,last_error=?,updated_at=? WHERE automation_id=?",
    ).run(error, now, plan.automationId);
    return;
  }
  db.prepare('UPDATE automation_runs SET team_input_id=?,team_content=? WHERE run_id=?').run(
    inputId,
    content,
    runId,
  );
}

export function scheduleRecipient(
  db: DatabaseSync,
  sessionId: string,
  inputId: string,
  content: string,
) {
  const row = db
    .prepare(
      `SELECT a.owner_character_id AS id,r.run_id FROM automation_runs r JOIN automations a USING(automation_id)
    JOIN session_inputs i ON i.input_id=r.team_input_id AND i.request_key=r.run_id
    JOIN conversation_characters c ON c.session_id=i.session_id AND c.character_id=a.owner_character_id
    WHERE i.input_id=? AND i.session_id=? AND r.team_content=? AND i.content=r.team_content
    AND i.input_context IS NULL AND i.plugin_tool IS NULL AND r.dispatch_status='claimed'`,
    )
    .get(inputId, sessionId, content);
  return typeof row?.id === 'string' &&
    teamScheduleInputId(String(row.run_id)) === inputId &&
    teamDirectSessionId(row.id) === sessionId &&
    availableScheduleOwner(db, row.id)
    ? row.id
    : null;
}

export function suspendUnavailableSchedules(db: DatabaseSync, now: number) {
  const privateOnly = hasGroupSchedules(db) ? 'AND group_room_id IS NULL' : '';
  suspendUnavailableGroupSchedules(db, now);
  const owners = db
    .prepare(
      `SELECT DISTINCT owner_character_id AS id FROM automations WHERE owner_character_id IS NOT NULL ${privateOnly} AND (lifecycle_status='active' OR dispatch_status='claimed')`,
    )
    .all();
  for (const owner of owners) {
    const id = String(owner.id);
    if (availableScheduleOwner(db, id)) continue;
    // Preserve a pending one-shot's date so the owner can explicitly reschedule it later.
    db.prepare(
      `UPDATE automations SET lifecycle_status='paused',updated_at=?,next_run_at=COALESCE(next_run_at,
      (SELECT scheduled_at FROM automation_runs r WHERE r.automation_id=automations.automation_id AND r.dispatch_status='claimed'))
      WHERE owner_character_id=? ${privateOnly} AND (lifecycle_status='active' OR (lifecycle_status='paused' AND dispatch_status='claimed'))`,
    ).run(now, id);
    const withdrawn = db
      .prepare(
        `UPDATE session_inputs SET state='deleted',updated_at=?,version=version+1 WHERE state='queued' AND input_id IN
      (SELECT team_input_id FROM automation_runs JOIN automations USING(automation_id) WHERE owner_character_id=? ${privateOnly} AND automation_runs.dispatch_status='claimed')`,
      )
      .run(now, id).changes;
    if (withdrawn) afterInputRemoval(db, teamDirectSessionId(id));
  }
}
