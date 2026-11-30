import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ConversationCommandStore } from '../../application/ports/conversation-command-store.ts';
import type { SessionSummary } from '../../application/ports/conversation-store.ts';
import type { BeginRun } from '../../harness/ports/run-store.ts';
import {
  submitConversationCommandSchema,
  type ConversationCommandReceipt,
} from '../../shared/contracts/conversation-commands.ts';
import { createConversationBranchRepositories } from './conversation-branches.ts';
import { createSideChatRepositories } from './side-chats.ts';
import {
  conversationCommandsAvailable,
  modelMessagePredicate,
} from './conversation-command-messages.ts';
import { fail } from './errors.ts';
import { pluginPromptDisplayText } from '../../shared/plugin-prompt.ts';

type SyncStore = {
  [K in keyof ConversationCommandStore]: (
    ...args: Parameters<ConversationCommandStore[K]>
  ) => Awaited<ReturnType<ConversationCommandStore[K]>>;
};
const id = z.string().min(1).max(128);
const attemptInput = z.object({ requestKey: id, attempt: z.number().int().positive() });
const terminal = new Set(['failed', 'cancelled', 'interrupted']);
type CommandAdmission = Pick<
  BeginRun,
  'sessionId' | 'runId' | 'requestKey' | 'inputMessageId' | 'outputMessageId' | 'content'
> & {
  conversationCommand?: { requestKey: string; attempt: number } | undefined;
  inputContext?: unknown;
};
const runKey = (key: string, attempt: number) =>
  `conversation-command:${createHash('sha256').update(`${key}:${attempt}`).digest('hex')}`;

