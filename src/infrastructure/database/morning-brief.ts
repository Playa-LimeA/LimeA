import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { MorningBriefSnapshot } from '../../application/ports/automation-store.ts';
import {
  DEFAULT_MORNING_BRIEF_PRESET_CONFIG,
  morningBriefPresetConfigSchema,
} from '../../shared/contracts/automations.ts';
import { hasGroupSchedules } from './group-schedule-delivery.ts';
import { teamWorkStatusSql } from './team-work.ts';

export function hasMorningBriefPresetColumns(db: DatabaseSync): boolean {
  return db
    .prepare('PRAGMA table_info(automations)')
    .all()
    .some((column) => column['name'] === 'preset_kind');
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((entry) => entry['name'] === column);
}

/**
 * 未读晨报防堆积判定：
 * 当目标私聊存在未读标记（sessions.is_unread = 1）且该会话最近一次已完成的运行就是同一晨报计划产生时，
 * 返回 true，跳过本次触发。
 */
export function hasUnreadMorningBrief(
  db: DatabaseSync,
  automationId: string,
  ownerCharacterId: string,
): boolean {
  if (!columnExists(db, 'sessions', 'is_unread')) return false;
  const sessionId = teamDirectSessionId(ownerCharacterId);
  const session = db
    .prepare('SELECT is_unread AS isUnread FROM sessions WHERE session_id = ?')
    .get(sessionId) as { isUnread: number } | undefined;
  if (!session || session.isUnread !== 1) return false;
  const latestRun = db
    .prepare(
      `SELECT run_id AS runId FROM runs
       WHERE session_id = ? AND status = 'completed'
       ORDER BY finished_at DESC, rowid DESC LIMIT 1`,
    )
    .get(sessionId) as { runId: string } | undefined;
  if (!latestRun) return false;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM automation_runs
         WHERE automation_id = ? AND team_run_id = ?`,
      )
      .get(automationId, latestRun.runId),
  );
}

function localDayBounds(now: number): { startOfToday: number; endOfToday: number } {
  const date = new Date(now);
  const startOfToday = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  const endOfToday = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  return { startOfToday, endOfToday };
}

function characterNameLookupSql(column: string): string {
  return `(SELECT json_extract(r.summary,'$.name')
    FROM character_library c
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
    WHERE c.character_id=${column})`;
}

/**
 * 仅在 inputId 对应一条有效的晨报预设 team-schedule 时，返回严格受限的只读元数据快照。
 * 绝不读取 messages、message_parts、memory_entries、memory_buckets、knowledge、questions_json、
 * tool_approvals.path / input_json 或 team_work_tasks.instructions。
 */
export function getMorningBriefSnapshot(
  db: DatabaseSync,
  input: { inputId: string; sessionId: string; now: number },
): MorningBriefSnapshot | null {
  if (!hasMorningBriefPresetColumns(db)) return null;
  const groupsEnabled = hasGroupSchedules(db);
  const groupCheck = groupsEnabled ? 'AND a.group_room_id IS NULL' : '';
  const plan = db
    .prepare(
      `SELECT a.automation_id AS automationId,
              a.owner_character_id AS ownerCharacterId,
              a.preset_config AS presetConfigJson
       FROM automation_runs r
       JOIN automations a USING(automation_id)
       WHERE r.team_input_id = ?
         AND a.preset_kind = 'morning-brief'
         AND a.owner_character_id IS NOT NULL
         ${groupCheck}
       LIMIT 1`,
    )
    .get(input.inputId) as
    | {
        automationId: string;
        ownerCharacterId: string;
        presetConfigJson: string | null;
      }
    | undefined;
  if (!plan || teamDirectSessionId(plan.ownerCharacterId) !== input.sessionId) return null;

  let presetConfig = DEFAULT_MORNING_BRIEF_PRESET_CONFIG;
  if (plan.presetConfigJson) {
    const parsed = morningBriefPresetConfigSchema.safeParse(JSON.parse(plan.presetConfigJson));
    if (parsed.success) presetConfig = parsed.data;
  }

  const { startOfToday, endOfToday } = localDayBounds(input.now);
  const hasCharacters =
    tableExists(db, 'character_library') && tableExists(db, 'character_revisions');
  const ownerNameExpr = hasCharacters ? characterNameLookupSql('a.owner_character_id') : 'NULL';
  const groupCols = groupsEnabled
    ? `, a.group_room_id AS groupRoomId,
       (SELECT g.name FROM team_groups g WHERE g.room_id = a.group_room_id) AS groupName`
    : '';

  const automationRows = db
    .prepare(
      `SELECT a.title, a.next_run_at AS nextRunAt, a.owner_character_id AS ownerCharacterId,
              ${ownerNameExpr} AS ownerName${groupCols}
       FROM automations a
       WHERE a.lifecycle_status = 'active'
         AND a.automation_id <> ?
         AND a.next_run_at IS NOT NULL
         AND a.next_run_at >= ?
         AND a.next_run_at <= ?
       ORDER BY a.next_run_at ASC, a.automation_id ASC
       LIMIT 10`,
    )
    .all(plan.automationId, startOfToday, endOfToday) as Array<{
    title: string;
    nextRunAt: number;
    ownerCharacterId: string | null;
    ownerName: string | null;
    groupRoomId?: string | null;
    groupName?: string | null;
  }>;

  const todayAutomations: MorningBriefSnapshot['todayAutomations'] = automationRows.map((row) => {
    if (row.groupRoomId) {
      return {
        title: row.title,
        nextRunAt: row.nextRunAt,
        category: 'group',
        ...(row.groupName ? { label: row.groupName } : {}),
      };
    }
    if (!row.ownerCharacterId) {
      return { title: row.title, nextRunAt: row.nextRunAt, category: 'work' };
    }
    if (row.ownerCharacterId === plan.ownerCharacterId) {
      return { title: row.title, nextRunAt: row.nextRunAt, category: 'self' };
    }
    return {
      title: row.title,
      nextRunAt: row.nextRunAt,
      category: 'member',
      ...(row.ownerName ? { label: row.ownerName } : {}),
    };
  });

  const hasConvChars = tableExists(db, 'conversation_characters');
  const charJoin = hasConvChars
    ? `LEFT JOIN conversation_characters cc ON cc.session_id = s.session_id`
    : '';
  const charSelect = hasConvChars
    ? `cc.character_id AS characterId, ${hasCharacters ? characterNameLookupSql('cc.character_id') : 'NULL'} AS memberName`
    : 'NULL AS characterId, NULL AS memberName';

  const mapSource = (row: {
    sessionTitle: string | null;
    characterId: string | null;
    memberName: string | null;
  }): { kind: 'work' | 'member' | 'self'; label: string } => {
    if (row.characterId) {
      if (row.characterId === plan.ownerCharacterId) return { kind: 'self', label: '' };
      return { kind: 'member', label: row.memberName ?? '' };
    }
    return { kind: 'work', label: row.sessionTitle ?? '' };
  };

  let pendingQuestions: MorningBriefSnapshot['pendingQuestions'] = { total: 0, sources: [] };
  if (tableExists(db, 'tool_questions')) {
    const qTotal = Number(
      (
        db
          .prepare(
            `SELECT count(*) AS count FROM tool_questions
             WHERE status = 'pending' AND (deadline_at IS NULL OR deadline_at > ?)`,
          )
          .get(input.now) as { count: number }
      ).count,
    );
    const qRows =
      qTotal > 0
        ? (db
            .prepare(
              `SELECT s.title AS sessionTitle, ${charSelect}
               FROM tool_questions q
               JOIN sessions s ON s.session_id = q.session_id
               ${charJoin}
               WHERE q.status = 'pending' AND (q.deadline_at IS NULL OR q.deadline_at > ?)
               ORDER BY q.created_at DESC, q.rowid DESC
               LIMIT 5`,
            )
            .all(input.now) as Array<{
            sessionTitle: string | null;
            characterId: string | null;
            memberName: string | null;
          }>)
        : [];
    pendingQuestions = { total: qTotal, sources: qRows.map(mapSource) };
  }

  let pendingApprovals: MorningBriefSnapshot['pendingApprovals'] = {
    total: 0,
    byKind: {},
    sources: [],
  };
  if (tableExists(db, 'tool_approvals')) {
    const kindRows = db
      .prepare(
        `SELECT kind, count(*) AS count FROM tool_approvals
         WHERE status = 'pending'
         GROUP BY kind`,
      )
      .all() as Array<{ kind: string; count: number }>;
    const byKind: Record<string, number> = {};
    let total = 0;
    for (const row of kindRows) {
      const count = Number(row.count);
      byKind[row.kind] = count;
      total += count;
    }
    const aRows =
      total > 0
        ? (db
            .prepare(
              `SELECT s.title AS sessionTitle, ${charSelect}
               FROM tool_approvals a
               JOIN tool_executions e USING(execution_id)
               JOIN runs r USING(run_id)
               JOIN sessions s ON s.session_id = r.session_id
               ${charJoin}
               WHERE a.status = 'pending'
               ORDER BY a.created_at DESC, a.rowid DESC
               LIMIT 5`,
            )
            .all() as Array<{
            sessionTitle: string | null;
            characterId: string | null;
            memberName: string | null;
          }>)
        : [];
    pendingApprovals = { total, byKind, sources: aRows.map(mapSource) };
  }

  let teamWorkTasks: MorningBriefSnapshot['teamWorkTasks'] = { waitingUserTotal: 0, items: [] };
  if (tableExists(db, 'team_work_tasks')) {
    const waitingRow = db
      .prepare(
        `SELECT count(*) AS count FROM (
           SELECT ${teamWorkStatusSql} AS status
           FROM team_work_tasks t
           LEFT JOIN runs r ON r.run_id = t.work_run_id AND r.session_id = t.work_session_id
         ) WHERE status IN ('waiting-user', 'waiting-approval')`,
      )
      .get() as { count: number };
    const ownRows = db
      .prepare(
        `SELECT title, status FROM (
           SELECT t.title, t.created_at, t.rowid, t.delivery_closed,
                  ${teamWorkStatusSql} AS status
           FROM team_work_tasks t
           LEFT JOIN runs r ON r.run_id = t.work_run_id AND r.session_id = t.work_session_id
           WHERE t.character_id = ?
         )
         WHERE status IN ('waiting-user', 'waiting-approval', 'waiting-role', 'running', 'queued')
            OR (delivery_closed = 0 AND status IN ('completed', 'failed', 'cancelled', 'interrupted'))
         ORDER BY created_at DESC, rowid DESC
         LIMIT 5`,
      )
      .all(plan.ownerCharacterId) as Array<{ title: string; status: string }>;
    teamWorkTasks = {
      waitingUserTotal: Number(waitingRow.count),
      items: ownRows.map((row) => ({
        title: row.title,
        status: row.status,
        isCurrentOwner: true,
      })),
    };
  }

  let queuedColleagueNotesCount = 0;
  if (tableExists(db, 'session_inputs')) {
    const queuedRow = db
      .prepare(
        `SELECT count(*) AS count FROM session_inputs
         WHERE session_id = ? AND state = 'queued'
           AND (input_id GLOB 'team-notice:*' OR input_id GLOB 'team-consult:*')`,
      )
      .get(input.sessionId) as { count: number };
    queuedColleagueNotesCount = Number(queuedRow.count);
  }

  return {
    automationId: plan.automationId,
    ownerCharacterId: plan.ownerCharacterId,
    presetConfig,
    todayAutomations,
    pendingQuestions,
    pendingApprovals,
    teamWorkTasks,
    queuedColleagueNotesCount,
  };
}
