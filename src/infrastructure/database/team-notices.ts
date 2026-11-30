import { isTeamWorkInput } from '../../shared/contracts/team-work.ts';
import { readWorkNotice } from './team-work-notices.ts';
import { onboardingRecipient } from './team-onboarding.ts';
import { isTeamOnboardingInput } from '../../shared/contracts/team-notice.ts';
import type { DatabaseSync } from 'node:sqlite';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import {
  isTeamScheduleInput,
  teamNoticeInputId,
  teamNoticeKind,
} from '../../shared/contracts/team-notice.ts';
import { scheduleRecipient } from './team-automations.ts';
import { replyRecipient } from './team-replies.ts';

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

export function noticeEnvelope(
  senderId: string,
  senderName: string,
  content: string,
  consult = false,
) {
  return JSON.stringify({
    type: consult ? 'team-member-question' : 'team-member-note',
    senderId,
    senderName,
    content,
  });
}

/** Only the inbox entry created with the original delivery may start a recipient turn. */
export function noticeRecipient(
  db: DatabaseSync,
  sessionId: string,
  inputId: string,
  content: string,
) {
  if (isTeamOnboardingInput(inputId)) {
    const id = onboardingRecipient(db, sessionId, inputId, content);
    return id && teamDirectory(db).some((member) => member.id === id) ? id : null;
  }
  if (isTeamWorkInput(inputId))
    return readWorkNotice(db, inputId, sessionId, content)?.task.characterId ?? null;
  if (isTeamScheduleInput(inputId)) return scheduleRecipient(db, sessionId, inputId, content);
  const kind = teamNoticeKind(inputId);
  if (kind === 'reply') {
    const id = replyRecipient(db, sessionId, inputId, content);
    return id && teamDirectory(db).some((member) => member.id === id) ? id : null;
  }
  const letter = db
    .prepare(
      `SELECT l.execution_id,l.sender_id,l.sender_name,l.recipient_id,l.content,c.character_id,
      json_extract(e.input_json,'$.reply') AS reply
    FROM session_inputs i JOIN team_letters l ON l.execution_id=i.request_key
    LEFT JOIN tool_executions e ON e.execution_id=l.execution_id AND e.run_id=l.run_id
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
    inputId !== teamNoticeInputId(String(letter.execution_id), kind) ||
    (letter.reply === 'resume') !== (kind === 'ask') ||
    sessionId !== teamDirectSessionId(recipientId) ||
    content !==
      noticeEnvelope(
        String(letter.sender_id),
        String(letter.sender_name),
        String(letter.content),
        kind === 'ask',
      ) ||
    !teamDirectory(db).some((member) => member.id === recipientId)
  )
    return null;
  return recipientId;
}
