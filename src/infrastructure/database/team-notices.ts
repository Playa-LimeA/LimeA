import type { DatabaseSync } from 'node:sqlite';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { teamNoticeInputId } from '../../shared/contracts/team-notice.ts';

export function teamDirectory(db: DatabaseSync) {
  const profile = db
    .prepare('SELECT assistant_id FROM team_company_roster WHERE singleton=1')
    .get();
  if (!profile) return [];
  const members = db
    .prepare(
      `SELECT m.character_id AS id, json_extract(r.summary,'$.name') AS name
    FROM team_company_members m JOIN character_library c USING(character_id)
    JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision ORDER BY m.rowid`,
    )
    .all() as { id: string; name: string }[];
  if (!members.some((member) => member.id === profile.assistant_id))
    members.push({ id: BLANK_CHARACTER_ID, name: '助理' });
  return members;
}

export function noticeEnvelope(senderId: string, senderName: string, content: string) {
  return JSON.stringify({ type: 'team-member-note', senderId, senderName, content });
}

/** Only the inbox entry created with the original delivery may start a recipient turn. */
export function noticeRecipient(
  db: DatabaseSync,
  sessionId: string,
  inputId: string,
  content: string,
) {
  const letter = db
    .prepare(
      `SELECT l.execution_id,l.sender_id,l.sender_name,l.recipient_id,l.content,c.character_id
    FROM session_inputs i JOIN team_letters l ON l.execution_id=i.request_key
    JOIN conversation_characters c ON c.session_id=i.session_id
    WHERE i.input_id=? AND i.session_id=? AND i.input_context IS NULL AND i.plugin_tool IS NULL`,
    )
    .get(inputId, sessionId);
  if (
    !letter ||
    letter.recipient_id !== letter.character_id ||
    typeof letter.recipient_id !== 'string'
  )
    return null;
  const recipientId = letter.recipient_id;
  if (
    inputId !== teamNoticeInputId(String(letter.execution_id)) ||
    sessionId !== teamDirectSessionId(recipientId) ||
    content !==
      noticeEnvelope(
        String(letter.sender_id),
        String(letter.sender_name),
        String(letter.content),
      ) ||
    !teamDirectory(db).some((member) => member.id === recipientId)
  )
    return null;
  return recipientId;
}
