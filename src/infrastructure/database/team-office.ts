import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type {
  TeamOfficeActivity,
  TeamOfficeMember,
  TeamOfficeSnapshot,
} from '../../shared/contracts/team-office.ts';
import { pendingRunApprovalSql, teamWorkStatusSql } from './team-work.ts';

type Card = Pick<TeamOfficeMember, 'characterId' | 'name' | 'avatarUrl'>;
type SeatedMember = Omit<TeamOfficeMember, 'activity'>;

function loadRoster(db: DatabaseSync) {
  const company = db
    .prepare('SELECT assistant_id FROM team_company_roster WHERE singleton=1')
    .get();
  if (!company) throw new Error('Company unavailable');
  const cards = db
    .prepare(
      `SELECT m.character_id AS characterId, json_extract(r.summary,'$.name') AS name,
    CASE WHEN json_extract(r.summary,'$.avatar.kind')='image' THEN json_extract(r.summary,'$.avatar.dataUrl') END AS avatarUrl
    FROM team_company_members m JOIN character_library c USING(character_id)
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
    WHERE m.character_id<>? ORDER BY m.rowid`,
    )
    .all(BLANK_CHARACTER_ID) as Card[];
  return { cards, assistantId: company.assistant_id as string | null };
}

function reconcileSeats(db: DatabaseSync): SeatedMember[] {
  const { cards, assistantId } = loadRoster(db);
  const ordinary = new Set(
    cards.filter((card) => card.characterId !== assistantId).map((card) => card.characterId),
  );
  const saved = db
    .prepare('SELECT character_id AS id,seat_index AS seat FROM team_office_seats')
    .all() as { id: string; seat: number }[];
  const seats = new Map<string, number>();
  const occupied = new Set<number>();
  const release = db.prepare('DELETE FROM team_office_seats WHERE character_id=?');
  for (const { id, seat } of saved) {
    if (ordinary.has(id)) {
      seats.set(id, seat);
      occupied.add(seat);
    } else {
      release.run(id);
    }
  }
  const assign = db.prepare('INSERT INTO team_office_seats(character_id,seat_index) VALUES(?,?)');
  let next = 0;
  for (const id of ordinary) {
    if (seats.has(id)) continue;
    while (occupied.has(next)) next++;
    assign.run(id, next);
    seats.set(id, next++);
  }
  return cards.map((card) => ({
    ...card,
    seatIndex: seats.get(card.characterId) ?? null,
    isAssistant: card.characterId === assistantId,
  }));
}

const priority = {
  'waiting-approval': 0,
  'waiting-user': 1,
  'waiting-role': 2,
  working: 3,
  replying: 4,
  queued: 5,
  idle: 6,
} as const;

function memberActivities(db: DatabaseSync, members: SeatedMember[]) {
  const privateSessions = Object.fromEntries(
    members.map(({ characterId }) => [teamDirectSessionId(characterId), characterId]),
  );
  const rows = db
    .prepare(
      `WITH members AS (
      SELECT key AS session_id,value AS character_id FROM json_each(?)
    )
    SELECT t.character_id AS id,${teamWorkStatusSql(db)} AS activity
    FROM team_work_tasks t JOIN members m USING(character_id)
    LEFT JOIN runs r ON r.run_id=t.work_run_id AND r.session_id=t.work_session_id
    WHERE t.delivery_closed=0 AND t.launch_error IS NULL AND (t.work_run_id IS NULL OR r.status='running')
    UNION ALL
    SELECT m.character_id AS id, CASE
      WHEN ${pendingRunApprovalSql(db)} THEN 'waiting-approval'
      WHEN EXISTS(SELECT 1 FROM tool_questions q WHERE q.run_id=r.run_id AND q.status='pending') THEN 'waiting-user'
      ELSE 'replying' END AS activity
    FROM members m JOIN conversation_characters c USING(session_id,character_id)
    JOIN runs r ON r.session_id=m.session_id AND r.status='running'
    UNION ALL
    SELECT m.character_id AS id,'queued' AS activity FROM members m
    JOIN conversation_characters c USING(session_id,character_id)
    WHERE EXISTS(SELECT 1 FROM session_inputs i WHERE i.session_id=m.session_id AND i.state='queued')`,
    )
    .all(JSON.stringify(privateSessions)) as {
    id: string;
    activity: keyof typeof priority | 'running';
  }[];
  const activity = new Map<string, keyof typeof priority>();
  for (const row of rows) {
    const state = row.activity === 'running' ? 'working' : row.activity;
    if (priority[state] < priority[activity.get(row.id) ?? 'idle']) activity.set(row.id, state);
  }
  return activity;
}

export function getTeamOfficeSnapshot(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): TeamOfficeSnapshot {
  // Run separately from invitations, role changes and the read-only activity query.
  // Re-reading the roster on failure lets an unavailable company or broken roster
  // still fail the request without logging a misleading seat-write warning.
  let members: SeatedMember[];
  let seatsUnavailable = false;
  try {
    members = transact(() => reconcileSeats(db));
  } catch (error) {
    const { cards, assistantId } = loadRoster(db);
    console.warn('团队办公室席位写入失败', error);
    seatsUnavailable = true;
    members = cards.map((card) => ({
      ...card,
      seatIndex: null,
      isAssistant: card.characterId === assistantId,
    }));
  }
  const seatFlag = seatsUnavailable ? { seatsUnavailable: true as const } : {};
  let activities: Map<string, TeamOfficeActivity>;
  try {
    activities = memberActivities(db, members);
  } catch (error) {
    console.warn('团队办公室活动读取失败', error);
    return {
      members: members.map((member) => ({ ...member, activity: 'unknown' })),
      activityState: 'failed',
      ...seatFlag,
    };
  }
  return {
    members: members.map((member) => ({
      ...member,
      activity: activities.get(member.characterId) ?? 'idle',
    })),
    activityState: 'ready',
    ...seatFlag,
  };
}
