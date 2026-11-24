import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { teamNoticeInputId } from '../../shared/contracts/team-notice.ts';
import type { TeamLetter } from '../../shared/contracts/team-messaging.ts';
import { enqueueSessionInput } from './session-inputs.ts';

// Only a committed, addressed consultation can produce a result. Keep the finished
// recipient run as the outbox while the sender's queue is full or the app is closed.
const maxAnswerChars = 32_000;
const outcomes = `SELECT l.execution_id AS id, l.sender_id AS asker,
  l.recipient_id AS respondent, l.recipient_name AS respondentName, l.content AS question,
  s.session_id AS destination, i.session_id AS inbox,
  COALESCE(r.status,'unavailable') AS status,
  CASE WHEN r.status='completed' THEN m.content END AS answer
  FROM team_letters l JOIN session_inputs i ON i.input_id='team-letter:ask:'||l.execution_id AND i.request_key=l.execution_id
  JOIN tool_executions e ON e.execution_id=l.execution_id AND e.run_id=l.run_id AND e.name='TeamMessage'
    AND json_extract(e.input_json,'$.reply')='resume'
  JOIN runs s ON s.run_id=l.run_id
  JOIN conversation_characters c ON c.session_id=s.session_id AND c.character_id=l.sender_id
  LEFT JOIN runs r ON r.run_id=i.run_id AND r.input_message_id=i.input_id AND r.session_id=i.session_id
    AND r.request_key='session-input:'||i.input_id
  LEFT JOIN messages m ON m.message_id=r.output_message_id AND m.run_id=r.run_id AND m.role='assistant'
  WHERE (i.state='deleted' OR (i.state='dispatched' AND r.status IN ('completed','failed','cancelled','interrupted')))`;

interface Outcome {
  id: string;
  asker: string;
  respondent: string;
  respondentName: string;
  question: string;
  destination: string;
  inbox: string;
  status: string;
  answer: string | null;
}

function resultEnvelope(outcome: Outcome) {
  const answer = Array.from(outcome.answer?.trim() ?? '');
  return JSON.stringify({
    type: 'team-member-reply',
    requestId: outcome.id,
    senderId: outcome.respondent,
    senderName: outcome.respondentName,
    question: outcome.question,
    status: outcome.status === 'completed' && !answer.length ? 'empty' : outcome.status,
    ...(answer.length ? { answer: answer.slice(0, maxAnswerChars).join('') } : {}),
    ...(answer.length > maxAnswerChars ? { truncated: true } : {}),
  });
}

export function replyRecipient(
  db: DatabaseSync,
  sessionId: string,
  inputId: string,
  content: string,
) {
  const outcome = db
    .prepare(
      outcomes +
        ` AND l.execution_id=? AND EXISTS (SELECT 1 FROM session_inputs b
    WHERE b.input_id=? AND b.input_id='team-letter:reply:'||l.execution_id AND b.session_id=s.session_id
      AND b.request_key='reply:'||l.execution_id AND b.content=? AND b.input_context IS NULL AND b.plugin_tool IS NULL)`,
    )
    .get(inputId.slice(teamNoticeInputId('', 'reply').length), inputId, content) as unknown as
    Outcome | undefined;
  if (
    !outcome ||
    outcome.destination !== sessionId ||
    teamDirectSessionId(outcome.asker) !== sessionId ||
    teamDirectSessionId(outcome.respondent) !== outcome.inbox ||
    resultEnvelope(outcome) !== content
  )
    return null;
  return outcome.asker;
}

export function queueTeamReplies(db: DatabaseSync, memberIds: Set<string>, sessionId?: string) {
  const memberId =
    sessionId &&
    db.prepare('SELECT character_id FROM conversation_characters WHERE session_id=?').get(sessionId)
      ?.character_id;
  const candidates = db
    .prepare(
      outcomes +
        ` AND NOT EXISTS (SELECT 1 FROM session_inputs b WHERE b.input_id='team-letter:reply:'||l.execution_id)` +
        (sessionId
          ? ` AND l.execution_id IN (
           SELECT request_key FROM session_inputs WHERE session_id=? AND input_id GLOB 'team-letter:ask:*'
           UNION ALL SELECT execution_id FROM team_letters WHERE sender_id=?)`
          : " AND i.input_id GLOB 'team-letter:ask:*'") +
        ' ORDER BY COALESCE(r.finished_at,i.updated_at),i.sequence,l.execution_id',
    )
    .iterate(...(sessionId ? [sessionId, memberId ?? null] : []));
  const delivered: { senderId: string; recipientId: string }[] = [];
  const full = new Set<string>();
  for (const row of candidates) {
    const outcome = row as unknown as Outcome;
    if (
      !memberIds.has(outcome.asker) ||
      full.has(outcome.destination) ||
      teamDirectSessionId(outcome.asker) !== outcome.destination ||
      teamDirectSessionId(outcome.respondent) !== outcome.inbox
    )
      continue;
    const queued = enqueueSessionInput(
      db,
      {
        inputId: teamNoticeInputId(outcome.id, 'reply'),
        requestKey: 'reply:' + outcome.id,
        sessionId: outcome.destination,
        content: resultEnvelope(outcome),
      },
      Date.now(),
    );
    if (queued) delivered.push({ senderId: outcome.respondent, recipientId: outcome.asker });
    else full.add(outcome.destination);
  }
  return delivered;
}

/** The centered receipt appears when the return actually reaches the sender's inbox. */
export function listTeamReplyReceipts(db: DatabaseSync, characterId: string): TeamLetter[] {
  return db
    .prepare(
      `SELECT i.input_id AS executionId, l.run_id AS runId,
    l.recipient_id AS senderId, l.recipient_name AS senderName, l.sender_id AS recipientId,
    l.sender_name AS recipientName, '' AS content, i.created_at AS createdAt,
    CASE WHEN json_extract(i.content,'$.status')='completed' THEN 'reply' ELSE 'unanswered' END AS kind
    FROM team_letters l JOIN session_inputs i ON i.input_id='team-letter:reply:'||l.execution_id
    WHERE l.sender_id=? OR l.recipient_id=? ORDER BY i.created_at,i.sequence`,
    )
    .all(characterId, characterId) as unknown as TeamLetter[];
}
