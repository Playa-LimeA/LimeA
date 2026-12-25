import { pendingTeamGroupApprovals } from './team-group-approvals.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  SyncTeamGroupStore,
  TeamGroupClaim,
  TeamGroupContextLine,
  TeamGroupContextTool,
  TeamGroupRouting,
  TeamGroupRoutingChoice,
  TeamGroupRoutingRef,
  TeamGroupRun,
  TeamGroupToolFact,
  TeamGroupToolSummary,
} from '../../application/ports/team-group-store.ts';
import {
  teamGroupDefaultMemberIds,
  teamGroupRequestSchema,
  type LegacyTeamGroupDepartment,
  type TeamGroupDepartment,
  type TeamGroupReply,
  type TeamGroupReplyMode,
  type TeamGroupReplyTool,
  type TeamGroupRequest,
  type TeamGroupResult,
  type TeamGroupRoom,
  type TeamGroupRunRef,
} from '../../shared/contracts/team-group.ts';
import {
  isTeamGroupSessionId,
  teamGroupSessionPrefix,
} from '../../shared/contracts/team-group-session.ts';
import { fail } from './errors.ts';
import { readTeamGroupReplyTools, readTeamGroupToolSummary } from './team-group-tool-snapshot.ts';
import {
  admitGroupSchedule,
  pendingGroupSchedule,
  settleGroupSchedule,
  suspendUnavailableGroupSchedules,
} from './group-schedule-delivery.ts';

type GroupRow = {
  room_id: string;
  name: string;
  created_at: number;
  version: number;
  reply_mode: string;
  reply_mode_revision: number;
};
type MemberRow = { character_id: string; name: string | null };
type MessageRow = {
  message_id: string;
  text: string;
  reference_id: string | null;
  created_at: number;
};
type ReplyState =
  | 'waiting'
  | 'claimed'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'unconfirmed';
type BatchState = 'running' | 'stopping' | 'recovery' | 'unconfirmed';
type BatchRow = {
  room_id: string;
  message_id: string;
  reply_id: string | null;
  generation: number;
  state: BatchState;
  pending_route: string | null;
};
type PendingRoute = {
  candidateIds: string[];
  fallbackMemberId?: string;
  fallbackOnly?: true;
  attempted?: true;
};
type ReplyRow = {
  reply_id: string;
  room_id: string;
  message_id: string;
  character_id: string;
  character_name: string;
  session_id: string;
  output_message_id: string | null;
  ordinal: number;
  state: ReplyState;
  attempt: number;
  revoked: number;
  context_through: number | null;
  tool_snapshot: string | null;
  published_sequence: number | null;
  published_at: number | null;
  error_code: string | null;
};
type AttemptRow = { generation: number; request_key: string; run_id: string | null };
type PublicLine = {
  id?: string;
  sequence: number;
  text: string;
  speaker: string | null;
  created_at: number;
  source_message_id?: string | null;
  reply_failed?: number;
};
type RunAdmission = {
  sessionId: string;
  characterId?: string | undefined;
  requestKey: string;
  content: string;
  runId: string;
  teamGroupReply?: TeamGroupRunRef | undefined;
};
type TerminalRun = {
  runId: string;
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted';
  errorCode: string | null;
  outputMessageId: string;
  text: string;
  finishedAt: number;
};

const publicLines = `
  SELECT m.room_id,m.message_id AS id,m.sequence,m.text,m.created_at,
    CASE WHEN s.message_id IS NOT NULL THEN 'Scheduled task' END AS speaker,NULL AS source_message_id,NULL AS ordinal
  FROM team_group_messages m LEFT JOIN team_group_schedule_messages s ON s.message_id=m.message_id
  UNION ALL
  SELECT q.room_id,q.reply_id,q.published_sequence,o.content,q.published_at,q.character_name,q.message_id,q.ordinal
  FROM team_group_replies q JOIN messages o ON o.message_id=q.output_message_id
`;

function replyStatus(
  reply: ReplyRow,
  batch: BatchRow | null,
  running: boolean,
): TeamGroupReply['status'] {
  if (reply.state === 'cancelled' && running) return 'stopping';
  if (reply.state === 'waiting') return batch?.state === 'recovery' ? 'paused' : 'queued';
  if (reply.state === 'claimed') return 'running';
  return reply.state;
}

function groupError(code: string): TeamGroupResult {
  return { kind: 'error', code };
}

function replyMode(row: GroupRow): TeamGroupReplyMode {
  return JSON.parse(row.reply_mode) as TeamGroupReplyMode;
}

