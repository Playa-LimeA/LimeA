import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AutomationInsert } from '../../application/ports/automation-store.ts';
import {
  groupScheduleAudienceSchema,
  type SavedGroupScheduleAudience,
} from '../../shared/contracts/automations.ts';
import { fail } from './errors.ts';

export function hasGroupSchedules(db: DatabaseSync) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_group_schedule_messages'").get(),
  );
}

const effectiveMembers = `SELECT m.character_id FROM team_group_members m
  JOIN team_company_members p USING(character_id)
  JOIN character_library c USING(character_id)
  JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
  WHERE m.room_id=? AND length(json_extract(r.summary,'$.name'))>0`;

function eligibleMembers(db: DatabaseSync, roomId: string) {
  return new Set(
    db
      .prepare(effectiveMembers)
      .all(roomId)
      .map((row) => String(row.character_id)),
  );
}

function availableAudience(
  db: DatabaseSync,
  roomId: string,
  owner: string,
  audience: SavedGroupScheduleAudience,
) {
  const members = eligibleMembers(db, roomId);
  return (
    members.has(owner) &&
    (audience.kind === 'everyone' || audience.memberIds.every((id) => members.has(id)))
  );
}

export function assertGroupScheduleAvailable(
  db: DatabaseSync,
  roomId: string,
  owner: string,
  audience: SavedGroupScheduleAudience,
) {
  if (!availableAudience(db, roomId, owner, audience))
    fail('automation-owner', '群聊发起者或发言成员已不可用');
}

export function groupScheduleActor(db: DatabaseSync, executionId: string) {
  const actor = db
    .prepare(
      `SELECT q.room_id AS roomId,q.character_id AS characterId,
      m.created_at AS anchorAt,q.reply_id AS replyId,m.message_id AS messageId
    FROM tool_executions e JOIN runs r USING(run_id)
    JOIN team_group_attempts t ON t.run_id=r.run_id AND t.request_key=r.request_key
    JOIN team_group_replies q ON q.reply_id=t.reply_id AND q.attempt=t.attempt AND q.session_id=r.session_id
    JOIN team_group_batches b ON b.room_id=q.room_id AND b.message_id=q.message_id AND b.generation=t.generation
    JOIN team_group_messages m ON m.message_id=q.message_id AND m.room_id=q.room_id
    WHERE e.execution_id=? AND e.name='GroupSchedule' AND e.status='running' AND r.status='running'
      AND q.state='running' AND q.revoked=0 AND b.state='running' AND (b.reply_id IS NULL OR b.reply_id=q.reply_id)
      AND NOT EXISTS(SELECT 1 FROM team_group_schedule_messages s WHERE s.message_id=m.message_id)`,
    )
    .get(executionId) as
    | { roomId: string; characterId: string; anchorAt: number; replyId: string; messageId: string }
    | undefined;
  if (!actor || !eligibleMembers(db, actor.roomId).has(actor.characterId))
    fail('automation-owner', '当前发言不能创建群聊定时任务');
  return actor;
}

