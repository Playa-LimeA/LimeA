import { closeUnavailableTeamWork } from './team-work-notices.ts';
import { suspendUnavailableSchedules } from './team-automations.ts';
import { teamDirectory, noticeEnvelope } from './team-notices.ts';
import { getTeamOfficeSnapshot } from './team-office.ts';
import { queueTeamReplies, listTeamReplyReceipts } from './team-replies.ts';
import { enqueueSessionInput } from './session-inputs.ts';
import { enqueueTeamOnboarding } from './team-onboarding.ts';
import { teamNoticeInputId, isTeamUserRun } from '../../shared/contracts/team-notice.ts';
import type { DatabaseSync } from 'node:sqlite';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import type { SyncTeamMessagingStore } from '../../application/ports/team-messaging-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import {
  teamLetterInput,
  teamRosterRequest,
  type TeamLetter,
} from '../../shared/contracts/team-messaging.ts';

const projection = `SELECT execution_id AS executionId, run_id AS runId, sender_id AS senderId,
  sender_name AS senderName, recipient_id AS recipientId, recipient_name AS recipientName,
  content, created_at AS createdAt, CASE WHEN EXISTS (
    SELECT 1 FROM session_inputs i WHERE i.input_id='team-letter:ask:'||team_letters.execution_id
  ) THEN 'consultation' ELSE 'note' END AS kind FROM team_letters`;