export function createTeamGroupRepositories(
  db: DatabaseSync,
  transaction: <T>(action: () => T) => T,
) {
  const available = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_groups'").get(),
  );
  const get = <T>(sql: string, ...args: SQLInputValue[]): T | null =>
    (db.prepare(sql).get(...args) as unknown as T | undefined) ?? null;
  const all = <T>(sql: string, ...args: SQLInputValue[]): T[] =>
    db.prepare(sql).all(...args) as unknown as T[];
  const touch = (roomId: string) => {
    db.prepare('UPDATE team_groups SET version=version+1 WHERE room_id=?').run(roomId);
  };
  const group = (roomId: string) =>
    get<GroupRow>('SELECT * FROM team_groups WHERE room_id=?', roomId);
  const batch = (roomId: string) =>
    get<BatchRow>('SELECT * FROM team_group_batches WHERE room_id=?', roomId);
  const reply = (replyId: string) =>
    get<ReplyRow>('SELECT * FROM team_group_replies WHERE reply_id=?', replyId);
  const attempt = (replyId: string, number: number) =>
    get<AttemptRow>(
      'SELECT generation,request_key,run_id FROM team_group_attempts WHERE reply_id=? AND attempt=?',
      replyId,
      number,
    );

  function members(roomId: string): MemberRow[] {
    return all<MemberRow>(
      `SELECT m.character_id,json_extract(r.summary,'$.name') AS name FROM team_group_members m
       JOIN team_company_members p ON p.character_id=m.character_id
       LEFT JOIN character_library c ON c.character_id=m.character_id
       LEFT JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
       WHERE m.room_id=? ORDER BY m.ordinal`,
      roomId,
    );
  }

  function eligible(roomId: string, characterId: string): string | null {
    return (
      get<Pick<MemberRow, 'name'>>(
        `SELECT json_extract(r.summary,'$.name') AS name FROM team_group_members m
       JOIN team_company_members p ON p.character_id=m.character_id
       JOIN character_library c ON c.character_id=m.character_id
       JOIN character_revisions r ON r.character_id=c.character_id AND r.revision=c.latest_revision
       WHERE m.room_id=? AND m.character_id=?`,
        roomId,
        characterId,
      )?.name ?? null
    );
  }

  function allocateSequence(roomId: string): number {
    return (
      get<{ next_sequence: number }>(
        'UPDATE team_groups SET next_sequence=next_sequence+1 WHERE room_id=? RETURNING next_sequence',
        roomId,
      )!.next_sequence - 1
    );
  }

  function readPublicLine(roomId: string, id: string): PublicLine | null {
    return get<PublicLine>(
      `SELECT id,sequence,text,speaker,created_at,source_message_id FROM (${publicLines}) WHERE room_id=? AND id=?`,
      roomId,
      id,
    );
  }

  function departments(): TeamGroupDepartment[] {
    if (!available) return [];
    return all<GroupRow>('SELECT * FROM team_groups ORDER BY created_at DESC, room_id DESC').map(
      (row) => {
        const listed = members(row.room_id);
        const latest = get<PublicLine>(
          `SELECT text,created_at FROM (${publicLines}) WHERE room_id=? ORDER BY sequence DESC LIMIT 1`,
          row.room_id,
        );
        return {
          id: row.room_id,
          name: row.name,
          createdAt: row.created_at,
          memberIds: listed.map((member) => member.character_id),
          eligibleMemberIds: listed
            .filter((member) => member.name !== null)
            .map((member) => member.character_id),
          replyMode: replyMode(row),
          replyModeRevision: row.reply_mode_revision,
          lastMessage: latest
            ? { text: latest.text.slice(0, 512), createdAt: latest.created_at }
            : null,
        };
      },
    );
  }

  function readRoom(roomId: string): TeamGroupRoom | null {
    const row = group(roomId);
    if (!row) return null;
    const active = batch(roomId);
    const replies = all<ReplyRow & { text: string | null; live: number }>(
      `SELECT q.*,o.content AS text,coalesce(r.status='running',0) AS live FROM team_group_replies q
       LEFT JOIN messages o ON o.message_id=q.output_message_id
       LEFT JOIN team_group_attempts t ON t.reply_id=q.reply_id AND t.attempt=q.attempt
       LEFT JOIN runs r ON r.run_id=t.run_id WHERE q.room_id=? ORDER BY q.message_id,q.ordinal`,
      roomId,
    );
    const eligibleIds = new Set(
      members(roomId)
        .filter((member) => member.name !== null)
        .map((member) => member.character_id),
    );
    const byMessage = new Map<string, TeamGroupReply[]>();
    const receiptsByReply = new Map<string, NonNullable<TeamGroupReply['scheduleReceipts']>>();
    for (const receipt of all<{ reply_id: string; automation_id: string; title: string }>(
      'SELECT reply_id,automation_id,title FROM team_group_schedule_receipts WHERE room_id=? ORDER BY rowid',
      roomId,
    )) {
      const values = receiptsByReply.get(receipt.reply_id) ?? [];
      values.push({ automationId: receipt.automation_id, title: receipt.title });
      receiptsByReply.set(receipt.reply_id, values);
    }
    const approvals = active?.state === 'running' ? pendingTeamGroupApprovals(db, roomId) : [];
    const replyTools = readTeamGroupReplyTools(db, roomId);
    for (const item of replies) {
      const pendingApprovals = approvals.filter((card) => card.group.replyId === item.reply_id);
      const values = byMessage.get(item.message_id) ?? [];
      const scheduleReceipts = receiptsByReply.get(item.reply_id);
      const toolSummary = replyTools.get(item.reply_id);
      values.push({
        ...(scheduleReceipts ? { scheduleReceipts } : {}),
        ...(pendingApprovals.length ? { pendingApprovals } : {}),
        ...(toolSummary?.facts.length
          ? {
              tools: toolSummary.facts.map(
                ({ tool, title, status, count }) =>
                  ({
                    title: title ?? '',
                    status,
                    count,
                    tool,
                  }) as TeamGroupReplyTool,
              ),
              toolCalls: toolSummary.total,
            }
          : {}),
        id: item.reply_id,
        characterId: item.character_id,
        authorName: item.character_name,
        status: replyStatus(item, active, !!item.live),
        attempt: item.attempt,
        text: item.text,
        publishedSequence: item.published_sequence,
        // 朗读按会话与输出消息在后台取文字；仅已发布的回复暴露引用。
        ...(item.state === 'completed' && item.output_message_id && !item.revoked
          ? { sessionId: item.session_id, messageId: item.output_message_id }
          : {}),
        publishedAt: item.published_at,
        errorCode: item.error_code,
        retryable:
          !item.revoked &&
          eligibleIds.has(item.character_id) &&
          (item.state === 'failed' || item.state === 'interrupted'),
      });
      byMessage.set(item.message_id, values);
    }
    return {
      roomId,
      version: row.version,
      replyMode: replyMode(row),
      replyModeRevision: row.reply_mode_revision,
      batch: active
        ? {
            id: active.message_id,
            generation: active.generation,
            status:
              active.state === 'recovery'
                ? 'paused'
                : active.state === 'running' && active.pending_route
                  ? 'routing'
                  : active.state,
          }
        : null,
      messages: all<MessageRow & { sequence: number; automation_id: string | null }>(
        `SELECT m.message_id,m.text,m.reference_id,m.created_at,m.sequence,s.automation_id
         FROM team_group_messages m LEFT JOIN team_group_schedule_messages s USING(message_id)
         WHERE m.room_id=? ORDER BY m.sequence`,
        roomId,
      ).map((message) => ({
        id: message.message_id,
        sequence: message.sequence,
        ...(message.automation_id
          ? { schedule: { automationId: message.automation_id, title: message.text } }
          : {}),
        text: message.text,
        createdAt: message.created_at,
        replyToId: message.reference_id,
        replies: byMessage.get(message.message_id) ?? [],
      })),
    };
  }

  function roomResult(roomId: string): TeamGroupResult {
    const room = readRoom(roomId);
    return room ? { kind: 'room', room } : groupError('team-group-room-missing');
  }

  function companyMemberIds(): Set<string> {
    return new Set(
      all<{ character_id: string }>('SELECT character_id FROM team_company_members').map(
        (row) => row.character_id,
      ),
    );
  }

  function addMembers(roomId: string, ids: readonly string[]): boolean {
    const insert = db.prepare(
      `INSERT INTO team_group_members(room_id,character_id,ordinal)
       SELECT ?,?,coalesce(max(ordinal)+1,0) FROM team_group_members WHERE room_id=?
       ON CONFLICT(room_id,character_id) DO NOTHING`,
    );
    let added = false;
    for (const id of ids) {
      if (insert.run(roomId, id, roomId).changes) added = true;
    }
    return added;
  }

  function insertDepartment(
    { id, name, createdAt, memberIds }: LegacyTeamGroupDepartment,
    mode: TeamGroupReplyMode = { kind: 'everyone' },
  ) {
    db.prepare('INSERT INTO team_groups(room_id,name,created_at,reply_mode) VALUES(?,?,?,?)').run(
      id,
      name,
      createdAt,
      JSON.stringify(mode),
    );
    addMembers(id, memberIds);
  }

  function initialize(departments: LegacyTeamGroupDepartment[]): boolean {
    if (get('SELECT 1 FROM team_group_import WHERE singleton=1')) return true;
    if (!get('SELECT 1 FROM team_company_roster WHERE singleton=1')) return false;
    const companyMembers = companyMemberIds();
    for (const department of departments) {
      insertDepartment({
        ...department,
        memberIds: department.memberIds.filter((id) => companyMembers.has(id)),
      });
    }
    db.prepare('INSERT INTO team_group_import VALUES(1)').run();
    return true;
  }

  function settleBatch(roomId: string): boolean {
    const settled = db
      .prepare(
        `DELETE FROM team_group_batches WHERE room_id=? AND pending_route IS NULL
       AND NOT EXISTS(
         SELECT 1 FROM team_group_replies q
         LEFT JOIN team_group_attempts t ON t.reply_id=q.reply_id AND t.attempt=q.attempt
         LEFT JOIN runs r ON r.run_id=t.run_id
         WHERE q.message_id=team_group_batches.message_id
           AND (team_group_batches.reply_id IS NULL OR team_group_batches.reply_id=q.reply_id)
           AND (q.state IN ('waiting','claimed','running','unconfirmed') OR r.status='running')
       ) RETURNING message_id`,
      )
      .get(roomId);
    if (!settled) return false;
    settleGroupSchedule(db, roomId, String(settled.message_id), Date.now());
    return true;
  }

  function revokeMember(roomId: string, characterId: string) {
    db.prepare(
      `UPDATE team_group_replies SET revoked=1,
       state=CASE WHEN state IN ('waiting','claimed','running','unconfirmed') THEN 'cancelled' ELSE state END
       WHERE room_id=? AND character_id=? AND state<>'completed'`,
    ).run(roomId, characterId);
    const active = batch(roomId);
    if (active?.pending_route) {
      const pending = JSON.parse(active.pending_route) as PendingRoute;
      const candidateIds = pending.candidateIds.filter((id) => id !== characterId);
      if (candidateIds.length !== pending.candidateIds.length) {
        db.prepare('UPDATE team_group_batches SET pending_route=? WHERE room_id=?').run(
          candidateIds.length ? JSON.stringify({ ...pending, candidateIds }) : null,
          roomId,
        );
      }
    }
    settleBatch(roomId);
    touch(roomId);
  }

  function groupRun(runId: string): TeamGroupRun | null {
    if (!available) return null;
    return get<TeamGroupRun>(
      `SELECT q.room_id AS roomId,q.reply_id AS replyId,q.message_id AS batchId,q.session_id AS sessionId,
       t.attempt,t.generation FROM team_group_attempts t JOIN team_group_replies q USING(reply_id) WHERE t.run_id=?`,
      runId,
    );
  }

  function liveRevokedRuns(roomId?: string): string[] {
    if (!available) return [];
    return all<{ run_id: string }>(
      `SELECT r.run_id FROM team_group_replies q JOIN team_group_attempts t
       ON t.reply_id=q.reply_id AND t.attempt=q.attempt JOIN runs r ON r.run_id=t.run_id
       WHERE r.status='running' AND q.state='cancelled'${roomId ? ' AND q.room_id=?' : ''}`,
      ...(roomId ? [roomId] : []),
    ).map(({ run_id }) => run_id);
  }

  function activeAttempt(ref: TeamGroupRunRef) {
    if (!available) return null;
    const candidate = reply(ref.replyId);
    if (
      !candidate ||
      candidate.revoked ||
      candidate.attempt !== ref.attempt ||
      (candidate.state !== 'claimed' && candidate.state !== 'running')
    )
      return null;
    const active = batch(candidate.room_id);
    const admission = attempt(ref.replyId, ref.attempt);
    if (
      !active ||
      active.state !== 'running' ||
      active.message_id !== candidate.message_id ||
      (active.reply_id && active.reply_id !== candidate.reply_id) ||
      active.generation !== ref.generation ||
      admission?.generation !== ref.generation
    )
      return null;
    const name = eligible(candidate.room_id, candidate.character_id);
    return name === null ? null : { candidate, active, admission, name };
  }

  function send(
    input: Extract<TeamGroupRequest, { op: 'send' }>,
    current: GroupRow,
    onlyExisting?: true,
  ): TeamGroupResult {
    const payload = JSON.stringify(input);
    const existing = get<{ request_payload: string }>(
      'SELECT request_payload FROM team_group_messages WHERE room_id=? AND request_key=?',
      input.roomId,
      input.requestKey,
    );
    if (existing)
      return existing.request_payload === payload
        ? roomResult(input.roomId)
        : groupError('team-group-request-conflict');
    const audience = input.audience;
    if (onlyExisting && audience.kind !== 'none' && audience.kind !== 'default')
      return groupError('conversation-storage-failed');
    const active = batch(input.roomId);
    if (input.guidanceTarget) {
      if (
        !active ||
        active.message_id !== input.guidanceTarget.batchId ||
        active.generation !== input.guidanceTarget.generation ||
        active.state === 'stopping' ||
        active.state === 'unconfirmed'
      )
        return groupError('team-group-guidance-target-changed');
      if (audience.kind !== 'none' || input.replyToId) return groupError('team-group-busy');
    } else if (active) {
      return groupError('team-group-busy');
    }
    if (Buffer.byteLength(input.text, 'utf8') > 1_048_576)
      return groupError('team-group-input-too-large');
    if (input.replyToId && !readPublicLine(input.roomId, input.replyToId))
      return groupError('team-group-reference-invalid');
    const named = members(input.roomId).filter((member) => member.name !== null);
    const eligibleIds = named.map((member) => member.character_id);
    const mode = replyMode(current);
    if (audience.kind === 'default' && audience.expectedRevision !== current.reply_mode_revision)
      return groupError('team-group-reply-mode-changed');
    const expected =
      audience.kind === 'members'
        ? audience.memberIds
        : audience.kind === 'none'
          ? []
          : audience.expectedMemberIds;
    const targets =
      audience.kind === 'everyone'
        ? eligibleIds
        : audience.kind === 'default'
          ? teamGroupDefaultMemberIds(mode, eligibleIds)
          : [...new Set(expected)];
    if (onlyExisting && targets.length) return groupError('conversation-storage-failed');
    const names = new Map(named.map((member) => [member.character_id, member.name!]));
    if (
      (audience.kind === 'everyone' && !targets.length) ||
      ((audience.kind === 'everyone' || audience.kind === 'default') &&
        (targets.length !== expected.length ||
          targets.some((id, index) => id !== expected[index]))) ||
      targets.some((id) => !names.has(id))
    ) {
      return groupError('team-group-members-changed');
    }
    const messageId = randomUUID();
    db.prepare('INSERT INTO team_group_messages VALUES(?,?,?,?,?,?,?,?)').run(
      messageId,
      input.roomId,
      input.requestKey,
      payload,
      input.text,
      input.replyToId ?? null,
      allocateSequence(input.roomId),
      Date.now(),
    );
    if (audience.kind === 'default' && mode.kind === 'auto' && targets.length > 1) {
      beginBatch(input.roomId, messageId, null, {
        candidateIds: targets,
        ...(mode.fallbackMemberId && targets.includes(mode.fallbackMemberId)
          ? { fallbackMemberId: mode.fallbackMemberId }
          : {}),
      });
    } else if (targets.length) {
      writeReplies(input.roomId, messageId, targets, names);
      beginBatch(input.roomId, messageId, null);
    }
    touch(input.roomId);
    return roomResult(input.roomId);
  }

  function writeReplies(
    roomId: string,
    messageId: string,
    targets: readonly string[],
    names: ReadonlyMap<string, string>,
  ) {
    const insert = db.prepare(
      `INSERT INTO team_group_replies(reply_id,room_id,message_id,character_id,character_name,ordinal,session_id,state)
       VALUES(?,?,?,?,?,?,?,'waiting')`,
    );
    for (const [ordinal, characterId] of targets.entries()) {
      const replyId = randomUUID();
      insert.run(
        replyId,
        roomId,
        messageId,
        characterId,
        names.get(characterId)!,
        ordinal,
        teamGroupSessionPrefix + replyId,
      );
    }
  }

  function beginBatch(
    roomId: string,
    messageId: string,
    replyId: string | null,
    pending?: PendingRoute,
  ) {
    db.prepare(
      `INSERT INTO team_group_batches(room_id,message_id,reply_id,generation,state,pending_route)
       VALUES(?,?,?,?,'running',?)`,
    ).run(
      roomId,
      messageId,
      replyId,
      group(roomId)!.version + 1,
      pending ? JSON.stringify(pending) : null,
    );
  }

  function routingCandidates(roomId: string, pending: PendingRoute) {
    const names = new Map(members(roomId).map((member) => [member.character_id, member.name]));
    return pending.candidateIds.flatMap((id) => {
      const name = names.get(id);
      return name ? [{ id, name }] : [];
    });
  }

  function readRouting(roomId: string): TeamGroupRouting | null {
    const active = batch(roomId);
    if (active?.state !== 'running' || !active.pending_route) return null;
    const pending = JSON.parse(active.pending_route) as PendingRoute;
    const source = get<MessageRow & { sequence: number }>(
      'SELECT * FROM team_group_messages WHERE room_id=? AND message_id=?',
      roomId,
      active.message_id,
    )!;
    const context = all<PublicLine>(
      `SELECT speaker, substr(text,1,2000) AS text FROM (${publicLines})
       WHERE room_id=? AND sequence<? ORDER BY sequence DESC LIMIT 8`,
      roomId,
      source.sequence,
    ).reverse();
    const candidates = routingCandidates(roomId, pending);
    const fallbackMemberId =
      candidates.find(({ id }) => id === pending.fallbackMemberId)?.id ?? candidates[0]?.id;
    return {
      roomId,
      batchId: active.message_id,
      generation: active.generation,
      candidates,
      ...(fallbackMemberId === undefined ? {} : { fallbackMemberId }),
      content: source.text,
      context: context.map(contextLine),
      fallbackOnly: pending.fallbackOnly === true || pending.attempted === true,
    };
  }

  function claimRouting({ roomId, batchId, generation }: TeamGroupRoutingRef): boolean {
    return Boolean(
      db
        .prepare(
          `UPDATE team_group_batches SET pending_route=json_set(pending_route,'$.attempted',json('true'))
           WHERE room_id=? AND message_id=? AND generation=? AND state='running'
             AND pending_route IS NOT NULL
             AND coalesce(json_extract(pending_route,'$.fallbackOnly'),0)=0
             AND coalesce(json_extract(pending_route,'$.attempted'),0)=0`,
        )
        .run(roomId, batchId, generation).changes,
    );
  }

  function resolveRouting(input: {
    roomId: string;
    batchId: string;
    generation: number;
    choice: TeamGroupRoutingChoice;
  }): boolean {
    const { roomId, batchId, generation, choice } = input;
    const active = batch(roomId);
    if (
      active?.state !== 'running' ||
      !active.pending_route ||
      active.message_id !== batchId ||
      active.generation !== generation
    )
      return false;
    const pending = JSON.parse(active.pending_route) as PendingRoute;
    const names = new Map(routingCandidates(roomId, pending).map(({ id, name }) => [id, name]));
    const fallback =
      (pending.fallbackMemberId && names.has(pending.fallbackMemberId)
        ? pending.fallbackMemberId
        : names.keys().next().value) ?? null;
    let ids = fallback ? [fallback] : [];
    if (!pending.fallbackOnly) {
      if (choice.kind === 'everyone') ids = [...names.keys()];
      if (choice.kind === 'member' && names.has(choice.memberId)) ids = [choice.memberId];
    }
    writeReplies(roomId, batchId, ids, names);
    db.prepare('UPDATE team_group_batches SET pending_route=NULL WHERE room_id=?').run(roomId);
    settleBatch(roomId);
    touch(roomId);
    return true;
  }

  function control(
    input: Extract<TeamGroupRequest, { op: 'stop' | 'continue' | 'cancelRemaining' }>,
    onlyExisting?: true,
  ): 'stopped' | 'paused' | undefined {
    const active = batch(input.roomId);
    if (!active || active.message_id !== input.batchId || active.generation !== input.generation)
      return;
    if (input.op === 'continue') {
      if (active.state === 'recovery') {
        if (onlyExisting) return 'paused';
        db.prepare(
          "UPDATE team_group_batches SET state='running',generation=? WHERE room_id=?",
        ).run(group(input.roomId)!.version + 1, input.roomId);
        touch(input.roomId);
      }
      return;
    }
    if (active.state !== (input.op === 'stop' ? 'running' : 'recovery')) return;
    db.prepare(
      "UPDATE team_group_batches SET state='stopping',pending_route=NULL WHERE room_id=?",
    ).run(input.roomId);
    db.prepare(
      `UPDATE team_group_replies SET state='cancelled' WHERE message_id=?
       AND (? IS NULL OR reply_id=?) AND state IN ('waiting','claimed','running')`,
    ).run(active.message_id, active.reply_id, active.reply_id);
    settleBatch(input.roomId);
    touch(input.roomId);
    if (input.op === 'stop') return 'stopped';
  }

  function startWaitingSchedule(roomId: string): BatchRow | null {
    const pending = pendingGroupSchedule(db, roomId);
    if (!pending) return null;
    const named = members(roomId).filter((member) => member.name !== null);
    const names = new Map(named.map((member) => [member.character_id, member.name!]));
    const targets =
      pending.audience.kind === 'everyone' ? [...names.keys()] : pending.audience.memberIds;
    if (
      !names.has(pending.ownerCharacterId) ||
      !targets.length ||
      targets.some((id) => !names.has(id))
    ) {
      suspendUnavailableGroupSchedules(db, Date.now());
      return null;
    }
    const messageId = randomUUID();
    const now = Date.now();
    db.prepare('INSERT INTO team_group_messages VALUES(?,?,?,?,?,NULL,?,?)').run(
      messageId,
      roomId,
      pending.runId,
      JSON.stringify({ scheduleRunId: pending.runId }),
      pending.title,
      allocateSequence(roomId),
      now,
    );
    admitGroupSchedule(db, pending, roomId, messageId, now);
    writeReplies(roomId, messageId, targets, names);
    beginBatch(roomId, messageId, null);
    touch(roomId);
    return batch(roomId);
  }

  function claim(roomId: string): TeamGroupClaim | null {
    const active = batch(roomId) ?? startWaitingSchedule(roomId);
    if (!active || active.state !== 'running') return null;
    const candidate = get<ReplyRow>(
      `SELECT q.* FROM team_group_replies q WHERE q.message_id=? AND (? IS NULL OR q.reply_id=?)
       AND q.state='waiting' AND q.revoked=0
       AND NOT EXISTS(
         SELECT 1 FROM team_group_replies other
         LEFT JOIN team_group_attempts t ON t.reply_id=other.reply_id AND t.attempt=other.attempt
         LEFT JOIN runs r ON r.run_id=t.run_id
         WHERE other.message_id=q.message_id AND (other.state IN ('claimed','running','unconfirmed') OR r.status='running')
       ) ORDER BY ordinal LIMIT 1`,
      active.message_id,
      active.reply_id,
      active.reply_id,
    );
    if (!candidate) return null;
    const source = get<MessageRow & { sequence: number }>(
      'SELECT * FROM team_group_messages WHERE message_id=?',
      candidate.message_id,
    )!;
    const number = candidate.attempt + 1;
    const requestKey = randomUUID();
    const earlierTools: TeamGroupToolSummary =
      candidate.context_through === null
        ? readTeamGroupToolSummary(db, roomId, source.message_id, candidate.ordinal, 'earlier')
        : candidate.tool_snapshot
          ? JSON.parse(candidate.tool_snapshot)
          : { facts: [], omitted: 0 };
    const previousAttemptTools = active.reply_id
      ? readTeamGroupToolSummary(db, roomId, source.message_id, candidate.ordinal, 'own')
      : undefined;
    const boundary =
      candidate.context_through ??
      get<{ next_sequence: number }>(
        'SELECT next_sequence FROM team_groups WHERE room_id=?',
        roomId,
      )!.next_sequence - 1;
    db.prepare(
      "UPDATE team_group_replies SET state='claimed',attempt=?,context_through=?,tool_snapshot=?,error_code=NULL WHERE reply_id=?",
    ).run(number, boundary, JSON.stringify(earlierTools), candidate.reply_id);
    db.prepare(
      'INSERT INTO team_group_attempts(reply_id,attempt,generation,request_key) VALUES(?,?,?,?)',
    ).run(candidate.reply_id, number, active.generation, requestKey);
    touch(roomId);
    const contextRows = all<PublicLine>(
      `WITH candidate_lines AS (
         SELECT id,sequence,text,speaker,created_at,source_message_id,sequence AS sort_seq,coalesce(ordinal,-1) AS sort_ord,0 AS reply_failed
         FROM (${publicLines})
         WHERE room_id=? AND (sequence<? OR (source_message_id=? AND ordinal<? AND sequence<=?))
           AND (? IS NULL OR id<>?)
         UNION ALL
         SELECT q.reply_id AS id,m.sequence AS sequence,'' AS text,q.character_name AS speaker,m.created_at,
           q.message_id AS source_message_id,m.sequence AS sort_seq,q.ordinal AS sort_ord,1 AS reply_failed
         FROM team_group_replies q JOIN team_group_messages m ON m.room_id=q.room_id AND m.message_id=q.message_id
         WHERE q.room_id=? AND m.sequence<? AND q.state IN ('failed','interrupted') AND q.revoked=0
           AND EXISTS (SELECT 1 FROM team_group_members mem WHERE mem.room_id=q.room_id AND mem.character_id=q.character_id)
           AND EXISTS (
             SELECT 1 FROM team_group_attempts a JOIN tool_executions e ON e.run_id=a.run_id
             WHERE a.reply_id=q.reply_id AND e.started_at IS NOT NULL
               AND e.status IN ('succeeded','failed','cancelled','unknown') AND e.name<>'GroupSchedule'
           )
       )
       SELECT id,sequence,text,speaker,created_at,source_message_id,reply_failed FROM (
         SELECT *,sum(length(CAST(text AS BLOB))) OVER (ORDER BY sort_seq DESC,sort_ord DESC) AS total_bytes FROM (
           SELECT * FROM candidate_lines ORDER BY sort_seq DESC,sort_ord DESC LIMIT 64
         )
       ) WHERE total_bytes<=256000 ORDER BY sort_seq DESC,sort_ord DESC`,
      roomId,
      source.sequence,
      source.message_id,
      candidate.ordinal,
      boundary,
      source.reference_id,
      source.reference_id,
      roomId,
      source.sequence,
    ).reverse();
    const guidance = all<{ text: string }>(
      `SELECT m.text FROM team_group_messages m
       LEFT JOIN team_group_schedule_messages s ON s.message_id=m.message_id
       WHERE m.room_id=? AND s.message_id IS NULL AND m.sequence>? AND m.sequence<=?
       ORDER BY m.sequence`,
      roomId,
      source.sequence,
      boundary,
    ).map(({ text }) => text);
    const reference = source.reference_id ? readPublicLine(roomId, source.reference_id) : null;
    const toolReplyIds = contextRows
      .filter(
        (row) => row.id && row.source_message_id && row.source_message_id !== source.message_id,
      )
      .map((row) => row.id!);
    if (reference?.id && reference.source_message_id) toolReplyIds.push(reference.id);
    const replyTools = readTeamGroupReplyTools(db, roomId, toolReplyIds);
    const toContextTools = (
      facts: TeamGroupToolFact[] | undefined,
    ): TeamGroupContextTool[] | undefined =>
      facts?.length
        ? facts.map(({ tool, title, status, count }) => ({
            tool,
            ...(title ? { title } : {}),
            status,
            count,
          }))
        : undefined;
    const context = contextRows.flatMap((row): TeamGroupContextLine[] => {
      const tools =
        row.id && row.source_message_id && row.source_message_id !== source.message_id
          ? toContextTools(replyTools.get(row.id)?.facts)
          : undefined;
      if (row.reply_failed && !tools?.length) return [];
      return [
        {
          ...contextLine(row),
          ...(row.reply_failed ? { replyFailed: true as const } : {}),
          ...(tools ? { tools } : {}),
        },
      ];
    });
    const referenceTools =
      reference?.id && reference.source_message_id
        ? toContextTools(replyTools.get(reference.id)?.facts)
        : undefined;
    const scheduled = get<{ prompt: string }>(
      'SELECT prompt FROM team_group_schedule_messages WHERE message_id=?',
      source.message_id,
    );
    return {
      roomId,
      replyId: candidate.reply_id,
      batchId: active.message_id,
      attempt: number,
      generation: active.generation,
      sessionId: candidate.session_id,
      requestKey,
      characterId: candidate.character_id,
      content: scheduled?.prompt ?? source.text,
      guidance,
      ...(active.reply_id ? { textOnlyRetry: true as const } : {}),
      ...(earlierTools.facts.length ? { earlierTools } : {}),
      ...(previousAttemptTools?.facts.length ? { previousAttemptTools } : {}),
      ...(scheduled || active.reply_id
        ? {}
        : {
            pluginToolsAllowed: true as const,
            scheduleAnchorAt: source.created_at,
            scheduleMembers: members(roomId).flatMap((member) =>
              member.name === null ? [] : [{ id: member.character_id, name: member.name }],
            ),
          }),
      context,
      ...(reference
        ? {
            reference: {
              ...contextLine(reference),
              ...(referenceTools ? { tools: referenceTools } : {}),
            },
          }
        : {}),
    };
  }

  function contextLine(line: PublicLine) {
    return { ...(line.speaker !== null ? { speaker: line.speaker } : {}), text: line.text };
  }

  function finishBound(input: TerminalRun) {
    const provenance = groupRun(input.runId);
    if (!provenance) return;
    const current = reply(provenance.replyId)!;
    const active = batch(current.room_id);
    if (
      active &&
      active.message_id === current.message_id &&
      active.generation === provenance.generation &&
      current.attempt === provenance.attempt &&
      (current.state === 'running' || current.state === 'unconfirmed') &&
      !current.revoked &&
      eligible(current.room_id, current.character_id) !== null
    ) {
      if (input.status === 'completed' && input.text.trim()) {
        db.prepare(
          `UPDATE team_group_replies SET state='completed',output_message_id=?,published_sequence=?,published_at=?
           WHERE reply_id=?`,
        ).run(
          input.outputMessageId,
          allocateSequence(current.room_id),
          input.finishedAt,
          current.reply_id,
        );
      } else {
        // 主动停止先撤销群回复，仍有发布资格的内核取消来自退出等中断。
        const state =
          input.status === 'completed'
            ? 'failed'
            : input.status === 'cancelled'
              ? 'interrupted'
              : input.status;
        db.prepare('UPDATE team_group_replies SET state=?,error_code=? WHERE reply_id=?').run(
          state,
          input.errorCode ?? (input.status === 'completed' ? 'team-group-no-reply' : null),
          current.reply_id,
        );
      }
    }
    settleBatch(current.room_id);
    touch(current.room_id);
  }

  function roomsForCharacter(characterId: string): string[] {
    if (!available) return [];
    return all<{ room_id: string }>(
      'SELECT room_id FROM team_group_members WHERE character_id=?',
      characterId,
    ).map(({ room_id }) => room_id);
  }

  const store: SyncTeamGroupStore = {
    teamGroupCommand(value, onlyExisting) {
      const input = teamGroupRequestSchema.parse(value);
      const changedRoomIds: string[] = [];
      const cancelRunIds: string[] = [];
      function immediate(result: TeamGroupResult) {
        return { result, changedRoomIds, cancelRunIds };
      }
      if (!available) return immediate(groupError('team-group-not-initialized'));
      if (input.op === 'list')
        return immediate({ kind: 'departments', departments: departments() });
      if (input.op === 'open') return immediate(roomResult(input.roomId));
      const result = transaction((): TeamGroupResult => {
        if (input.op === 'initialize')
          return initialize(input.departments)
            ? { kind: 'departments', departments: departments() }
            : groupError('team-group-company-unavailable');
        if (!get('SELECT 1 FROM team_group_import WHERE singleton=1'))
          return groupError('team-group-not-initialized');
        if (input.op === 'create') {
          const ids = [...new Set(input.memberIds)];
          const company = companyMemberIds();
          if (ids.length < 2 || ids.some((id) => !company.has(id)))
            return groupError('team-group-members-changed');
          const roomId = 'room:' + randomUUID();
          insertDepartment(
            { id: roomId, name: input.name, memberIds: ids, createdAt: Date.now() },
            { kind: 'everyone' },
          );
          changedRoomIds.push(roomId);
          return { kind: 'departments', departments: departments(), createdRoomId: roomId };
        }
        const before = group(input.roomId);
        if (!before) return groupError('team-group-room-missing');
        const { roomId } = input;
        let receipt: TeamGroupResult;
        switch (input.op) {
          case 'rename':
            if (before.name !== input.name) {
              db.prepare('UPDATE team_groups SET name=? WHERE room_id=?').run(input.name, roomId);
              touch(roomId);
            }
            receipt = { kind: 'departments', departments: departments() };
            break;
          case 'setReplyMode': {
            if (input.expectedRevision !== before.reply_mode_revision)
              return groupError('team-group-reply-mode-changed');
            const mode = input.replyMode;
            const selection =
              mode.kind === 'member'
                ? mode.memberId
                : mode.kind === 'auto'
                  ? mode.fallbackMemberId
                  : undefined;
            if (selection !== undefined && eligible(roomId, selection) === null)
              return groupError('team-group-members-changed');
            const encoded = JSON.stringify(mode);
            if (encoded !== before.reply_mode) {
              db.prepare(
                'UPDATE team_groups SET reply_mode=?,reply_mode_revision=reply_mode_revision+1 WHERE room_id=?',
              ).run(encoded, roomId);
              touch(roomId);
            }
            receipt = { kind: 'departments', departments: departments() };
            break;
          }
          case 'addMembers': {
            const company = companyMemberIds();
            if (input.memberIds.some((id) => !company.has(id)))
              return groupError('team-group-members-changed');
            if (addMembers(roomId, input.memberIds)) touch(roomId);
            receipt = { kind: 'departments', departments: departments() };
            break;
          }
          case 'removeMember':
            if (
              db
                .prepare('DELETE FROM team_group_members WHERE room_id=? AND character_id=?')
                .run(roomId, input.memberId).changes
            ) {
              revokeMember(roomId, input.memberId);
              suspendUnavailableGroupSchedules(db, Date.now());
              cancelRunIds.push(...liveRevokedRuns(roomId));
            }
            receipt = { kind: 'departments', departments: departments() };
            break;
          case 'send':
            receipt = send(input, before, onlyExisting);
            break;
          case 'retry': {
            const candidate = reply(input.replyId);
            if (
              candidate?.room_id === roomId &&
              candidate.attempt === input.attempt &&
              (candidate.state === 'failed' || candidate.state === 'interrupted') &&
              !candidate.revoked &&
              eligible(roomId, candidate.character_id) !== null
            ) {
              if (onlyExisting) return groupError('conversation-storage-failed');
              if (batch(roomId)) return groupError('team-group-busy');
              beginBatch(roomId, candidate.message_id, candidate.reply_id);
              db.prepare(
                "UPDATE team_group_replies SET state='waiting',error_code=NULL WHERE reply_id=?",
              ).run(candidate.reply_id);
              touch(roomId);
            }
            receipt = roomResult(roomId);
            break;
          }
          case 'stop':
          case 'continue':
          case 'cancelRemaining': {
            const action = control(input, onlyExisting);
            if (action === 'paused') return groupError('conversation-storage-failed');
            if (action === 'stopped') cancelRunIds.push(...liveRevokedRuns(roomId));
            receipt = roomResult(roomId);
            break;
          }
        }
        if (before.version !== group(roomId)!.version) changedRoomIds.push(roomId);
        return receipt;
      });
      return { result, cancelRunIds, changedRoomIds };
    },

    readTeamGroupRouting(roomId) {
      return available ? readRouting(roomId) : null;
    },
    claimTeamGroupRouting(input) {
      return available ? transaction(() => claimRouting(input)) : false;
    },
    resolveTeamGroupRouting(input) {
      return available ? transaction(() => resolveRouting(input)) : false;
    },
    claimTeamGroupReply(roomId) {
      return available ? transaction(() => claim(roomId)) : null;
    },

    failTeamGroupReply({ errorCode, ...ref }) {
      return (
        available &&
        transaction(() => {
          const current = activeAttempt(ref);
          if (!current || current.admission.run_id) return false;
          db.prepare(
            "UPDATE team_group_replies SET state='failed',error_code=? WHERE reply_id=?",
          ).run(errorCode, ref.replyId);
          settleBatch(current.candidate.room_id);
          touch(current.candidate.room_id);
          return true;
        })
      );
    },

    canStartTeamGroupReply(ref) {
      return Boolean(activeAttempt(ref));
    },

    recoverTeamGroupReplies() {
      if (!available) return;
      transaction(() => {
        const active = all<BatchRow>('SELECT * FROM team_group_batches');
        for (const row of active) {
          const terminal = all<{
            run_id: string;
            status: TerminalRun['status'];
            error_code: string | null;
            output_message_id: string;
            content: string;
            finished_at: number;
          }>(
            `SELECT r.run_id,r.status,r.error_code,r.output_message_id,o.content,r.finished_at FROM team_group_replies q
             JOIN team_group_attempts t ON t.reply_id=q.reply_id AND t.attempt=q.attempt JOIN runs r ON r.run_id=t.run_id
             JOIN messages o ON o.message_id=r.output_message_id
             WHERE q.message_id=? AND t.generation=? AND r.status<>'running'
             AND q.state IN ('running','unconfirmed','cancelled')`,
            row.message_id,
            row.generation,
          );
          for (const run of terminal)
            finishBound({
              runId: run.run_id,
              status: run.status,
              errorCode: run.error_code,
              outputMessageId: run.output_message_id,
              text: run.content,
              finishedAt: run.finished_at,
            });
          if (!batch(row.room_id)) continue;
          db.prepare(
            "UPDATE team_group_replies SET state='waiting' WHERE message_id=? AND state='claimed'",
          ).run(row.message_id);
          if (!settleBatch(row.room_id)) {
            db.prepare(
              `UPDATE team_group_batches SET state='recovery',
               pending_route=CASE WHEN pending_route IS NULL THEN NULL
                 ELSE json_set(pending_route,'$.fallbackOnly',json('true')) END WHERE room_id=?`,
            ).run(row.room_id);
          }
          touch(row.room_id);
        }
      });
    },

    teamGroupRun: groupRun,
    isTeamGroupSession(sessionId) {
      return (
        isTeamGroupSessionId(sessionId) &&
        available &&
        Boolean(get('SELECT 1 FROM team_group_replies WHERE session_id=?', sessionId))
      );
    },

    markTeamGroupRunUnconfirmed(runId) {
      return (
        available &&
        transaction(() => {
          const association = groupRun(runId);
          if (!association) return false;
          const current = reply(association.replyId)!;
          const active = batch(association.roomId);
          if (
            !active ||
            active.message_id !== association.batchId ||
            active.generation !== association.generation ||
            current.attempt !== association.attempt
          )
            return false;
          db.prepare("UPDATE team_group_batches SET state='unconfirmed' WHERE room_id=?").run(
            association.roomId,
          );
          if (current.state === 'running') {
            db.prepare("UPDATE team_group_replies SET state='unconfirmed' WHERE reply_id=?").run(
              current.reply_id,
            );
          }
          touch(association.roomId);
          return true;
        })
      );
    },

    listRevokedTeamGroupRuns: () => liveRevokedRuns(),
    listTeamGroupRoomsForCharacter: roomsForCharacter,
  };

  return {
    store,
    checkRun(input: RunAdmission, previousRunId?: string) {
      const ref = input.teamGroupReply;
      if (!ref && !isTeamGroupSessionId(input.sessionId)) return;
      if (previousRunId && ref) {
        const existing = groupRun(previousRunId);
        if (
          existing?.replyId === ref.replyId &&
          existing.attempt === ref.attempt &&
          existing.generation === ref.generation
        )
          return;
      }
      const current = ref && activeAttempt(ref);
      if (
        !ref ||
        !current ||
        current.admission.run_id ||
        current.candidate.state !== 'claimed' ||
        current.candidate.session_id !== input.sessionId ||
        current.candidate.character_id !== input.characterId ||
        current.admission.request_key !== input.requestKey ||
        get<MessageRow>(
          `SELECT coalesce(s.prompt,m.text) AS text FROM team_group_messages m
           LEFT JOIN team_group_schedule_messages s USING(message_id) WHERE m.message_id=?`,
          current.candidate.message_id,
        )?.text !== input.content
      )
        fail('team-group-admission', '部门群回复已失效');
    },
    bindRun(input: RunAdmission) {
      const ref = input.teamGroupReply;
      if (!ref) return;
      const current = activeAttempt(ref)!;
      db.prepare('UPDATE team_group_attempts SET run_id=? WHERE reply_id=? AND attempt=?').run(
        input.runId,
        ref.replyId,
        ref.attempt,
      );
      db.prepare(
        "UPDATE team_group_replies SET state='running',character_name=? WHERE reply_id=?",
      ).run(current.name, ref.replyId);
      touch(current.candidate.room_id);
    },
    finishRun: finishBound,
    revokeCharacter(characterId: string) {
      for (const roomId of roomsForCharacter(characterId)) revokeMember(roomId, characterId);
    },
    refreshCharacter(characterId: string) {
      for (const roomId of roomsForCharacter(characterId)) touch(roomId);
    },
  };
}