export function prepareGroupSchedule(db: DatabaseSync, input: AutomationInsert) {
  if (!input.groupSchedule) return null;
  const { executionId } = input.groupSchedule;
  const actor = groupScheduleActor(db, executionId);
  if (actor.characterId !== input.ownerCharacterId || input.teamExecutionId || input.workspaceId)
    fail('automation-owner', '群聊计划的发起者或执行环境无效');
  const requested = groupScheduleAudienceSchema.parse(input.groupSchedule.audience);
  const audience: SavedGroupScheduleAudience =
    requested.kind === 'self'
      ? { kind: 'members', memberIds: [actor.characterId] }
      : requested.kind === 'members'
        ? { kind: 'members', memberIds: [...new Set(requested.memberIds)] }
        : requested;
  assertGroupScheduleAvailable(db, actor.roomId, actor.characterId, audience);
  // Preserve speaker order. In contrast, order has no meaning for a list of calendar days.
  const rule = input.scheduleRule;
  const dates = (values?: number[]) => (values ? [...new Set(values)].sort((a, b) => a - b) : null);
  const time = rule
    ? [
        rule.unit,
        rule.interval,
        rule.once ?? false,
        rule.hour,
        rule.minute,
        rule.anchorAt,
        dates(rule.weekdays),
        dates(rule.monthDays),
        dates(rule.months),
        rule.monthlyMode ?? null,
      ]
    : input.cronExpr.trim().replace(/\s+/g, ' ');
  const intentKey = createHash('sha256')
    .update(
      JSON.stringify([
        time,
        input.recurring,
        input.maxRuns ?? null,
        input.endAt ?? null,
        input.prompt.trim(),
        audience,
      ]),
    )
    .digest('hex');
  const previous = db
    .prepare(
      `SELECT automation_id AS id,intent_key AS intentKey FROM team_group_schedule_receipts
    WHERE execution_id=? OR (room_id=? AND message_id=? AND intent_key=?) ORDER BY (execution_id=?) DESC LIMIT 1`,
    )
    .get(executionId, actor.roomId, actor.messageId, intentKey, executionId);
  if (previous && previous.intentKey !== intentKey)
    fail('automation-conflict', '本次工具调用已用于另一项计划');
  return {
    ...actor,
    audience,
    intentKey,
    executionId,
    existingId: previous ? String(previous.id) : undefined,
  };
}

export function saveGroupScheduleReceipt(
  db: DatabaseSync,
  input: AutomationInsert,
  source: NonNullable<ReturnType<typeof prepareGroupSchedule>>,
) {
  db.prepare('UPDATE automations SET group_room_id=?,group_audience=? WHERE automation_id=?').run(
    source.roomId,
    JSON.stringify(source.audience),
    input.automationId,
  );
  db.prepare(
    `INSERT INTO team_group_schedule_receipts
    (execution_id,room_id,message_id,reply_id,automation_id,title,intent_key) VALUES(?,?,?,?,?,?,?)`,
  ).run(
    source.executionId,
    source.roomId,
    source.messageId,
    source.replyId,
    input.automationId,
    input.title,
    source.intentKey,
  );
  db.prepare('UPDATE team_groups SET version=version+1 WHERE room_id=?').run(source.roomId);
}

export function suspendUnavailableGroupSchedules(db: DatabaseSync, now: number) {
  if (!hasGroupSchedules(db)) return;
  const plans = db
    .prepare(
      `SELECT automation_id AS id,group_room_id AS room,owner_character_id AS owner,group_audience AS audience
    FROM automations WHERE group_room_id IS NOT NULL AND (lifecycle_status='active' OR dispatch_status='claimed')`,
    )
    .all();
  for (const plan of plans) {
    if (
      availableAudience(
        db,
        String(plan.room),
        String(plan.owner),
        JSON.parse(String(plan.audience)),
      )
    )
      continue;
    const error = '群聊发起者或发言成员已不可用';
    db.prepare(
      `UPDATE automations SET lifecycle_status=CASE WHEN lifecycle_status='active' THEN 'paused' ELSE lifecycle_status END,
      last_error=CASE WHEN lifecycle_status IN ('active','paused') THEN ? ELSE last_error END,updated_at=?,
      next_run_at=CASE WHEN lifecycle_status IN ('active','paused') THEN coalesce(next_run_at,(SELECT scheduled_at FROM automation_runs WHERE automation_id=? AND dispatch_status='claimed')) ELSE next_run_at END,
      dispatch_status=CASE WHEN dispatch_status='claimed' THEN 'idle' ELSE dispatch_status END WHERE automation_id=?`,
    ).run(error, now, plan.id!, plan.id!);
    db.prepare(
      `UPDATE automation_runs SET dispatch_status='skipped',error=?,updated_at=? WHERE automation_id=? AND dispatch_status='claimed'`,
    ).run(error, now, plan.id!);
  }
}

export interface PendingGroupSchedule {
  runId: string;
  automationId: string;
  title: string;
  prompt: string;
  ownerCharacterId: string;
  audience: SavedGroupScheduleAudience;
}

