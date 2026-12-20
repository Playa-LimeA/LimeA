import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { noticeRecipient } from './team-notices.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail } from './errors.ts';
import { getExternalWorkBinding } from './external-work.ts';
import {
  attachmentView,
  attachmentsAvailable,
  listAttachments,
  queueDraftAttachments,
} from './message-attachments.ts';
import {
  SESSION_INPUT_LIMITS,
  sessionInputRequestSchema,
  type DeliveredSteer,
  type SessionInput,
  type SessionInputModelSelection,
  type SessionInputPauseReason,
  type SessionInputQueue,
  type SessionInputRequest,
  type SessionInputResult,
  type SessionInputState,
} from '../../shared/contracts/session-inputs.ts';
import type { MessageInputContext } from '../../shared/contracts/message-input-context.ts';
import type { SessionInputCandidate } from '../../application/ports/session-input-store.ts';

const id = z.string().min(1).max(192);
/** 尚未开始投递的条目；冻结后不可修改，但仍未进入请求，失败时可以安全退回。 */
const PENDING: SessionInputState[] = ['queued', 'editing', 'steering', 'frozen'];
const PENDING_SQL = `('queued','editing','steering','frozen')`;
const selectionSchema = z.object({ profileId: id, offeringId: id }).strict();

// 0088 旧库没有附件表。只读取关联是否存在，避免在队列快照中加载附件正文。
function inputColumns(db: DatabaseSync): string {
  const attachments = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='message_attachments'")
    .get();
  const hasAttachments = attachments
    ? 'EXISTS (SELECT 1 FROM message_attachments a WHERE a.input_id=session_inputs.input_id)'
    : '0';
  return 'session_inputs.*, ' + hasAttachments + ' AS has_attachments';
}

/** 普通派发的运行请求键；与输入身份一一对应，重复派发命中同一运行。 */
export const queuedRunRequestKey = (inputId: string) => `session-input:${inputId}`;

export interface QueuedInputAdmission {
  inputId: string;
  version: number;
  generation: number;
}

interface Row {
  input_id: string;
  session_id: string;
  sequence: number;
  request_key: string;
  version: number;
  content: string;
  input_context: string | null;
  plugin_tool: string | null;
  model_selection: string | null;
  reasoning_level: string | null;
  state: SessionInputState;
  target_run_id: string | null;
  run_id: string | null;
  step_id: string | null;
  before_part_ordinal: number | null;
  created_at: number;
  updated_at: number;
  has_attachments: number;
  /** 0089 记录最初入队的附件身份，用于同键重试，即使之后手动移除了某个附件。 */
  attachment_ids?: string | null;
}

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

