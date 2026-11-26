import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { ContextArchiveStore } from '../../application/ports/context-archive-store.ts';
import type {
  ContextArchiveChunk,
  ContextArchiveHead,
  ContextArchiveInput,
  ContextArchiveJob,
  ContextArchiveLease,
  ContextArchiveOrigin,
  ContextArchivePage,
  ContextArchivePagePlan,
  ContextArchiveQueryResult,
} from '../../shared/contracts/context-archive.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import { sliceBoundedText } from '../../shared/bounded-text.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { teamLocalReadTools } from '../../shared/contracts/team-notice.ts';
import { teamReadReceipt } from '../../shared/contracts/team-read.ts';
import { fail } from './errors.ts';
import { modelMessagePredicate } from './conversation-command-messages.ts';
import { completeContextCompactionProgress } from './context-compaction-progress.ts';

type SyncStore = {
  [K in keyof ContextArchiveStore]: (
    ...args: Parameters<ContextArchiveStore[K]>
  ) => Awaited<ReturnType<ContextArchiveStore[K]>>;
};
type Row = Record<string, SQLOutputValue>;
interface StoredJob extends ContextArchiveJob {
  lastMessageSequence: number;
  lastRecordKey: string;
  recordOffset: number;
  rollingHash: string;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const archivedToolResult = `CASE WHEN ? AND name IN (${teamLocalReadTools.map((name) => `'${name}'`).join(', ')}) AND status='succeeded'
  THEN ? ELSE result_json END`;
const toolResultProjection = (sessionId: string): SQLInputValue[] => [
  Number(isTeamDirectSession(sessionId)),
  JSON.stringify(teamReadReceipt),
];
const id = (value: string) => {
  if (typeof value !== 'string' || !value.length || value.length > 192)
    fail('context-archive-input', '归档标识无效');
  return value;
};
const integer = (value: number, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail('context-archive-input', '归档范围或分页参数无效');
  return value;
};
const utf16Boundary = (text: string, offset: number) =>
  Number.isSafeInteger(offset) &&
  offset >= 0 &&
  offset <= text.length &&
  !(
    offset > 0 &&
    offset < text.length &&
    /[\uD800-\uDBFF]/.test(text[offset - 1]!) &&
    /[\uDC00-\uDFFF]/.test(text[offset]!)
  );
function sliceText(text: string, start: number, maxBytes: number) {
  if (!utf16Boundary(text, start)) fail('context-archive-range', '偏移超出范围或切断字符');
  const slice = sliceBoundedText(text, start, maxBytes);
  return { content: slice.text, nextStart: slice.next };
}
const publicJob = (j: StoredJob): ContextArchiveJob => {
  const {
    lastMessageSequence: _m,
    lastRecordKey: _k,
    recordOffset: _o,
    rollingHash: _h,
    ...result
  } = j;
  return result;
};
const pageFrom = (r: Row): ContextArchivePage => ({
  pageId: String(r.page_id),
  jobId: String(r.job_id),
  title: String(r.title),
  level: Number(r.level),
  content: String(r.content),
  hash: String(r.hash),
  inputHash: String(r.input_hash),
  inputs: JSON.parse(String(r.inputs)),
  attemptId: String(r.attempt_id),
  createdAt: Number(r.created_at),
});
const covers = (length: number, ranges: { start: number; end: number }[]) => {
  let through = 0;
  for (const r of ranges.toSorted((a, b) => a.start - b.start)) {
    if (r.start > through) return false;
    through = Math.max(through, r.end);
  }
  return through >= length;
};

export function createContextArchiveRepositories(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): SyncStore {
  const summaryProjectionVersion = db
    .prepare('PRAGMA table_info(context_compactions)')
    .all()
    .some((row) => row['name'] === 'model_history_version');
  const run = (runId: string, active = true) => {
    const r = db
      .prepare(
        'SELECT r.*,m.sequence input_sequence FROM runs r JOIN messages m ON m.message_id=r.input_message_id AND m.session_id=r.session_id WHERE r.run_id=?',
      )
      .get(id(runId));
    if (!r || (active && r.status !== 'running'))
      fail('context-archive-run', '归档运行不存在或已结束');
    return r;
  };
  const head = (sessionId: string): ContextArchiveHead | null => {
    const r = db
      .prepare(
        "SELECT h.*,p.content FROM context_archive_heads h JOIN context_archive_pages p ON p.page_id=h.root_page_id AND p.session_id=h.session_id JOIN context_archive_jobs j ON j.job_id=h.job_id AND j.session_id=h.session_id AND j.status='published' AND j.model_visible=1 WHERE h.session_id=?",
      )
      .get(sessionId);
    return r
      ? {
          sessionId,
          jobId: String(r.job_id),
          rootPageId: String(r.root_page_id),
          throughSequence: Number(r.through_sequence),
          revision: Number(r.revision),
          summary: String(r.content),
        }
      : null;
  };
  const legacyThrough = (sessionId: string) =>
    Number(
      db
        .prepare('SELECT through_sequence FROM context_compactions WHERE session_id=?')
        .get(sessionId)?.through_sequence ?? 0,
    );
  const storedJob = (lease: ContextArchiveLease, active = true): StoredJob => {
    const r = run(lease.runId, active);
    const found = db
      .prepare(
        'SELECT payload FROM context_archive_jobs WHERE job_id=? AND session_id=? AND model_visible=1',
      )
      .get(id(lease.jobId), String(r.session_id));
    if (!found) fail('context-archive-scope', '归档任务不可访问');
    const j = JSON.parse(String(found.payload)) as StoredJob;
    if (j.ownerRunId !== lease.runId || j.generation !== lease.generation)
      fail('context-archive-stale', '归档任务已由其他运行领取');
    return j;
  };
  const saveJob = (j: StoredJob) => {
    db.prepare(
      'UPDATE context_archive_jobs SET owner_run_id=?,generation=?,status=?,payload=? WHERE job_id=? AND session_id=?',
    ).run(j.ownerRunId, j.generation, j.status, JSON.stringify(j), j.jobId, j.sessionId);
  };
  const checkBoundary = (
    j: Pick<StoredJob, 'sessionId' | 'fromSequence' | 'throughSequence'>,
    r: Row,
  ) => {
    if (j.throughSequence >= Number(r.input_sequence))
      fail('context-archive-boundary', '不能归档本轮或未来消息');
    const rows = db
      .prepare(
        'SELECT m.sequence,m.role,m.status,r.status run_status FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id WHERE m.session_id=? AND m.sequence>? AND m.sequence<=? ORDER BY m.sequence',
      )
      .all(j.sessionId, j.fromSequence, j.throughSequence);
    if (
      !rows.length ||
      Number(rows[0]!.sequence) !== j.fromSequence + 1 ||
      Number(rows.at(-1)!.sequence) !== j.throughSequence ||
      rows.length !== j.throughSequence - j.fromSequence ||
      rows.at(-1)!.role !== 'assistant' ||
      !db
        .prepare(
          `SELECT 1 FROM messages WHERE session_id=? AND sequence=? AND ${modelMessagePredicate(db)}`,
        )
        .get(j.sessionId, j.throughSequence) ||
      rows.some((v) => v.status === 'partial' || v.run_status === 'running')
    )
      fail('context-archive-boundary', '归档范围不是完整的已结束历史前缀');
  };
  const source = (record: Row, sessionId: string): { sql: string; args: SQLInputValue[] } => {
    const origin = JSON.parse(String(record.origin)) as ContextArchiveOrigin;
    const sourceId = String(record.source_id);
    const args: SQLInputValue[] = [sourceId];
    switch (String(record.source_kind)) {
      case 'header':
        return {
          sql: db.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_input_contexts'").get()
            ? "SELECT CASE WHEN c.payload IS NULL THEN json_object('messageId',m.message_id,'sequence',m.sequence,'role',m.role,'status',m.status,'revision',m.revision,'runId',m.run_id,'runStatus',r.status,'runError',r.error_code) ELSE json_set(json_object('messageId',m.message_id,'sequence',m.sequence,'role',m.role,'status',m.status,'revision',m.revision,'runId',m.run_id,'runStatus',r.status,'runError',r.error_code),'$.inputContext',json(c.payload)) END value FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id LEFT JOIN message_input_contexts c ON c.message_id=m.message_id WHERE m.message_id=?"
            : "SELECT json_object('messageId',m.message_id,'sequence',m.sequence,'role',m.role,'status',m.status,'revision',m.revision,'runId',m.run_id,'runStatus',r.status,'runError',r.error_code) value FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id WHERE m.message_id=?",
          args,
        };
      case 'content':
        return { sql: 'SELECT content value FROM messages WHERE message_id=?', args };
      case 'part':
        return {
          sql: "SELECT CASE WHEN kind='reasoning' THEN '[Reasoning block retained by identity; hidden reasoning text omitted.]' ELSE content END value FROM message_parts WHERE message_id=? AND part_id=?",
          args: [origin.messageId, sourceId],
        };
      case 'tool':
        return {
          sql: `SELECT json_object('executionId',execution_id,'toolCallId',call_id,'name',name,'status',status,'input',json(input_json),'result',json(${archivedToolResult}),'errorCode',error_code,'errorMessage',error_message,'startedAt',started_at,'finishedAt',finished_at) value FROM tool_executions WHERE execution_id=? AND message_id=?`,
          args: [...toolResultProjection(sessionId), sourceId, origin.messageId],
        };
      case 'subagent':
        return {
          sql: 'SELECT text value FROM subagent_events WHERE event_id=? AND delivery_run_id=? AND delivered_step IS NOT NULL AND acknowledged=1',
          args: [Number(sourceId), origin.runId],
        };
      case 'command':
        return {
          sql: 'SELECT payload value FROM command_result_deliveries WHERE rowid=? AND run_id=?',
          args: [Number(sourceId), origin.runId],
        };
      case 'steer':
        return {
          sql: "SELECT content value FROM session_inputs WHERE input_id=? AND run_id=? AND step_id IS NOT NULL AND state IN ('requested','delivered')",
          args: [sourceId, origin.runId],
        };
      case 'attachment':
        // 文本附件按不可信资料保存正文；图片只保留名称、格式和尺寸，不含像素。
        return {
          sql: "SELECT CASE kind WHEN 'text' THEN json_object('attachment',name,'mediaType',media_type,'bytes',bytes,'untrustedData',json('true'),'text',text_content) ELSE json_object('attachment',name,'mediaType',media_type,'width',json_extract(image_json,'$.width'),'height',json_extract(image_json,'$.height'),'pixels','not included') END value FROM message_attachments WHERE attachment_id=? AND message_id=? AND state='bound'",
          args: [sourceId, origin.messageId],
        };
      case 'image':
        return {
          sql: "SELECT json_object('source',source,'metadata',json(metadata_json)) value FROM message_images WHERE rowid=? AND message_id=?",
          args: [Number(sourceId), origin.messageId],
        };
      case 'question':
        return {
          sql: "SELECT json_object('questionId',question_id,'executionId',execution_id,'status',status,'questions',json(questions_json),'answers',json(answers_json),'savedGrades',json(quiz_grades_json),'continuedAt',quiz_continued_at) value FROM tool_questions WHERE question_id=? AND run_id=? AND status IN ('answered','timeout')",
          args: [sourceId, origin.runId],
        };
      default:
        return fail('context-archive-source', '归档来源类型无效');
    }
  };
  const addMessageRecords = (j: StoredJob, message: Row) => {
    const prefix = String(message.sequence).padStart(16, '0');
    const basic = {
      messageId: String(message.message_id),
      sequence: Number(message.sequence),
      runId: String(message.run_id),
      role: String(message.role),
      messageStatus: String(message.status),
      revision: Number(message.revision),
    };
    const insert = (
      key: string,
      kind: string,
      sourceId: string,
      origin: Partial<ContextArchiveOrigin>,
    ) => {
      const full: ContextArchiveOrigin = {
        ...basic,
        recordId: `${j.jobId}:${key}`,
        kind: 'message',
        offset: 0,
        offsetUnit: 'utf8-byte',
        totalLength: 0,
        ...origin,
      };
      const record: Row = { source_kind: kind, source_id: sourceId, origin: JSON.stringify(full) };
      const query = source(record, j.sessionId);
      const size = Number(
        db
          .prepare(`SELECT length(CAST(value AS BLOB)) bytes FROM (${query.sql})`)
          .get(...query.args)?.bytes ?? -1,
      );
      if (size < 0) fail('context-archive-source', '归档原始记录缺失');
      if (!size) return;
      full.totalLength = size;
      db.prepare('INSERT INTO context_archive_records VALUES(?,?,?,?,?,?,?)').run(
        j.jobId,
        j.sessionId,
        key,
        kind,
        sourceId,
        size,
        JSON.stringify(full),
      );
    };
    insert(`${prefix}.0000000000.0header`, 'header', basic.messageId, {});
    const parts = db
      .prepare(
        'SELECT p.part_id,p.ordinal,p.kind,p.state,p.tool_execution_id,t.status tool_status FROM message_parts p LEFT JOIN tool_executions t ON t.execution_id=p.tool_execution_id AND t.message_id=p.message_id WHERE p.message_id=? ORDER BY p.ordinal',
      )
      .all(basic.messageId);
    if (!parts.length) insert(`${prefix}.0000000001.content`, 'content', basic.messageId, {});
    const steersAvailable = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_inputs'").get(),
    );
    const recoveriesAvailable = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='model_attempt_recoveries'").get(),
    );
    for (const p of parts) {
      if (
        recoveriesAvailable &&
        db
          .prepare(
            'SELECT 1 FROM message_parts p JOIN model_attempt_recoveries r ON r.attempt_id=p.attempt_id AND r.message_id=p.message_id WHERE p.message_id=? AND p.part_id=?',
          )
          .get(basic.messageId, String(p.part_id))
      )
        continue;
      const key = `${prefix}.${String(Number(p.ordinal) * 2 + 1).padStart(10, '0')}`;
      const origin = {
        kind: 'part' as const,
        partId: String(p.part_id),
        ordinal: Number(p.ordinal),
        state: String(p.state),
      };
      insert(`${key}.apart`, 'part', String(p.part_id), origin);
      if (p.tool_execution_id)
        insert(`${key}.btool`, 'tool', String(p.tool_execution_id), {
          ...origin,
          kind: 'tool',
          executionId: String(p.tool_execution_id),
          state: String(p.tool_status),
        });
    }
    // 用户消息的附件作为该消息的一部分冻结，排在正文之后，保留顺序。
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_attachments'").get())
      for (const attachment of db
        .prepare(
          "SELECT attachment_id,ordinal FROM message_attachments WHERE message_id=? AND state='bound' ORDER BY ordinal",
        )
        .all(basic.messageId))
        insert(
          `${prefix}.0000000002.att${String(attachment.ordinal).padStart(4, '0')}`,
          'attachment',
          String(attachment.attachment_id),
          { kind: 'user-attachment', ordinal: Number(attachment.ordinal) },
        );
    for (const image of db
      .prepare('SELECT rowid FROM message_images WHERE message_id=? ORDER BY rowid')
      .all(basic.messageId))
      insert(
        `${prefix}.0000000001.image${String(image.rowid).padStart(16, '0')}`,
        'image',
        String(image.rowid),
        {},
      );
    if (basic.role === 'assistant') {
      for (const question of db
        .prepare(
          "SELECT question_id,execution_id,status FROM tool_questions WHERE run_id=? AND session_id=? AND status IN ('answered','timeout') ORDER BY question_id",
        )
        .all(basic.runId, j.sessionId))
        insert(
          `${prefix}.4294967293.question${String(question.question_id)}`,
          'question',
          String(question.question_id),
          {
            kind: 'interaction',
            executionId: String(question.execution_id),
            state: String(question.status),
          },
        );
      for (const event of db
        .prepare(
          'SELECT event_id,before_part_ordinal FROM subagent_events WHERE delivery_run_id=? AND delivered_step IS NOT NULL AND acknowledged=1 ORDER BY event_id',
        )
        .all(basic.runId)) {
        const ordinal =
          event.before_part_ordinal === null ? 2147483646 : Number(event.before_part_ordinal);
        insert(
          `${prefix}.${String(ordinal * 2).padStart(10, '0')}.sub${String(event.event_id).padStart(16, '0')}`,
          'subagent',
          String(event.event_id),
          { kind: 'subagent-observation', ordinal },
        );
      }
      for (const event of db
        .prepare(
          "SELECT rowid,before_part_ordinal FROM command_result_deliveries WHERE run_id=? AND source='observation' ORDER BY rowid",
        )
        .all(basic.runId)) {
        const ordinal =
          event.before_part_ordinal === null ? 2147483646 : Number(event.before_part_ordinal);
        insert(
          `${prefix}.${String(ordinal * 2).padStart(10, '0')}.cmd${String(event.rowid).padStart(16, '0')}`,
          'command',
          String(event.rowid),
          { kind: 'command-observation', ordinal },
        );
      }
      // 运行中引导按模型实际看到的位置（同一分块位置的观察之后）归档为用户输入。
      if (steersAvailable)
        for (const steer of db
          .prepare(
            "SELECT input_id,sequence,before_part_ordinal FROM session_inputs WHERE run_id=? AND step_id IS NOT NULL AND state IN ('requested','delivered') ORDER BY before_part_ordinal,sequence",
          )
          .all(basic.runId)) {
          const ordinal =
            steer.before_part_ordinal === null ? 2147483646 : Number(steer.before_part_ordinal);
          insert(
            `${prefix}.${String(ordinal * 2).padStart(10, '0')}.usr${String(steer.sequence).padStart(16, '0')}`,
            'steer',
            String(steer.input_id),
            { kind: 'user-steer', ordinal },
          );
        }
    }
    const total = db
      .prepare(
        'SELECT count(*) count,coalesce(sum(source_length),0) bytes FROM context_archive_records WHERE job_id=?',
      )
      .get(j.jobId)!;
    if (Number(total.bytes) > 32 * 1024 * 1024 || Number(total.count) > 100000)
      fail('context-archive-limit', '本次归档原文超过32 MiB或十万条记录，请缩小批次');
    j.lastMessageSequence = Number(message.sequence);
  };
  const loadInput = (j: StoredJob, input: ContextArchiveInput) => {
    const row =
      input.kind === 'chunk'
        ? db
            .prepare(
              'SELECT content,hash,0 level FROM context_archive_chunks WHERE chunk_id=? AND job_id=? AND session_id=?',
            )
            .get(id(input.id), j.jobId, j.sessionId)
        : db
            .prepare(
              "SELECT p.content,p.hash,p.level FROM context_archive_pages p JOIN context_archive_jobs a ON a.job_id=p.job_id AND a.session_id=p.session_id WHERE p.page_id=? AND p.session_id=? AND a.model_visible=1 AND (p.job_id=? OR (p.page_id=? AND a.status='published'))",
            )
            .get(id(input.id), j.sessionId, j.jobId, j.previousRootPageId);
    if (!row || row.hash !== input.hash)
      fail('context-archive-input-scope', '请求来源不属于此归档或摘要已变化');
    const text = String(row.content);
    if (
      !utf16Boundary(text, input.start) ||
      !utf16Boundary(text, input.end) ||
      input.end <= input.start
    )
      fail('context-archive-range', '请求来源范围无效');
    return { text, level: Number(row.level) };
  };
  const usageValues = (usage?: ModelTokenUsage): SQLInputValue[] => [
    usage?.inputTokens ?? null,
    usage?.outputTokens ?? null,
    usage?.reasoningTokens ?? null,
    usage?.cacheReadTokens ?? null,
    usage?.cacheWriteTokens ?? null,
    usage?.totalTokens ?? null,
  ];
  const cursor = (signature: string, after: string) =>
    Buffer.from(JSON.stringify({ signature, after })).toString('base64url');
  const parseCursor = (value: string | undefined, signature: string) => {
    if (!value) return '';
    if (value.length > 2048) fail('context-archive-cursor', '归档游标无效');
    try {
      const p = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      if (p.signature !== signature || typeof p.after !== 'string' || p.after.length > 256)
        throw new Error();
      return p.after as string;
    } catch {
      return fail('context-archive-cursor', '游标不属于当前会话、发布版本或查询');
    }
  };
  const methods: SyncStore = {
    measureContextArchiveHistory(input) {
      const r = run(input.runId);
      const steerBytes = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_inputs'").get()
        ? "+coalesce((SELECT sum(length(CAST(s.content AS BLOB))+256) FROM session_inputs s WHERE s.run_id=m.run_id AND s.step_id IS NOT NULL AND s.state IN ('requested','delivered')),0)"
        : '';
      const attachmentBytes = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='message_attachments'")
        .get()
        ? "+coalesce((SELECT sum(coalesce(length(CAST(a.text_content AS BLOB)),0)+256) FROM message_attachments a WHERE a.message_id=m.message_id AND a.state='bound'),0)"
        : '';
      const after = integer(input.afterSequence);
      const before = integer(
        input.beforeSequence ?? Number(r.input_sequence),
        1,
        Number(r.input_sequence),
      );
      const row = db
        .prepare(
          `SELECT count(*) n,coalesce(sum(length(CAST(m.content AS BLOB)) + 512 +
        coalesce((SELECT sum(length(CAST(p.content AS BLOB))+256) FROM message_parts p WHERE p.message_id=m.message_id),0)+
        coalesce((SELECT sum(length(CAST(coalesce(t.input_json,'') AS BLOB))+length(CAST(coalesce(${archivedToolResult},'') AS BLOB))+1024) FROM tool_executions t WHERE t.message_id=m.message_id),0)${attachmentBytes}+
        CASE WHEN m.role='assistant' THEN coalesce((SELECT sum(length(CAST(e.text AS BLOB))+256) FROM subagent_events e WHERE e.delivery_run_id=m.run_id AND e.delivered_step IS NOT NULL),0)+coalesce((SELECT sum(length(CAST(d.payload AS BLOB))+256) FROM command_result_deliveries d WHERE d.run_id=m.run_id AND d.source='observation'),0)${steerBytes} ELSE 0 END),0) bytes
        FROM messages m WHERE m.session_id=? AND m.sequence>? AND m.sequence<? AND ${modelMessagePredicate(db, 'm')}`,
        )
        .get(...toolResultProjection(String(r.session_id)), String(r.session_id), after, before)!;
      const oldest = db
        .prepare(
          `SELECT max(sequence) sequence FROM (SELECT m.sequence,m.role,m.status,r.status run_status FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id WHERE m.session_id=? AND m.sequence>? AND m.sequence<? AND ${modelMessagePredicate(db, 'm')} ORDER BY m.sequence LIMIT 100) WHERE role='assistant' AND status<>'partial' AND run_status<>'running'`,
        )
        .get(String(r.session_id), after, before);
      return {
        bytes: Number(row.bytes),
        messageCount: Number(row.n),
        oldestThroughSequence:
          oldest?.sequence === null || !oldest ? null : Number(oldest.sequence),
      };
    },
    getContextArchiveHead({ runId }) {
      return head(String(run(runId).session_id));
    },
    prepareContextArchive(input) {
      return transact(() => {
        const r = run(input.runId);
        const sessionId = String(r.session_id);
        const expected = integer(input.expectedThroughSequence);
        const target = integer(input.throughSequence, 1);
        if (!input.ruleVersion || input.ruleVersion.length > 128)
          fail('context-archive-input', '归档规则版本无效');
        if (legacyThrough(sessionId) !== expected)
          fail('context-archive-conflict', '会话压缩边界已变化');
        const priorHead = head(sessionId);
        const existing = db
          .prepare(
            "SELECT payload FROM context_archive_jobs WHERE session_id=? AND model_visible=1 AND status<>'published' AND expected_through=? AND through_sequence<=? AND json_extract(payload,'$.ruleVersion')=? AND json_extract(payload,'$.previousRootPageId') IS ? ORDER BY through_sequence,job_id LIMIT 1",
          )
          .get(sessionId, expected, target, input.ruleVersion, priorHead?.rootPageId ?? null);
        if (existing) {
          const j = JSON.parse(String(existing.payload)) as StoredJob;
          checkBoundary(j, r);
          if (j.ownerRunId !== input.runId) {
            if (
              db.prepare("SELECT 1 FROM runs WHERE run_id=? AND status='running'").get(j.ownerRunId)
            )
              fail('context-archive-busy', '归档仍被其他运行占用');
            j.ownerRunId = input.runId;
            j.generation++;
            saveJob(j);
          }
          return publicJob(j);
        }
        const fromSequence = priorHead?.throughSequence ?? 0;
        if (target <= expected || target <= fromSequence)
          fail('context-archive-boundary', '归档边界必须前进');
        const j: StoredJob = {
          jobId: `archive_${randomUUID().replaceAll('-', '')}`,
          sessionId,
          ownerRunId: input.runId,
          generation: 1,
          ruleVersion: input.ruleVersion,
          status: 'freezing',
          fromSequence,
          throughSequence: target,
          expectedThroughSequence: expected,
          previousRootPageId: priorHead?.rootPageId ?? null,
          sourceHash: null,
          chunkCount: 0,
          sourceBytes: 0,
          pageCount: 0,
          createdAt: Date.now(),
          lastMessageSequence: fromSequence,
          lastRecordKey: '',
          recordOffset: 0,
          rollingHash: hash('context-archive-v1'),
        };
        checkBoundary(j, r);
        db.prepare(
          'INSERT INTO context_archive_jobs(job_id,session_id,owner_run_id,generation,status,expected_through,through_sequence,payload) VALUES(?,?,?,?,?,?,?,?)',
        ).run(
          j.jobId,
          sessionId,
          input.runId,
          j.generation,
          j.status,
          expected,
          target,
          JSON.stringify(j),
        );
        return publicJob(j);
      });
    },
    freezeContextArchive(lease) {
      return transact(() => {
        const j = storedJob(lease);
        if (j.status !== 'freezing') return publicJob(j);
        for (let count = 0; count < 16;) {
          let record = db
            .prepare(
              `SELECT * FROM context_archive_records WHERE job_id=? AND record_key${j.recordOffset ? '>=' : '>'}? ORDER BY record_key LIMIT 1`,
            )
            .get(j.jobId, j.lastRecordKey);
          if (!record) {
            const message = db
              .prepare(
                `SELECT m.message_id,m.session_id,m.run_id,m.sequence,m.role,m.status,m.revision FROM messages m JOIN runs r ON r.run_id=m.run_id AND r.session_id=m.session_id WHERE m.session_id=? AND m.sequence>? AND m.sequence<=? AND m.status<>'partial' AND r.status<>'running' AND ${modelMessagePredicate(db, 'm')} ORDER BY m.sequence LIMIT 1`,
              )
              .get(j.sessionId, j.lastMessageSequence, j.throughSequence);
            if (!message) {
              if (j.lastMessageSequence !== j.throughSequence)
                fail('context-archive-source', '冻结来源出现缺口');
              j.status = 'ready';
              j.sourceHash = j.rollingHash;
              break;
            }
            if (
              Number(message.sequence) !== j.lastMessageSequence + 1 &&
              Number(
                db
                  .prepare(
                    `SELECT count(*) n FROM messages WHERE session_id=? AND sequence>? AND sequence<? AND NOT (${modelMessagePredicate(db)})`,
                  )
                  .get(j.sessionId, j.lastMessageSequence, Number(message.sequence))!.n,
              ) !==
                Number(message.sequence) - j.lastMessageSequence - 1
            )
              fail('context-archive-source', '冻结来源出现缺口');
            addMessageRecords(j, message);
            record = db
              .prepare(
                'SELECT * FROM context_archive_records WHERE job_id=? AND record_key>? ORDER BY record_key LIMIT 1',
              )
              .get(j.jobId, j.lastRecordKey);
            if (!record) fail('context-archive-source', '消息缺少可归档记录');
          }
          const query = source(record, j.sessionId);
          const piece = db
            .prepare(
              `SELECT substr(CAST(value AS BLOB),?,8192) bytes,length(CAST(value AS BLOB)) size FROM (${query.sql})`,
            )
            .get(j.recordOffset + 1, ...query.args);
          if (!piece || Number(piece.size) !== Number(record.source_length))
            fail('context-archive-source-changed', '原始记录在冻结期间发生变化');
          const bytes = new Uint8Array(piece.bytes as Uint8Array);
          let text = '';
          let consumed = bytes.byteLength;
          const decoder = new TextDecoder('utf-8', { fatal: true });
          for (let trim = 0; trim < 4; trim++) {
            try {
              consumed = bytes.byteLength - trim;
              text = decoder.decode(bytes.subarray(0, consumed));
              break;
            } catch {
              /* A final UTF-8 code point can straddle the byte batch. */
            }
          }
          if (!text || consumed < 1) fail('context-archive-source', '原始文本无法按完整字符冻结');
          const origin = {
            ...JSON.parse(String(record.origin)),
            offset: j.recordOffset,
          } as ContextArchiveOrigin;
          const chunkId = `${j.jobId}_c${j.chunkCount}`;
          const digest = hash(text);
          db.prepare('INSERT INTO context_archive_chunks VALUES(?,?,?,?,?,?,?)').run(
            chunkId,
            j.jobId,
            j.sessionId,
            j.chunkCount,
            text,
            digest,
            JSON.stringify(origin),
          );
          j.rollingHash = hash(j.rollingHash + JSON.stringify(origin) + digest);
          j.chunkCount++;
          j.sourceBytes += consumed;
          count++;
          if (j.sourceBytes > 32 * 1024 * 1024) fail('context-archive-limit', '归档原文超过32 MiB');
          j.lastRecordKey = String(record.record_key);
          j.recordOffset += consumed;
          if (j.recordOffset === Number(record.source_length)) j.recordOffset = 0;
        }
        saveJob(j);
        return publicJob(j);
      });
    },
    listContextArchiveChunks(input) {
      const j = storedJob(input);
      const size = integer(input.limit ?? 16, 1, 32);
      const after = integer(input.afterOrdinal ?? -1, -1);
      const rows = db
        .prepare(
          'SELECT * FROM context_archive_chunks WHERE job_id=? AND session_id=? AND ordinal>? ORDER BY ordinal LIMIT ?',
        )
        .all(j.jobId, j.sessionId, after, size + 1);
      const items = rows.slice(0, size).map((r): ContextArchiveChunk => ({
        chunkId: String(r.chunk_id),
        jobId: j.jobId,
        ordinal: Number(r.ordinal),
        text: String(r.content),
        hash: String(r.hash),
        origin: JSON.parse(String(r.origin)),
      }));
      return { items, nextOrdinal: rows.length > size ? items.at(-1)!.ordinal : null };
    },
    listContextArchivePages(input) {
      const j = storedJob(input);
      const size = integer(input.limit ?? 16, 1, 32);
      const rows = db
        .prepare(
          'SELECT * FROM context_archive_pages WHERE job_id=? AND session_id=? AND page_id>? ORDER BY page_id LIMIT ?',
        )
        .all(j.jobId, j.sessionId, input.cursor ?? '', size + 1);
      const items = rows.slice(0, size).map(pageFrom);
      return { items, nextCursor: rows.length > size ? items.at(-1)!.pageId : null };
    },
    getContextArchivePage(input) {
      const j = storedJob(input);
      const r = db
        .prepare(
          "SELECT p.* FROM context_archive_pages p JOIN context_archive_jobs a ON a.job_id=p.job_id AND a.session_id=p.session_id WHERE p.page_id=? AND p.session_id=? AND a.model_visible=1 AND (p.job_id=? OR (p.page_id=? AND a.status='published'))",
        )
        .get(id(input.pageId), j.sessionId, j.jobId, j.previousRootPageId);
      return r ? pageFrom(r) : null;
    },
    beginContextArchiveAttempt(input) {
      return transact(() => {
        const j = storedJob(input);
        if (j.status !== 'ready') fail('context-archive-state', '来源未冻结或任务已经发布');
        id(input.pageId);
        id(input.attemptId);
        integer(input.level, 0, 1000000);
        if (
          !input.title.trim() ||
          input.title.length > 160 ||
          !input.modelId ||
          input.modelId.length > 256 ||
          !input.inputs.length ||
          input.inputs.length > 64
        )
          fail('context-archive-input', '页面或请求输入无效');
        for (const ref of input.inputs) {
          if (ref.kind !== 'chunk' && ref.kind !== 'page')
            fail('context-archive-input', '来源类型无效');
          const sourceValue = loadInput(j, ref);
          if (
            (input.level === 0 && ref.kind !== 'chunk') ||
            (input.level > 0 && (ref.kind !== 'page' || input.level <= sourceValue.level))
          )
            fail('context-archive-level', '归档页层级或来源关系无效');
        }
        const inputHash = hash(
          JSON.stringify({ title: input.title, level: input.level, inputs: input.inputs }),
        );
        const existing = db
          .prepare('SELECT * FROM context_archive_pages WHERE page_id=?')
          .get(input.pageId);
        if (existing) {
          if (
            existing.session_id !== j.sessionId ||
            existing.job_id !== j.jobId ||
            existing.input_hash !== inputHash
          )
            fail('context-archive-conflict', '页面身份被用于不同输入');
          return pageFrom(existing);
        }
        if (j.pageCount >= 8192) fail('context-archive-limit', '归档页数量超过8192');
        const plan: ContextArchivePagePlan = {
          runId: input.runId,
          jobId: input.jobId,
          generation: input.generation,
          pageId: input.pageId,
          title: input.title,
          level: input.level,
          inputs: input.inputs,
        };
        db.prepare(
          "INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at) VALUES(?,?,?,?,'requesting',?)",
        ).run(input.attemptId, j.sessionId, input.runId, input.modelId, Date.now());
        db.prepare('INSERT INTO context_archive_attempts VALUES(?,?,?,?,?,?,?,?)').run(
          input.attemptId,
          j.sessionId,
          j.jobId,
          input.runId,
          input.generation,
          input.pageId,
          inputHash,
          JSON.stringify(plan),
        );
        return null;
      });
    },
    saveContextArchivePage(input) {
      return transact(() => {
        const j = storedJob(input);
        if (j.status !== 'ready') fail('context-archive-state', '归档任务已经发布');
        const a = db
          .prepare(
            'SELECT x.*,a.status FROM context_archive_attempts x JOIN context_compaction_attempts a ON a.attempt_id=x.attempt_id AND a.session_id=x.session_id WHERE x.attempt_id=? AND x.job_id=? AND x.session_id=? AND x.run_id=? AND x.generation=?',
          )
          .get(id(input.attemptId), j.jobId, j.sessionId, input.runId, input.generation);
        if (!a) fail('context-archive-attempt', '真实归档请求不存在或已过期');
        const existing = db
          .prepare('SELECT * FROM context_archive_pages WHERE attempt_id=? AND session_id=?')
          .get(input.attemptId, j.sessionId);
        if (existing) {
          if (existing.content !== input.content)
            fail('context-archive-conflict', '成功请求不能改写页面');
          return pageFrom(existing);
        }
        if (a.status !== 'requesting') fail('context-archive-attempt', '归档请求已结束');
        if (!input.content.trim() || Buffer.byteLength(input.content) > 8192)
          fail('context-archive-limit', '页面为空或超过8 KiB');
        const plan = JSON.parse(String(a.plan)) as ContextArchivePagePlan;
        for (const ref of plan.inputs) loadInput(j, ref);
        const now = Date.now();
        const digest = hash(input.content);
        db.prepare('INSERT INTO context_archive_pages VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
          plan.pageId,
          j.jobId,
          j.sessionId,
          plan.title,
          plan.level,
          input.content,
          digest,
          String(a.input_hash),
          JSON.stringify(plan.inputs),
          input.attemptId,
          now,
        );
        db.prepare(
          "UPDATE context_compaction_attempts SET status='succeeded',finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=? AND status='requesting'",
        ).run(now, ...usageValues(input.usage), input.attemptId);
        j.pageCount++;
        saveJob(j);
        return pageFrom(
          db
            .prepare('SELECT * FROM context_archive_pages WHERE page_id=? AND session_id=?')
            .get(plan.pageId, j.sessionId)!,
        );
      });
    },
    failContextArchiveAttempt(input) {
      transact(() => {
        const r = run(input.runId, false);
        if (!['failed', 'cancelled'].includes(input.status))
          fail('context-archive-input', '请求失败状态无效');
        const a = db
          .prepare(
            'SELECT attempt_id FROM context_archive_attempts WHERE attempt_id=? AND job_id=? AND session_id=? AND run_id=? AND generation=?',
          )
          .get(
            id(input.attemptId),
            id(input.jobId),
            String(r.session_id),
            input.runId,
            input.generation,
          );
        if (!a) fail('context-archive-attempt', '归档请求不属于当前运行');
        db.prepare(
          "UPDATE context_compaction_attempts SET status=?,finished_at=?,input_tokens=?,output_tokens=?,reasoning_tokens=?,cache_read_tokens=?,cache_write_tokens=?,total_tokens=? WHERE attempt_id=? AND status='requesting'",
        ).run(input.status, Date.now(), ...usageValues(input.usage), input.attemptId);
      });
    },
    publishContextArchive(input) {
      return transact(() => {
        const j = storedJob(input);
        const current = head(j.sessionId);
        if (
          j.status === 'published' &&
          current?.jobId === j.jobId &&
          current.rootPageId === input.rootPageId
        ) {
          completeContextCompactionProgress(db, input.runId, j.jobId);
          return current;
        }
        if (
          j.status !== 'ready' ||
          legacyThrough(j.sessionId) !== j.expectedThroughSequence ||
          (current?.rootPageId ?? null) !== j.previousRootPageId
        )
          fail('context-archive-conflict', '发布头或压缩边界已变化');
        checkBoundary(j, run(input.runId));
        const root = db
          .prepare(
            'SELECT * FROM context_archive_pages WHERE page_id=? AND job_id=? AND session_id=? AND level>0',
          )
          .get(id(input.rootPageId), j.jobId, j.sessionId);
        if (!root) fail('context-archive-root', '归档缺少有效的上层根页');
        const pending = [String(root.page_id)];
        const visited = new Set<string>();
        const chunkRanges = new Map<string, ContextArchiveInput[]>();
        const pageRanges = new Map<string, ContextArchiveInput[]>();
        while (pending.length) {
          const pageId = pending.pop()!;
          if (visited.has(pageId)) continue;
          visited.add(pageId);
          if (visited.size > 8193) fail('context-archive-limit', '归档关系超过上限');
          if (pageId === j.previousRootPageId) continue;
          const p = db
            .prepare(
              'SELECT p.inputs,p.level,a.status FROM context_archive_pages p JOIN context_compaction_attempts a ON a.attempt_id=p.attempt_id AND a.session_id=p.session_id WHERE p.page_id=? AND p.job_id=? AND p.session_id=?',
            )
            .get(pageId, j.jobId, j.sessionId);
          if (!p || p.status !== 'succeeded')
            fail('context-archive-coverage', '页面缺少成功请求证明');
          for (const ref of JSON.parse(String(p.inputs)) as ContextArchiveInput[]) {
            const entity = loadInput(j, ref);
            if (ref.kind === 'page') {
              if (entity.level >= Number(p.level)) fail('context-archive-level', '页面关系形成环');
              pageRanges.set(ref.id, [...(pageRanges.get(ref.id) ?? []), ref]);
              pending.push(ref.id);
            } else chunkRanges.set(ref.id, [...(chunkRanges.get(ref.id) ?? []), ref]);
          }
        }
        for (const c of db
          .prepare(
            'SELECT chunk_id,content FROM context_archive_chunks WHERE job_id=? AND session_id=?',
          )
          .iterate(j.jobId, j.sessionId)) {
          if (!covers(String(c.content).length, chunkRanges.get(String(c.chunk_id)) ?? []))
            fail('context-archive-coverage', '原文范围尚未完整整理');
        }
        for (const [pageId, ranges] of pageRanges) {
          const entity = loadInput(j, ranges[0]!);
          if (!covers(entity.text.length, ranges))
            fail('context-archive-coverage', `子页${pageId}未完整提供`);
        }
        if (j.previousRootPageId && !pageRanges.has(j.previousRootPageId))
          fail('context-archive-coverage', '新根页未包含前序归档入口');
        const previous = db
          .prepare('SELECT revision FROM context_archive_heads WHERE session_id=?')
          .get(j.sessionId);
        const revision = Number(previous?.revision ?? 0) + 1;
        db.prepare(
          'INSERT INTO context_archive_heads VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET job_id=excluded.job_id,root_page_id=excluded.root_page_id,through_sequence=excluded.through_sequence,revision=excluded.revision',
        ).run(j.sessionId, j.jobId, input.rootPageId, j.throughSequence, revision);
        db.prepare(
          'INSERT INTO context_compactions(session_id,through_sequence,summary,run_id,created_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET through_sequence=excluded.through_sequence,summary=excluded.summary,run_id=excluded.run_id,created_at=excluded.created_at',
        ).run(j.sessionId, j.throughSequence, String(root.content), input.runId, Date.now());
        if (summaryProjectionVersion)
          db.prepare(
            'UPDATE context_compactions SET model_history_version=1 WHERE session_id=?',
          ).run(j.sessionId);
        j.status = 'published';
        saveJob(j);
        completeContextCompactionProgress(db, input.runId, j.jobId);
        return head(j.sessionId)!;
      });
    },
    queryContextArchive(input) {
      const r = run(input.runId);
      const sessionId = String(r.session_id);
      const published = head(sessionId);
      const publicHead = published
        ? {
            jobId: published.jobId,
            rootPageId: published.rootPageId,
            throughSequence: published.throughSequence,
            revision: published.revision,
          }
        : null;
      const result: ContextArchiveQueryResult = { action: input.action, head: publicHead };
      if (input.action === 'read') {
        integer(input.maxBytes ?? 4096, 256, 8192);
        const isPage = input.target === 'page';
        if (!isPage && input.target !== 'source') fail('context-archive-input', '读取类型无效');
        const table = isPage ? 'context_archive_pages' : 'context_archive_chunks';
        const key = isPage ? 'page_id' : 'chunk_id';
        const entity = db
          .prepare(
            `SELECT p.* FROM ${table} p JOIN context_archive_jobs j ON j.job_id=p.job_id AND j.session_id=p.session_id WHERE p.${key}=? AND p.session_id=? AND j.status='published' AND j.model_visible=1`,
          )
          .get(id(input.id), sessionId);
        if (!entity) fail('context-archive-scope', '归档内容不存在或不可访问');
        const content = String(entity.content);
        const start = integer(input.start ?? 0);
        const slice = sliceText(content, start, input.maxBytes ?? 4096);
        result.entry = {
          id: input.id,
          kind: isPage ? 'page' : 'source',
          title: isPage ? String(entity.title) : `原文块 ${Number(entity.ordinal) + 1}`,
          length: content.length,
          ...(isPage ? { level: Number(entity.level) } : {}),
        };
        Object.assign(result, slice, { start });
        if (!isPage) result.origin = JSON.parse(String(entity.origin));
        else {
          const signature = hash(JSON.stringify([sessionId, publicHead, input.id, 'references']));
          const after = Number(parseCursor(input.referencesCursor, signature) || 0);
          integer(after);
          const refs = JSON.parse(String(entity.inputs)) as ContextArchiveInput[];
          const referencesLimit = integer(input.referencesLimit ?? 8, 1, 8);
          if (after > refs.length) fail('context-archive-cursor', '引用游标超出范围');
          result.references = refs.slice(after, after + referencesLimit);
          result.nextReferencesCursor =
            after + referencesLimit < refs.length
              ? cursor(signature, String(after + referencesLimit))
              : null;
        }
      } else {
        if (input.action !== 'list' && input.action !== 'search')
          fail('context-archive-input', '归档查询操作无效');
        const size = integer(input.limit ?? 8, 1, 20);
        const query = input.action === 'search' ? input.query.trim() : '';
        if (input.action === 'search' && (!query || query.length > 256))
          fail('context-archive-input', '搜索词无效');
        const signature = hash(JSON.stringify([sessionId, publicHead, input.action, query]));
        const after = parseCursor(input.cursor, signature);
        result.items = [];
        let scanned = 0;
        let bytes = 0;
        let last = after;
        let more = false;
        outer: for (const kind of input.action === 'search' ? ['page', 'source'] : ['page']) {
          const prefix = kind === 'page' ? 'p:' : 's:';
          if (after && after.slice(0, 2) > prefix) continue;
          const afterId = after.startsWith(prefix) ? after.slice(2) : '';
          const table = kind === 'page' ? 'context_archive_pages' : 'context_archive_chunks';
          const key = kind === 'page' ? 'page_id' : 'chunk_id';
          const title = kind === 'page' ? 'p.title' : "'原文块 '||(p.ordinal+1)";
          const level = kind === 'page' ? 'p.level' : 'NULL';
          // The session/id indexes bound candidate iteration before substring work. No global FTS state is shared.
          const rows = db
            .prepare(
              `SELECT p.${key} id,${title} title,${level} level,length(p.content) char_count,length(CAST(p.content AS BLOB)) byte_count,instr(lower(p.content),lower(?)) hit,substr(p.content,max(1,instr(lower(p.content),lower(?))-60),240) excerpt FROM ${table} p JOIN context_archive_jobs j ON j.job_id=p.job_id AND j.session_id=p.session_id WHERE p.session_id=? AND j.status='published' AND j.model_visible=1 AND p.${key}>? ORDER BY p.${key} LIMIT 201`,
            )
            .iterate(query, query, sessionId, afterId);
          for (const row of rows) {
            if (
              scanned >= 200 ||
              bytes + Number(row.byte_count) > 1024 * 1024 ||
              result.items.length >= size
            ) {
              more = true;
              break outer;
            }
            scanned++;
            bytes += Number(row.byte_count);
            last = prefix + String(row.id);
            if (input.action === 'search' && !Number(row.hit)) continue;
            result.items.push({
              id: String(row.id),
              kind: kind === 'page' ? 'page' : 'source',
              title: String(row.title),
              length: Number(row.char_count),
              ...(row.level === null ? {} : { level: Number(row.level) }),
              ...(input.action === 'search'
                ? { excerpt: sliceText(String(row.excerpt), 0, 320).content }
                : {}),
            });
          }
        }
        result.scanned = scanned;
        result.complete = !more;
        result.nextCursor = more ? cursor(signature, last) : null;
      }
      if (Buffer.byteLength(JSON.stringify(result)) > 15000)
        fail('context-archive-limit', '归档查询结果超过预算，请缩小读取范围');
      return result;
    },
  };
  return methods;
}