export function pendingGroupSchedule(
  db: DatabaseSync,
  roomId: string,
): PendingGroupSchedule | null {
  const item = db
    .prepare(
      `SELECT r.run_id AS runId,a.automation_id AS automationId,
    json_extract(r.team_content,'$.title') AS title,json_extract(r.team_content,'$.prompt') AS prompt,
    a.owner_character_id AS ownerCharacterId,a.group_audience AS audienceJson
    FROM automation_runs r JOIN automations a USING(automation_id)
    WHERE a.group_room_id=? AND r.dispatch_status='claimed' ORDER BY r.created_at,r.rowid LIMIT 1`,
    )
    .get(roomId) as unknown as
    (Omit<PendingGroupSchedule, 'audience'> & { audienceJson: string }) | undefined;
  if (!item) return null;
  const { audienceJson, ...fields } = item;
  return { ...fields, audience: JSON.parse(audienceJson) as SavedGroupScheduleAudience };
}

// The caller creates the group source and reply slots in this same transaction.
export function admitGroupSchedule(
  db: DatabaseSync,
  pending: PendingGroupSchedule,
  roomId: string,
  messageId: string,
  now: number,
) {
  const admitted = db
    .prepare(
      `UPDATE automation_runs SET dispatch_status='dispatched',outcome='running',session_id=?,updated_at=?
    WHERE run_id=? AND automation_id=? AND dispatch_status='claimed' AND EXISTS (
      SELECT 1 FROM automations a WHERE a.automation_id=automation_runs.automation_id AND a.group_room_id=?)`,
    )
    .run(roomId, now, pending.runId, pending.automationId, roomId);
  if (!admitted.changes) fail('automation-conflict', '本次群聊执行已失效');
  db.prepare(
    `INSERT INTO team_group_schedule_messages(message_id,room_id,automation_id,title,prompt,run_id)
    VALUES(?,?,?,?,?,?)`,
  ).run(messageId, roomId, pending.automationId, pending.title, pending.prompt, pending.runId);
  db.prepare(
    `UPDATE automations SET run_count=run_count+1,last_run_at=?,updated_at=?,dispatch_status='dispatched',
    lifecycle_status=CASE WHEN max_runs IS NOT NULL AND run_count+1>=max_runs THEN 'completed' ELSE lifecycle_status END,
    last_error=NULL WHERE automation_id=?`,
  ).run(now, now, pending.automationId);
}

export function settleGroupSchedule(
  db: DatabaseSync,
  roomId: string,
  messageId: string,
  now: number,
) {
  const run = db
    .prepare(
      `SELECT r.run_id AS id,r.automation_id AS planId FROM automation_runs r
    JOIN team_group_schedule_messages s USING(run_id) WHERE s.room_id=? AND s.message_id=? AND r.outcome='running'`,
    )
    .get(roomId, messageId);
  if (!run) return;
  const slots = db
    .prepare(
      `SELECT q.state,r.status AS runStatus FROM team_group_replies q LEFT JOIN team_group_attempts t
    ON t.reply_id=q.reply_id AND t.attempt=q.attempt LEFT JOIN runs r ON r.run_id=t.run_id
    WHERE q.message_id=? AND q.room_id=?`,
    )
    .all(messageId, roomId);
  const finished = ['completed', 'failed', 'interrupted', 'cancelled'];
  if (
    !slots.length ||
    slots.some((slot) => !finished.includes(String(slot.state)) || slot.runStatus === 'running')
  )
    return;
  const failed = slots.some((slot) => slot.state === 'failed' || slot.state === 'interrupted');
  const stopped = slots.some((slot) => slot.state === 'cancelled');
  const outcome = failed ? 'failed' : stopped ? 'stopped' : 'succeeded';
  const error = failed ? '有成员未能完成发言' : null;
  db.prepare('UPDATE automation_runs SET outcome=?,error=?,updated_at=? WHERE run_id=?').run(
    outcome,
    error,
    now,
    run.id!,
  );
  db.prepare(
    "UPDATE automations SET dispatch_status='idle',updated_at=? WHERE automation_id=?",
  ).run(now, run.planId!);
}