function toInput(row: Row, db?: DatabaseSync): SessionInput {
  const attachments = db ? listAttachments(db, 'input_id', row.input_id).map(attachmentView) : [];
  return {
    inputId: row.input_id,
    sessionId: row.session_id,
    sequence: row.sequence,
    version: row.version,
    content: row.content,
    ...(row.input_context
      ? { inputContext: JSON.parse(row.input_context) as MessageInputContext }
      : {}),
    ...(row.plugin_tool ? { pluginTool: row.plugin_tool } : {}),
    state: row.state,
    targetRunId: row.target_run_id,
    runId: row.run_id,
    beforePartOrdinal: row.before_part_ordinal,
    steerable: !row.input_context && !row.plugin_tool && !attachments.length,
    ...(attachments.length ? { attachments } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 运行是否还接受本轮输入：仍在运行，且联合关闭尚未成功。 */
export function runAcceptsInput(db: DatabaseSync, runId: string, sessionId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM runs r LEFT JOIN command_run_state s ON s.run_id=r.run_id
         WHERE r.run_id=? AND r.session_id=? AND r.status='running' AND COALESCE(s.inbox_closed,0)=0`,
      )
      .get(runId, sessionId),
  );
}

/** 当前运行仍有可投递或已冻结未请求的引导时，联合关闭不得成功。 */
export function hasPendingSteers(db: DatabaseSync, runId: string): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM session_inputs WHERE target_run_id=? AND state IN ('steering','frozen') LIMIT 1",
      )
      .get(runId),
  );
}

function ensureQueue(db: DatabaseSync, sessionId: string) {
  db.prepare('INSERT OR IGNORE INTO session_input_queues(session_id) VALUES(?)').run(sessionId);
}

function bump(db: DatabaseSync, sessionId: string) {
  db.prepare('UPDATE session_input_queues SET revision=revision+1 WHERE session_id=?').run(
    sessionId,
  );
}

function pendingCount(db: DatabaseSync, sessionId: string): number {
  return Number(
    db
      .prepare(
        `SELECT count(*) n FROM session_inputs WHERE session_id=? AND state IN ${PENDING_SQL}`,
      )
      .get(sessionId)!['n'],
  );
}

/** 队列清空时暂停没有可保护的对象，随之解除，避免空队列挡住下一次排队。 */
function clearIdlePause(db: DatabaseSync, sessionId: string) {
  if (!pendingCount(db, sessionId))
    db.prepare(
      'UPDATE session_input_queues SET paused=0,pause_reason=NULL WHERE session_id=? AND paused=1',
    ).run(sessionId);
}

export function afterInputRemoval(db: DatabaseSync, sessionId: string) {
  bump(db, sessionId);
  clearIdlePause(db, sessionId);
}

export function pauseSessionInputs(
  db: DatabaseSync,
  sessionId: string,
  reason: SessionInputPauseReason,
) {
  ensureQueue(db, sessionId);
  db.prepare(
    'UPDATE session_input_queues SET generation=generation+1,revision=revision+1 WHERE session_id=?',
  ).run(sessionId);
  // 已暂停时保留最初原因：用户停止后随之取消的运行不把原因改写成“已取消”。
  if (pendingCount(db, sessionId))
    db.prepare(
      'UPDATE session_input_queues SET paused=1,pause_reason=COALESCE(CASE WHEN paused=1 THEN pause_reason END,?) WHERE session_id=?',
    ).run(reason, sessionId);
}

/**
 * 运行终态同事务收尾：未进入请求的引导退回普通排队；已请求的保留原运行归属，不重播。
 * 普通会话异常结束时等待用户显式继续。团队收件箱内的其他留言仍可独立处理。
 */
export function settleRunInputs(
  db: DatabaseSync,
  run: { runId: string; sessionId: string },
  status: 'completed' | 'cancelled' | 'failed' | 'interrupted',
  now = Date.now(),
) {
  const released = db
    .prepare(
      `UPDATE session_inputs SET state='queued',target_run_id=NULL,run_id=NULL,step_id=NULL,before_part_ordinal=NULL,version=version+1,updated_at=?
       WHERE target_run_id=? AND state IN ('steering','frozen')`,
    )
    .run(now, run.runId).changes;
  if (status !== 'completed' && !isTeamDirectSession(run.sessionId))
    pauseSessionInputs(
      db,
      run.sessionId,
      status === 'interrupted' ? 'restart' : status === 'cancelled' ? 'cancelled' : 'failed',
    );
  else if (released) bump(db, run.sessionId);
}

/** 普通派发与创建运行同事务：领取条件不满足时整笔回滚，不留下半消费的队列项。 */
export function admitQueuedInput(
  db: DatabaseSync,
  input: { sessionId: string; runId: string; requestKey: string; content: string },
  admission: QueuedInputAdmission,
  now = Date.now(),
) {
  const row = db
    .prepare(`SELECT ${inputColumns(db)} FROM session_inputs WHERE input_id=?`)
    .get(admission.inputId) as unknown as Row | undefined;
  const queue = db
    .prepare('SELECT paused,generation FROM session_input_queues WHERE session_id=?')
    .get(input.sessionId);
  if (
    !row ||
    row.session_id !== input.sessionId ||
    queuedRunRequestKey(row.input_id) !== input.requestKey ||
    row.content !== input.content ||
    row.state !== 'queued' ||
    row.version !== admission.version ||
    !queue ||
    queue['paused'] === 1 ||
    Number(queue['generation']) !== admission.generation
  )
    fail('session-input-conflict', '排队消息已变化或队列已暂停');
  const head = db
    .prepare(
      `SELECT input_id FROM session_inputs WHERE session_id=? AND state IN ('queued','editing') ORDER BY sequence LIMIT 1`,
    )
    .get(input.sessionId);
  if (head?.['input_id'] !== row.input_id) fail('session-input-conflict', '排队消息不在队首');
  db.prepare(
    "UPDATE session_inputs SET state='dispatched',run_id=?,version=version+1,updated_at=? WHERE input_id=?",
  ).run(input.runId, now, row.input_id);
  bump(db, input.sessionId);
  clearIdlePause(db, input.sessionId);
}

/** 普通用户发送不能越过已有排队消息；界面应改为入队。 */
export function assertQueueGate(db: DatabaseSync, sessionId: string) {
  if (
    db
      .prepare(
        `SELECT 1 FROM session_inputs WHERE session_id=? AND state IN ('queued','editing') LIMIT 1`,
      )
      .get(sessionId)
  )
    fail('session-input-pending', '会话还有排队消息，请加入队列');
}

/** 进程重启或关闭：未请求的引导退回排队，有待发项的队列需要显式继续。 */
export function pauseAllSessionInputs(db: DatabaseSync, now = Date.now()) {
  db.prepare(
    `UPDATE session_inputs SET state='queued',target_run_id=NULL,run_id=NULL,step_id=NULL,before_part_ordinal=NULL,version=version+1,updated_at=?
     WHERE state IN ('steering','frozen','editing')`,
  ).run(now);
  const sessions = db
    .prepare(`SELECT DISTINCT session_id FROM session_inputs WHERE state IN ${PENDING_SQL}`)
    .all();
  for (const row of sessions) pauseSessionInputs(db, String(row['session_id']), 'restart');
}

export function listRunSteers(db: DatabaseSync, runIds: string[]): DeliveredSteer[] {
  if (!runIds.length) return [];
  return db
    .prepare(
      `SELECT input_id,run_id,content,sequence,before_part_ordinal,state,created_at FROM session_inputs
       WHERE run_id IN (${runIds.map(() => '?').join(',')}) AND step_id IS NOT NULL AND state IN ('requested','delivered')
       ORDER BY before_part_ordinal,sequence`,
    )
    .all(...runIds)
    .map((r) => ({
      inputId: String(r['input_id']),
      runId: String(r['run_id']),
      content: String(r['content']),
      sequence: Number(r['sequence']),
      beforePartOrdinal: r['before_part_ordinal'] as number | null,
      state: r['state'] as DeliveredSteer['state'],
      createdAt: Number(r['created_at']),
    }));
}

export function sessionInputFits(db: DatabaseSync, sessionId: string, content: string) {
  const pending = db
    .prepare(
      `SELECT count(*) n, COALESCE(sum(length(CAST(content AS BLOB))),0) b FROM session_inputs WHERE session_id=? AND state IN ${PENDING_SQL}`,
    )
    .get(sessionId)!;
  return (
    Number(pending['n']) < SESSION_INPUT_LIMITS.pendingItems &&
    Number(pending['b']) + bytes(content) <= SESSION_INPUT_LIMITS.pendingBytes
  );
}

/** Insert an input within its caller's transaction, sharing queue order and capacity. */
export function enqueueSessionInput(
  db: DatabaseSync,
  input: {
    inputId: string;
    sessionId: string;
    requestKey: string;
    content: string;
    inputContext?: MessageInputContext | undefined;
    pluginTool?: string | undefined;
    modelSelection?: SessionInputModelSelection | undefined;
    reasoningLevel?: string | undefined;
    steer?: string | null | undefined;
  },
  now: number,
) {
  if (getExternalWorkBinding(db, input.sessionId)) return false;
  ensureQueue(db, input.sessionId);
  if (!sessionInputFits(db, input.sessionId, input.content)) return false;
  const sequence = Number(
    db
      .prepare('SELECT next_sequence FROM session_input_queues WHERE session_id=?')
      .get(input.sessionId)!['next_sequence'],
  );
  db.prepare(
    `INSERT INTO session_inputs(input_id,session_id,sequence,request_key,content,input_context,plugin_tool,model_selection,reasoning_level,state,target_run_id,created_at,updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    input.inputId,
    input.sessionId,
    sequence,
    input.requestKey,
    input.content,
    input.inputContext ? JSON.stringify(input.inputContext) : null,
    input.pluginTool ?? null,
    input.modelSelection ? JSON.stringify(input.modelSelection) : null,
    input.reasoningLevel ?? null,
    input.steer ? 'steering' : 'queued',
    input.steer ?? null,
    now,
    now,
  );
  db.prepare(
    'UPDATE session_input_queues SET next_sequence=next_sequence+1,revision=revision+1 WHERE session_id=?',
  ).run(input.sessionId);
  return true;
}

export function createSessionInputRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
) {
  const available = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_inputs'").get());
  const snapshot = (sessionId: string): SessionInputQueue => {
    const queue = db
      .prepare(
        'SELECT paused,pause_reason,generation,revision FROM session_input_queues WHERE session_id=?',
      )
      .get(sessionId);
    const items = (
      db
        .prepare(
          `SELECT ${inputColumns(db)} FROM session_inputs WHERE session_id=? AND state IN ${PENDING_SQL} ORDER BY sequence`,
        )
        .all(sessionId) as unknown as Row[]
    ).map((row) => toInput(row, db));
    const latest = db
      .prepare(
        "SELECT run_id,status FROM runs WHERE session_id=? ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, started_at DESC LIMIT 1",
      )
      .get(sessionId);
    return {
      sessionId,
      activeRunId: latest?.['status'] === 'running' ? String(latest['run_id']) : null,
      steers: latest ? listRunSteers(db, [String(latest['run_id'])]) : [],
      paused: queue?.['paused'] === 1,
      pauseReason: (queue?.['pause_reason'] as SessionInputPauseReason | null) ?? null,
      generation: Number(queue?.['generation'] ?? 0),
      revision: Number(queue?.['revision'] ?? 0),
      items,
    };
  };
  const inputAttachmentCount = (inputId: string) =>
    attachmentsAvailable(db) ? listAttachments(db, 'input_id', inputId).length : 0;
  const queuedAttachmentIds = (inputId: string): string[] => {
    if (!attachmentsAvailable(db)) return [];
    const raw = db
      .prepare('SELECT attachment_ids FROM session_inputs WHERE input_id=?')
      .get(inputId)?.['attachment_ids'];
    return raw ? (JSON.parse(String(raw)) as string[]) : [];
  };
  const load = (sessionId: string, inputId: string) =>
    db
      .prepare(`SELECT ${inputColumns(db)} FROM session_inputs WHERE input_id=? AND session_id=?`)
      .get(inputId, sessionId) as unknown as Row | undefined;

  return {
    sessionInputAction(
      value: SessionInputRequest & {
        modelSelection?: SessionInputModelSelection;
        attachmentOwnerKey?: string;
      },
    ): SessionInputResult {
      const { modelSelection: rawSelection, attachmentOwnerKey, ...rest } = value;
      const input = sessionInputRequestSchema.parse(rest);
      const modelSelection = rawSelection ? selectionSchema.parse(rawSelection) : undefined;
      if (!available()) fail('session-input-unavailable', '消息队列未准备');
      return transact(() => {
        const now = Date.now();
        if (!db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(input.sessionId))
          fail('session-missing', '会话不存在');
        if (input.action !== 'snapshot' && getExternalWorkBinding(db, input.sessionId))
          fail('external-work-queue-unavailable', '外部工作会话不开放排队和引导');
        ensureQueue(db, input.sessionId);
        const done = (outcome: SessionInputResult['outcome'], inputId?: string) => ({
          queue: snapshot(input.sessionId),
          outcome,
          ...(inputId ? { inputId } : {}),
        });
        if (input.action === 'snapshot') return done('ok');
        if (input.action === 'resume') {
          db.prepare(
            'UPDATE session_input_queues SET paused=0,pause_reason=NULL,generation=generation+1,revision=revision+1 WHERE session_id=?',
          ).run(input.sessionId);
          return done('ok');
        }
        if (input.action === 'stop') {
          pauseSessionInputs(db, input.sessionId, 'stopped');
          return done('ok');
        }
        if (input.action === 'enqueue') {
          const previous = db
            .prepare(
              `SELECT ${inputColumns(db)} FROM session_inputs WHERE session_id=? AND request_key=?`,
            )
            .get(input.sessionId, input.requestKey) as unknown as Row | undefined;
          const attachmentIds = input.attachmentIds ?? [];
          if (previous) {
            // 同键重试按入队时的有序附件 ID 判断，即使之后移除过附件。
            if (
              previous.content !== input.content ||
              previous.input_context !==
                (input.inputContext ? JSON.stringify(input.inputContext) : null) ||
              previous.plugin_tool !== (input.pluginTool ?? null) ||
              JSON.stringify(queuedAttachmentIds(previous.input_id)) !==
                JSON.stringify(attachmentIds)
            )
              fail('request-key-conflict', '重复请求的内容不一致');
            return done('ok', previous.input_id);
          }
          if (!input.content.trim() && !attachmentIds.length) return done('empty');
          if (attachmentIds.length && (!input.attachmentDraftId || !attachmentOwnerKey))
            fail('attachment-unavailable', '附件需要随草稿提交');
          const steerable = !input.inputContext && !input.pluginTool && !attachmentIds.length;
          const steer =
            input.steerRunId &&
            steerable &&
            input.content.length <= SESSION_INPUT_LIMITS.steerChars &&
            runAcceptsInput(db, input.steerRunId, input.sessionId)
              ? input.steerRunId
              : null;
          const inputId = randomUUID();
          if (!enqueueSessionInput(db, { ...input, inputId, modelSelection, steer }, now))
            return done('limit-exceeded');
          if (attachmentIds.length) {
            queueDraftAttachments(db, {
              draftId: input.attachmentDraftId!,
              ownerKey: attachmentOwnerKey!,
              attachmentIds,
              sessionId: input.sessionId,
              inputId,
            });
            db.prepare('UPDATE session_inputs SET attachment_ids=? WHERE input_id=?').run(
              JSON.stringify(attachmentIds),
              inputId,
            );
          }
          // 带附件的待发项不能引导，保留为普通排队。
          if (input.steerRunId && attachmentIds.length) return done('not-steerable', inputId);
          return done(input.steerRunId && !steer ? 'run-closed' : 'ok', inputId);
        }
        const row = load(input.sessionId, input.inputId);
        if (!row || row.state === 'deleted') return done('missing');
        if (row.version !== input.version) return done('version-conflict', row.input_id);
        if (!PENDING.includes(row.state) || row.state === 'frozen')
          return done('frozen', row.input_id);
        const update = (state: SessionInputState, extra = '', ...args: unknown[]) => {
          db.prepare(
            `UPDATE session_inputs SET state=?,version=version+1,updated_at=?${extra} WHERE input_id=?`,
          ).run(state, now, ...(args as never[]), row.input_id);
          bump(db, input.sessionId);
        };
        switch (input.action) {
          case 'edit':
            update('editing', ',target_run_id=NULL');
            return done('ok', row.input_id);
          case 'save':
            if (row.state !== 'editing') return done('version-conflict', row.input_id);
            if (!input.content.trim() && !inputAttachmentCount(row.input_id))
              return done('empty', row.input_id);
            update('queued', ',content=?', input.content);
            return done('ok', row.input_id);
          case 'cancel-edit':
            if (row.state !== 'editing') return done('version-conflict', row.input_id);
            update('queued');
            return done('ok', row.input_id);
          case 'delete':
            // 待发项是软删除，外键级联不会触发；同一事务删除它的附件。
            if (attachmentsAvailable(db))
              db.prepare('DELETE FROM message_attachments WHERE input_id=?').run(row.input_id);
            update('deleted', ',target_run_id=NULL');
            clearIdlePause(db, input.sessionId);
            return done('ok', row.input_id);
          case 'unsteer':
            if (row.state !== 'steering') return done('version-conflict', row.input_id);
            update('queued', ',target_run_id=NULL');
            return done('ok', row.input_id);
          case 'remove-attachment': {
            if (row.state !== 'queued' && row.state !== 'editing')
              return done('version-conflict', row.input_id);
            const count = inputAttachmentCount(row.input_id);
            if (count <= 1 && !row.content.trim()) return done('empty', row.input_id);
            const removed = db
              .prepare(
                "DELETE FROM message_attachments WHERE attachment_id=? AND input_id=? AND state='queued'",
              )
              .run(input.attachmentId, row.input_id);
            if (!removed.changes) return done('missing', row.input_id);
            // 余下附件按升序逐个前移，保持顺序连续；前一个位置总是已空出。
            listAttachments(db, 'input_id', row.input_id).forEach((attachment, ordinal) => {
              if (attachment.ordinal !== ordinal)
                db.prepare('UPDATE message_attachments SET ordinal=? WHERE attachment_id=?').run(
                  ordinal,
                  attachment.attachmentId,
                );
            });
            update(row.state);
            return done('ok', row.input_id);
          }
          case 'steer':
            if (row.input_context || row.plugin_tool || inputAttachmentCount(row.input_id))
              return done('not-steerable', row.input_id);
            if (row.content.length > SESSION_INPUT_LIMITS.steerChars)
              return done('limit-exceeded', row.input_id);
            if (row.state !== 'queued') return done('version-conflict', row.input_id);
            if (!runAcceptsInput(db, input.runId, input.sessionId))
              return done('run-closed', row.input_id);
            update('steering', ',target_run_id=?', input.runId);
            return done('ok', row.input_id);
        }
      });
    },
    /** 跳过已经失去收件资格的留言，返回可派发的队首。正式领取与创建运行同事务。 */
    nextSessionInput(value: { sessionId: string }): SessionInputCandidate | null {
      const sessionId = id.parse(value.sessionId);
      if (!available() || getExternalWorkBinding(db, sessionId)) return null;
      const queue = db
        .prepare('SELECT paused,generation FROM session_input_queues WHERE session_id=?')
        .get(sessionId);
      if (!queue || queue['paused'] === 1) return null;
      if (db.prepare("SELECT 1 FROM runs WHERE session_id=? AND status='running'").get(sessionId))
        return null;
      const head = db.prepare(
        `SELECT ${inputColumns(db)} FROM session_inputs WHERE session_id=? AND state IN ('queued','editing') ORDER BY sequence LIMIT 1`,
      );
      let row = head.get(sessionId) as unknown as Row | undefined;
      let teamRecipientId: string | null = null;
      if (isTeamDirectSession(sessionId)) {
        while (row?.state === 'queued') {
          teamRecipientId = noticeRecipient(db, sessionId, row.input_id, row.content);
          if (teamRecipientId) break;
          const obsoleteId = row.input_id;
          transact(() => {
            db.prepare(
              "UPDATE session_inputs SET state='deleted',version=version+1,updated_at=? WHERE input_id=? AND state='queued'",
            ).run(Date.now(), obsoleteId);
            afterInputRemoval(db, sessionId);
          });
          row = head.get(sessionId) as unknown as Row | undefined;
        }
      }
      // 队头在编辑时不跳过它发送后续消息。
      if (!row || row.state !== 'queued') return null;
      return {
        ...(teamRecipientId ? { teamRecipientId } : {}),
        inputId: row.input_id,
        version: row.version,
        generation: Number(queue['generation']),
        sessionId,
        requestKey: queuedRunRequestKey(row.input_id),
        content: row.content,
        ...(row.input_context
          ? { inputContext: JSON.parse(row.input_context) as MessageInputContext }
          : {}),
        ...(row.plugin_tool ? { pluginTool: row.plugin_tool } : {}),
        ...(row.reasoning_level ? { reasoningLevel: row.reasoning_level } : {}),
        ...(inputAttachmentCount(row.input_id)
          ? {
              attachmentIds: listAttachments(db, 'input_id', row.input_id).map(
                (attachment) => attachment.attachmentId,
              ),
            }
          : {}),
        modelSelection: row.model_selection
          ? (JSON.parse(row.model_selection) as SessionInputModelSelection)
          : null,
      };
    },
    /** 派发前置条件失效（模型不可用等）时暂停并说明原因，不静默换模型。 */
    pauseSessionInputQueue(value: { sessionId: string; reason: SessionInputPauseReason }) {
      const input = z
        .object({
          sessionId: id,
          reason: z.enum([
            'stopped',
            'failed',
            'cancelled',
            'restart',
            'model-unavailable',
            'dispatch-failed',
          ]),
        })
        .strict()
        .parse(value);
      if (!available()) return;
      transact(() => pauseSessionInputs(db, input.sessionId, input.reason));
    },
    sessionInputGeneration(sessionId: string): number {
      if (!available()) return 0;
      return Number(
        db
          .prepare('SELECT generation FROM session_input_queues WHERE session_id=?')
          .get(id.parse(sessionId))?.['generation'] ?? 0,
      );
    },
    /** 请求边界：按持久顺序固定当前可投递批次；同一步重试不再调用，批次保持不变。 */
    freezeSessionSteers(value: { runId: string; stepId: string; beforePartOrdinal?: number }) {
      const input = z
        .object({ runId: id, stepId: id, beforePartOrdinal: z.number().int().min(0).optional() })
        .strict()
        .parse(value);
      if (!available()) return [];
      return transact(() => {
        const now = Date.now();
        const run = db
          .prepare('SELECT session_id,status FROM runs WHERE run_id=?')
          .get(input.runId);
        if (!run || run['status'] !== 'running') return [];
        const changed = db
          .prepare(
            `UPDATE session_inputs SET state='frozen',run_id=target_run_id,step_id=?,before_part_ordinal=?,version=version+1,updated_at=?
             WHERE target_run_id=? AND state='steering'`,
          )
          .run(input.stepId, input.beforePartOrdinal ?? null, now, input.runId).changes;
        if (changed) bump(db, String(run['session_id']));
        return db
          .prepare(
            `SELECT input_id,content FROM session_inputs WHERE run_id=? AND step_id=? AND state='frozen' ORDER BY sequence`,
          )
          .all(input.runId, input.stepId)
          .map((r) => ({ inputId: String(r['input_id']), content: String(r['content']) }));
      });
    },
    /** frozen→requested 在发起请求前提交；requested→delivered 在该步成功响应后提交。 */
    markSessionSteers(value: {
      runId: string;
      stepId: string;
      state: 'requested' | 'delivered';
    }): number {
      const input = z
        .object({ runId: id, stepId: id, state: z.enum(['requested', 'delivered']) })
        .strict()
        .parse(value);
      if (!available()) return 0;
      return transact(() => {
        const from = input.state === 'requested' ? 'frozen' : 'requested';
        const result = db
          .prepare(
            'UPDATE session_inputs SET state=?,updated_at=? WHERE run_id=? AND step_id=? AND state=?',
          )
          .run(input.state, Date.now(), input.runId, input.stepId, from);
        if (result.changes) {
          const run = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(input.runId);
          if (run) bump(db, String(run['session_id']));
        }
        return Number(result.changes);
      });
    },
    /** 已进入请求的引导按运行和插入位置还原；未请求的冻结项和普通待发项不进入历史。 */
    sessionSteerHistory(runId: string) {
      if (!available()) return [];
      return db
        .prepare(
          `SELECT content,before_part_ordinal FROM session_inputs WHERE run_id=? AND step_id IS NOT NULL AND state IN ('requested','delivered') ORDER BY before_part_ordinal,sequence`,
        )
        .all(id.parse(runId))
        .map((r) => ({
          content: String(r['content']),
          beforePartOrdinal: r['before_part_ordinal'] as number | null,
        }));
    },
    listSessionSteers(value: { runIds: string[] }): DeliveredSteer[] {
      const input = z
        .object({ runIds: z.array(id).max(200) })
        .strict()
        .parse(value);
      if (!available()) return [];
      return listRunSteers(db, input.runIds);
    },
  };
}

export type SessionInputRepositories = ReturnType<typeof createSessionInputRepositories>;