export function createTeamMessagingRepositories(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): SyncTeamMessagingStore {
  const company = () =>
    db.prepare('SELECT assistant_id FROM team_company_roster WHERE singleton=1').get() as
      { assistant_id: string | null } | undefined;
  const memberDirectory = (sessionId: string) => {
    const id = db
      .prepare('SELECT character_id FROM conversation_characters WHERE session_id=?')
      .get(sessionId)?.character_id;
    if (typeof id !== 'string' || teamDirectSessionId(id) !== sessionId) return null;
    const members = teamDirectory(db);
    return members.some((member) => member.id === id) ? { id, members } : null;
  };
  return {
    getTeamAssistantMemberId: () => company()?.assistant_id ?? null,
    getTeamOfficeSnapshot: () => getTeamOfficeSnapshot(db, transact),
    teamRoster(raw) {
      const input = teamRosterRequest.parse(raw);
      return transact(() => {
        const exists = company();
        if (!exists && input.op !== 'initialize') throw new Error('Company unavailable');
        if (!exists || input.op !== 'initialize') {
          if (!exists) db.prepare('INSERT INTO team_company_roster VALUES(1,NULL)').run();
          if (input.op !== 'assistant') {
            for (const id of new Set(input.memberIds)) {
              if (id === BLANK_CHARACTER_ID) continue;
              if (
                input.op === 'invite' &&
                !db.prepare('SELECT 1 FROM character_library WHERE character_id=?').get(id)
              )
                throw new Error('Character unavailable');
              const added = db
                .prepare('INSERT OR IGNORE INTO team_company_members VALUES(?)')
                .run(id);
              if (input.op === 'invite' && added.changes) enqueueTeamOnboarding(db, id, Date.now());
            }
          }
          if (input.op !== 'invite') {
            if (
              input.assistantMemberId &&
              !db
                .prepare('SELECT 1 FROM team_company_members WHERE character_id=?')
                .get(input.assistantMemberId)
            )
              throw new Error('Assistant must be a company member');
            db.prepare('UPDATE team_company_roster SET assistant_id=? WHERE singleton=1').run(
              input.assistantMemberId,
            );
          }
        }
        suspendUnavailableSchedules(db, Date.now());
        closeUnavailableTeamWork(db);
        return {
          memberIds: db
            .prepare('SELECT character_id FROM team_company_members ORDER BY rowid')
            .all()
            .map((row) => String(row.character_id)),
          assistantMemberId: company()!.assistant_id,
        };
      });
    },
    listTeamLetters(id) {
      const letters = db
        .prepare(projection + ' WHERE sender_id=? OR recipient_id=? ORDER BY created_at, rowid')
        .all(id, id) as unknown as TeamLetter[];
      return letters
        .concat(listTeamReplyReceipts(db, id))
        .sort((a, b) => a.createdAt - b.createdAt);
    },
    queueTeamReplies(sessionId) {
      return transact(() =>
        queueTeamReplies(db, new Set(teamDirectory(db).map((member) => member.id)), sessionId),
      );
    },
    resumeTeamNoticeQueues(reason) {
      return transact(() => {
        const rows = db
          .prepare(
            `SELECT DISTINCT q.session_id FROM session_input_queues q
          JOIN session_inputs i ON q.session_id=i.session_id
          WHERE i.state='queued' AND (i.input_id GLOB 'team-letter:*' OR i.input_id GLOB 'team-schedule:*' OR i.input_id GLOB 'team-work:*' OR i.input_id GLOB 'team-onboarding:*') AND q.session_id GLOB 'team-dm-*'
          AND (q.paused=0 OR q.pause_reason IN ('model-unavailable','dispatch-failed') OR (?='startup' AND q.pause_reason='restart'))`,
          )
          .all(reason);
        for (const row of rows)
          db.prepare(
            'UPDATE session_input_queues SET paused=0,pause_reason=NULL,generation=generation+1,revision=revision+1 WHERE session_id=? AND paused=1',
          ).run(row.session_id!);
        return rows.map((row) => String(row.session_id));
      });
    },
    teamLetterStatus(id) {
      return db.prepare('SELECT 1 FROM team_letters WHERE execution_id=?').get(id)
        ? 'completed'
        : null;
    },
    listTeamMembers: (sessionId) => memberDirectory(sessionId)?.members ?? [],
    teamAddressBook(sessionId) {
      const directory = memberDirectory(sessionId);
      if (!directory) return { members: [], received: [] };
      const { id, members } = directory;
      const received = db
        .prepare(projection + ' WHERE recipient_id=? ORDER BY created_at DESC, rowid DESC LIMIT 16')
        .all(id)
        .reverse() as unknown as TeamLetter[];
      return { members: members.filter((m) => m.id !== id), received };
    },
    deliverTeamLetter(executionId, raw) {
      const input = teamLetterInput.parse(raw);
      return transact(() => {
        const execution = db
          .prepare(
            `SELECT e.run_id,r.request_key,r.session_id,c.character_id AS sender,e.input_json FROM tool_executions e
          JOIN runs r USING(run_id) JOIN conversation_characters c USING(session_id) JOIN run_characters rc USING(run_id)
          WHERE e.execution_id=? AND e.name='TeamMessage' AND e.status='running' AND r.status='running'
          AND json_extract(rc.snapshot,'$.characterId')=c.character_id`,
          )
          .get(executionId);
        if (
          !execution ||
          !isTeamUserRun(String(execution.request_key)) ||
          typeof execution.sender !== 'string' ||
          teamDirectSessionId(execution.sender) !== execution.session_id
        )
          throw new Error('Invalid sending session');
        const intended = teamLetterInput.parse(JSON.parse(String(execution.input_json)));
        if (
          intended.recipientId !== input.recipientId ||
          intended.content !== input.content ||
          (intended.reply ?? 'none') !== (input.reply ?? 'none')
        )
          throw new Error('Delivery intent mismatch');
        const previous = db.prepare(projection + ' WHERE execution_id=?').get(executionId);
        if (previous) return previous as unknown as TeamLetter;
        const members = teamDirectory(db);
        const sender = members.find((m) => m.id === execution.sender);
        const recipient = members.find((m) => m.id === input.recipientId);
        if (!sender || !recipient || sender.id === recipient.id)
          throw new Error('Invalid company recipient or sender');
        const letter: TeamLetter = {
          executionId,
          runId: String(execution.run_id),
          senderId: sender.id,
          senderName: sender.name,
          recipientId: recipient.id,
          recipientName: recipient.name,
          content: input.content,
          kind: input.reply === 'resume' ? 'consultation' : 'note',
          createdAt: Date.now(),
        };
        db.prepare('INSERT INTO team_letters VALUES(?,?,?,?,?,?,?,?)').run(
          executionId,
          letter.runId,
          sender.id,
          sender.name,
          recipient.id,
          recipient.name,
          letter.content,
          letter.createdAt,
        );
        const sessionId = teamDirectSessionId(recipient.id);
        db.prepare(
          "INSERT INTO sessions(session_id,title,created_at,updated_at,conversation_mode) VALUES(?,?,?,?,'chat') ON CONFLICT(session_id) DO NOTHING",
        ).run(sessionId, recipient.name, letter.createdAt, letter.createdAt);
        db.prepare(
          'INSERT OR IGNORE INTO conversation_characters(session_id,character_id,revision) SELECT ?,character_id,latest_revision FROM character_library WHERE character_id=?',
        ).run(sessionId, recipient.id);
        if (
          db
            .prepare('SELECT character_id FROM conversation_characters WHERE session_id=?')
            .get(sessionId)?.character_id !== recipient.id
        )
          throw new Error('Recipient conversation binding changed');
        if (
          !enqueueSessionInput(
            db,
            {
              inputId: teamNoticeInputId(executionId, input.reply === 'resume' ? 'ask' : 'note'),
              sessionId,
              requestKey: executionId,
              content: noticeEnvelope(
                sender.id,
                sender.name,
                input.content,
                input.reply === 'resume',
              ),
            },
            letter.createdAt,
          )
        )
          throw new Error('Recipient inbox is full');
        return letter;
      });
    },
  };
}