function read(db: DatabaseSync, requestKey: string): ConversationCommandReceipt | null {
  if (!conversationCommandsAvailable(db)) return null;
  const r = db
    .prepare(
      `SELECT c.*,a.run_request_key FROM conversation_commands c JOIN conversation_command_attempts a ON a.request_key=c.request_key AND a.attempt=c.attempt WHERE c.request_key=?`,
    )
    .get(id.parse(requestKey));
  if (!r) return null;
  return {
    requestKey: String(r.request_key),
    sourceSessionId: String(r.source_session_id),
    command: r.command as ConversationCommandReceipt['command'],
    content: String(r.content),
    ...(r.reasoning_level == null ? {} : { reasoningLevel: String(r.reasoning_level) }),
    anchorMessageId: r.anchor_message_id == null ? null : String(r.anchor_message_id),
    anchorExcerpt:
      r.anchor_message_id == null
        ? null
        : String(
            db
              .prepare('SELECT substr(content,1,240) AS excerpt FROM messages WHERE message_id=?')
              .get(r.anchor_message_id)?.excerpt ?? '',
          ),
    throughSequence: r.through_sequence == null ? null : Number(r.through_sequence),
    targetSessionId: String(r.target_session_id),
    targetCreated: Boolean(
      db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(String(r.target_session_id)),
    ),
    targetRunId: r.target_run_id == null ? null : String(r.target_run_id),
    attempt: Number(r.attempt),
    runRequestKey: String(r.run_request_key),
    stage: r.stage as ConversationCommandReceipt['stage'],
    cancelRequestedAt: r.cancel_requested_at == null ? null : Number(r.cancel_requested_at),
    cancelReason: r.cancel_reason == null ? null : String(r.cancel_reason),
    bodyDispatched: Boolean(r.body_dispatched),
    compactionThroughSequence:
      r.compaction_through_sequence == null ? null : Number(r.compaction_through_sequence),
    compactionCompleted: Boolean(r.compaction_completed),
    result: r.result == null ? null : String(r.result),
    errorCode: r.error_code == null ? null : String(r.error_code),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}
function required(db: DatabaseSync, key: string) {
  return read(db, key) ?? fail('conversation-command-missing', '会话命令不存在');
}
function current(db: DatabaseSync, input: { requestKey: string; attempt: number }) {
  const c = required(db, input.requestKey);
  if (c.attempt !== input.attempt) fail('conversation-command-attempt-conflict', '命令尝试已变化');
  return c;
}
function active(c: ConversationCommandReceipt) {
  if (c.cancelRequestedAt != null || terminal.has(c.stage))
    fail('conversation-command-cancelled', '命令已停止');
}

/** Called before creating a run, inside its admission transaction. */
export function assertConversationCommandAdmission(
  db: DatabaseSync,
  input: CommandAdmission,
): void {
  if (!input.conversationCommand) return;
  const c = current(db, input.conversationCommand);
  active(c);
  if (
    c.stage !== 'target-prepared' ||
    c.targetSessionId !== input.sessionId ||
    c.runRequestKey !== input.requestKey ||
    c.content !== input.content ||
    c.targetRunId ||
    c.bodyDispatched ||
    input.inputContext ||
    (c.command !== 'compact' && !c.content)
  )
    fail('conversation-command-admission-conflict', '命令与运行准入不匹配');
}

/** The run, both message identities, reference and receipt are committed together. */
export function bindConversationCommandRun(db: DatabaseSync, input: CommandAdmission): void {
  if (!input.conversationCommand) return;
  const c = current(db, input.conversationCommand);
  const dispatched = c.command !== 'compact';
  db.prepare(
    'UPDATE conversation_command_attempts SET run_id=? WHERE request_key=? AND attempt=? AND run_id IS NULL',
  ).run(input.runId, c.requestKey, c.attempt);
  db.prepare(
    "UPDATE conversation_commands SET target_run_id=?,stage='run-bound',body_dispatched=?,updated_at=? WHERE request_key=?",
  ).run(input.runId, Number(dispatched), Date.now(), c.requestKey);
  const insert = db.prepare(
    'INSERT INTO conversation_command_messages(message_id,request_key,command,model_visible) VALUES(?,?,?,?)',
  );
  for (const messageId of [input.inputMessageId, input.outputMessageId])
    insert.run(messageId, c.requestKey, c.command, Number(dispatched));
  if (c.command === 'side-chat')
    db.prepare(
      'INSERT INTO side_chat_turns(run_id,side_session_id,parent_session_id,focus_message_id,through_sequence,created_at) VALUES(?,?,?,?,?,?)',
    ).run(
      input.runId,
      input.sessionId,
      c.sourceSessionId,
      c.anchorMessageId,
      c.throughSequence!,
      Date.now(),
    );
}

/** Updating receipt failure with run termination prevents stale active commands after a crash. */
export function settleConversationCommandRun(
  db: DatabaseSync,
  runId: string,
  status: string,
  errorCode: string | null,
  now: number,
): void {
  if (!conversationCommandsAvailable(db)) return;
  db.prepare(
    `UPDATE conversation_commands SET stage=CASE WHEN body_dispatched=1 OR ?='completed' THEN 'completed' ELSE ? END,error_code=CASE WHEN body_dispatched=1 THEN error_code ELSE ? END,result=CASE WHEN command='compact' AND body_dispatched=0 AND ?='completed' THEN (SELECT content FROM messages WHERE message_id=(SELECT output_message_id FROM runs WHERE run_id=?)) ELSE result END,updated_at=? WHERE target_run_id=? AND stage NOT IN ('completed','failed','cancelled','interrupted')`,
  ).run(status, status, errorCode, status, runId, now, runId);
}

export function createConversationCommandRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
  getSession: (sessionId: string) => SessionSummary | null,
): SyncStore {
  const branches = createConversationBranchRepositories(db, (action) => action(), getSession);
  const sides = createSideChatRepositories(db, (action) => action(), getSession);
  const source = (sourceSessionId: string, command: ConversationCommandReceipt['command']) => {
    const session = getSession(sourceSessionId) ?? fail('session-missing', '会话不存在');
    if (
      db.prepare('SELECT 1 FROM subagent_tasks WHERE child_session_id=?').get(sourceSessionId) ||
      sides.getSideChatParent(sourceSessionId) ||
      isTeamDirectSession(sourceSessionId) ||
      isTeamGroupSessionId(sourceSessionId)
    )
      fail('conversation-command-source-invalid', '只能从主会话执行命令');
    if (command === 'side-chat' && session.conversationMode === 'chat')
      fail('side-chat-unavailable', '聊天模式不支持侧边对话');
    return session;
  };
  const busy = (sessionId: string) =>
    Boolean(
      db.prepare("SELECT 1 FROM runs WHERE session_id=? AND status='running'").get(sessionId),
    );
  return {
    getConversationCommand: (requestKey) => read(db, requestKey),
    listConversationCommands(sourceSessionId) {
      if (!conversationCommandsAvailable(db)) return [];
      return db
        .prepare(
          'SELECT request_key FROM conversation_commands WHERE source_session_id=? ORDER BY created_at DESC,request_key DESC LIMIT 200',
        )
        .all(id.parse(sourceSessionId))
        .map((r) => required(db, String(r.request_key)));
    },
    acceptConversationCommand(value) {
      const input = submitConversationCommandSchema.parse(value);
      const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      return transact(() => {
        const previous = read(db, input.requestKey);
        if (previous) {
          if (
            db
              .prepare('SELECT parameters_hash FROM conversation_commands WHERE request_key=?')
              .get(input.requestKey)!.parameters_hash !== hash
          )
            fail('request-key-conflict', '重复命令的内容不一致');
          return previous;
        }
        source(input.sourceSessionId, input.command);
        let anchor: { message_id: string; sequence: number } | undefined;
        if (input.command !== 'compact') {
          anchor = db
            .prepare(
              `SELECT m.message_id,m.sequence FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.output_message_id=m.message_id WHERE m.session_id=? AND m.role='assistant' AND m.status='complete' AND r.status<>'running' AND r.source='user' AND ${modelMessagePredicate(db, 'm')} ORDER BY m.sequence DESC LIMIT 1`,
            )
            .get(input.sourceSessionId) as typeof anchor;
          if (!anchor) fail('conversation-command-anchor-missing', '没有可用的已完成模型回复');
        }
        const side =
          input.command === 'side-chat' ? sides.getSideChat(input.sourceSessionId) : null;
        if (
          (input.command === 'compact' && busy(input.sourceSessionId)) ||
          (side && input.content && busy(side.sideSessionId))
        )
          fail('session-busy', '会话已有运行中的请求');
        const target =
          input.command === 'compact'
            ? input.sourceSessionId
            : (side?.sideSessionId ?? randomUUID());
        const now = Date.now();
        db.prepare(
          "INSERT INTO conversation_commands(request_key,source_session_id,command,content,reasoning_level,parameters_hash,anchor_message_id,through_sequence,target_session_id,stage,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'accepted',?,?)",
        ).run(
          input.requestKey,
          input.sourceSessionId,
          input.command,
          input.content,
          input.reasoningLevel ?? null,
          hash,
          anchor?.message_id ?? null,
          anchor?.sequence ?? null,
          target,
          now,
          now,
        );
        db.prepare(
          'INSERT INTO conversation_command_attempts(request_key,attempt,run_request_key) VALUES(?,1,?)',
        ).run(input.requestKey, runKey(input.requestKey, 1));
        return required(db, input.requestKey);
      });
    },
    prepareConversationCommandTarget(value) {
      const input = attemptInput.strict().parse(value);
      return transact(() => {
        const c = current(db, input);
        if (c.stage === 'completed' || c.stage === 'run-bound' || c.stage === 'target-prepared')
          return c;
        active(c);
        const session = source(c.sourceSessionId, c.command);
        let target = c.targetSessionId;
        if (c.command === 'branch')
          branches.createConversationBranch({
            sessionId: c.sourceSessionId,
            messageId: c.anchorMessageId!,
            branchSessionId: target,
            title: session.title,
          });
        if (c.command === 'side-chat')
          target = sides.ensureSideChat({
            parentSessionId: c.sourceSessionId,
            sideSessionId: target,
            title: `侧聊 · ${session.title}`.slice(0, 256),
          }).sideSessionId;
        db.prepare(
          'UPDATE conversation_commands SET target_session_id=?,stage=?,result=?,updated_at=? WHERE request_key=?',
        ).run(
          target,
          c.command !== 'compact' && !c.content ? 'completed' : 'target-prepared',
          null,
          Date.now(),
          c.requestKey,
        );
        return required(db, c.requestKey);
      });
    },
    retryConversationCommand(requestKey) {
      return transact(() => {
        const c = required(db, requestKey);
        if (c.bodyDispatched || c.stage === 'completed') return c;
        if (
          !terminal.has(c.stage) ||
          (c.targetRunId &&
            db.prepare("SELECT 1 FROM runs WHERE run_id=? AND status='running'").get(c.targetRunId))
        )
          fail('conversation-command-not-retryable', '命令尚不能重试');
        source(c.sourceSessionId, c.command);
        const attempt = c.attempt + 1;
        db.prepare(
          "UPDATE conversation_commands SET attempt=?,target_run_id=NULL,stage='accepted',cancel_requested_at=NULL,cancel_reason=NULL,error_code=NULL,updated_at=? WHERE request_key=?",
        ).run(attempt, Date.now(), c.requestKey);
        db.prepare(
          'INSERT INTO conversation_command_attempts(request_key,attempt,run_request_key) VALUES(?,?,?)',
        ).run(c.requestKey, attempt, runKey(c.requestKey, attempt));
        return required(db, c.requestKey);
      });
    },
    cancelConversationCommand(value) {
      const input = z
        .object({ requestKey: id, reason: z.string().min(1).max(256).optional() })
        .strict()
        .parse(value);
      return transact(() => {
        const c = required(db, input.requestKey);
        const running =
          c.targetRunId &&
          db.prepare("SELECT 1 FROM runs WHERE run_id=? AND status='running'").get(c.targetRunId);
        if ((c.stage === 'completed' || terminal.has(c.stage)) && !running) return c;
        db.prepare(
          "UPDATE conversation_commands SET cancel_requested_at=coalesce(cancel_requested_at,?),cancel_reason=coalesce(cancel_reason,?),stage=CASE WHEN target_run_id IS NULL THEN 'cancelled' ELSE stage END,updated_at=? WHERE request_key=?",
        ).run(Date.now(), input.reason ?? 'user', Date.now(), c.requestKey);
        return required(db, c.requestKey);
      });
    },
    failConversationCommand(value) {
      const input = attemptInput
        .extend({ status: z.enum(['failed', 'interrupted']), errorCode: id })
        .strict()
        .parse(value);
      return transact(() => {
        const c = current(db, input);
        if (c.bodyDispatched || c.stage === 'completed' || terminal.has(c.stage)) return c;
        db.prepare(
          'UPDATE conversation_commands SET stage=?,error_code=?,updated_at=? WHERE request_key=?',
        ).run(
          c.cancelRequestedAt == null ? input.status : 'cancelled',
          input.errorCode,
          Date.now(),
          c.requestKey,
        );
        return required(db, c.requestKey);
      });
    },
    completeConversationCommand(value) {
      const input = attemptInput
        .extend({ result: z.string().max(4096).optional() })
        .strict()
        .parse(value);
      return transact(() => {
        const c = current(db, input);
        if (c.stage === 'completed') return c;
        active(c);
        if (c.stage !== 'run-bound' && c.stage !== 'target-prepared')
          fail('conversation-command-state', '命令尚未执行');
        if (c.command === 'compact' && !c.compactionCompleted)
          fail('conversation-command-state', '压缩尚未完成');
        db.prepare(
          "UPDATE conversation_commands SET stage='completed',result=?,updated_at=? WHERE request_key=?",
        ).run(input.result ?? null, Date.now(), c.requestKey);
        return required(db, c.requestKey);
      });
    },
    setConversationCommandCompaction(value) {
      const input = attemptInput
        .extend({
          throughSequence: z.number().int().nonnegative().optional(),
          completed: z.boolean().optional(),
        })
        .strict()
        .parse(value);
      return transact(() => {
        const c = current(db, input);
        active(c);
        if (c.command !== 'compact' || c.stage !== 'run-bound')
          fail('conversation-command-state', '没有已准入的压缩运行');
        if (
          input.throughSequence != null &&
          c.compactionThroughSequence != null &&
          input.throughSequence !== c.compactionThroughSequence
        )
          fail('conversation-command-boundary-conflict', '压缩边界已经固定');
        if (input.throughSequence != null && c.targetRunId) {
          const row = db
            .prepare(
              'SELECT m.sequence FROM runs r JOIN messages m ON m.message_id=r.input_message_id WHERE r.run_id=?',
            )
            .get(c.targetRunId)!;
          if (input.throughSequence >= Number(row.sequence))
            fail('conversation-command-boundary-conflict', '不能压缩本次输入');
        }
        db.prepare(
          'UPDATE conversation_commands SET compaction_through_sequence=coalesce(compaction_through_sequence,?),compaction_completed=max(compaction_completed,?),updated_at=? WHERE request_key=?',
        ).run(
          input.throughSequence ?? null,
          Number(input.completed ?? false),
          Date.now(),
          c.requestKey,
        );
        return required(db, c.requestKey);
      });
    },
    dispatchConversationCommandBody(value) {
      const input = attemptInput.extend({ runId: id }).strict().parse(value);
      return transact(() => {
        const c = current(db, input);
        if (c.targetRunId !== input.runId)
          fail('conversation-command-run-conflict', '命令运行不匹配');
        if (c.bodyDispatched) return c;
        active(c);
        if (
          !c.content ||
          !c.compactionCompleted ||
          c.command !== 'compact' ||
          !db.prepare("SELECT 1 FROM runs WHERE run_id=? AND status='running'").get(input.runId)
        )
          fail('conversation-command-state', '正文尚不能发送');
        db.prepare(
          'UPDATE conversation_commands SET body_dispatched=1,updated_at=? WHERE request_key=?',
        ).run(Date.now(), c.requestKey);
        db.prepare(
          'UPDATE conversation_command_messages SET model_visible=1 WHERE message_id IN (SELECT input_message_id FROM runs WHERE run_id=? UNION ALL SELECT output_message_id FROM runs WHERE run_id=?)',
        ).run(input.runId, input.runId);
        db.prepare(
          'UPDATE sessions SET preview=?,updated_at=max(updated_at,?) WHERE session_id=?',
        ).run(pluginPromptDisplayText(c.content).slice(0, 160), Date.now(), c.targetSessionId);
        const inputSequence = db
          .prepare(
            'SELECT m.sequence FROM runs r JOIN messages m ON m.message_id=r.input_message_id WHERE r.run_id=?',
          )
          .get(input.runId)!.sequence;
        if (
          !db
            .prepare(
              `SELECT 1 FROM messages WHERE session_id=? AND role='user' AND sequence<? AND ${modelMessagePredicate(db)} LIMIT 1`,
            )
            .get(c.targetSessionId, inputSequence!)
        ) {
          const firstLine = pluginPromptDisplayText(c.content).split(/\r?\n/, 1)[0]?.trim() ?? '';
          db.prepare("UPDATE sessions SET title=? WHERE session_id=? AND title='新会话'").run(
            [...firstLine].slice(0, 72).join('') || '新会话',
            c.targetSessionId,
          );
        }
        return required(db, c.requestKey);
      });
    },
    recoverConversationCommands() {
      if (!conversationCommandsAvailable(db)) return 0;
      return transact(() =>
        Number(
          db
            .prepare(
              "UPDATE conversation_commands SET stage=CASE WHEN body_dispatched=1 THEN 'completed' WHEN cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE 'interrupted' END,error_code=CASE WHEN body_dispatched=1 THEN error_code ELSE 'application-restarted' END,updated_at=? WHERE stage IN ('accepted','target-prepared','run-bound')",
            )
            .run(Date.now()).changes,
        ),
      );
    },
  };
}
