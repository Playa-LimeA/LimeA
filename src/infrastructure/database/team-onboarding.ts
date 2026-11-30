import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { teamOnboardingInputId } from '../../shared/contracts/team-notice.ts';
import { afterInputRemoval, enqueueSessionInput } from './session-inputs.ts';

export const onboardingEnvelope = (characterId: string) =>
  JSON.stringify({ type: 'team-onboarding', characterId });

/** Called inside the mutation transaction; keep the marker and any dispatched run. */
export function withdrawTeamOnboarding(db: DatabaseSync, characterId: string, now: number) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_member_onboarding'").get()) return;
  const sessionId = teamDirectSessionId(characterId);
  const { changes } = db
    .prepare(
      `UPDATE session_inputs SET state='deleted',updated_at=?,version=version+1
       WHERE session_id=? AND input_id=? AND state='queued'`,
    )
    .run(now, sessionId, teamOnboardingInputId(characterId));
  if (changes) afterInputRemoval(db, sessionId);
}

/** Called inside the roster transaction; the marker survives membership removal. */
export function enqueueTeamOnboarding(db: DatabaseSync, characterId: string, now: number) {
  const inputId = teamOnboardingInputId(characterId);
  const added = db
    .prepare('INSERT OR IGNORE INTO team_member_onboarding VALUES(?,?,?)')
    .run(characterId, inputId, now);
  if (!added.changes) {
    // A rejoining member must not inherit an old, undispatched onboarding input.
    withdrawTeamOnboarding(db, characterId, now);
    return;
  }
  const sessionId = teamDirectSessionId(characterId);
  db.prepare(
    `INSERT INTO sessions(session_id,title,created_at,updated_at,conversation_mode)
    SELECT ?,json_extract(r.summary,'$.name'),?,?,'chat' FROM character_library c
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
    WHERE c.character_id=? ON CONFLICT(session_id) DO NOTHING`,
  ).run(sessionId, now, now, characterId);
  db.prepare(
    `INSERT OR IGNORE INTO conversation_characters(session_id,character_id,revision)
    SELECT ?,character_id,latest_revision FROM character_library WHERE character_id=?`,
  ).run(sessionId, characterId);
  if (db.prepare('SELECT 1 FROM runs WHERE session_id=?').get(sessionId)) return;
  if (
    !enqueueSessionInput(
      db,
      { inputId, sessionId, requestKey: inputId, content: onboardingEnvelope(characterId) },
      now,
    )
  )
    throw new Error('Recipient inbox is full');
}

export function onboardingRecipient(
  db: DatabaseSync,
  sessionId: string,
  inputId: string,
  content: string,
) {
  const row = db
    .prepare(
      `SELECT o.character_id FROM team_member_onboarding o
    JOIN conversation_characters c ON c.character_id=o.character_id AND c.session_id=?
    JOIN team_company_members m ON m.character_id=o.character_id
    WHERE o.input_id=? AND NOT EXISTS(SELECT 1 FROM runs WHERE session_id=?)`,
    )
    .get(sessionId, inputId, sessionId);
  const id = row?.character_id;
  return typeof id === 'string' &&
    sessionId === teamDirectSessionId(id) &&
    inputId === teamOnboardingInputId(id) &&
    content === onboardingEnvelope(id)
    ? id
    : null;
}
