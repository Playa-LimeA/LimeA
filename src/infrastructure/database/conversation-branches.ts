import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type {
  ConversationBranchSource,
  ConversationBranchStore,
} from '../../application/ports/conversation-branch-store.ts';
import type { SessionSummary } from '../../application/ports/conversation-store.ts';
import { fail } from './errors.ts';
import { modelMessagePredicate } from './conversation-command-messages.ts';

const id = z.string().min(1).max(128);
const branchInput = z
  .object({
    sessionId: id,
    messageId: id,
    branchSessionId: id,
    title: z.string().trim().min(1).max(256),
  })
  .strict();

type SyncConversationBranchStore = {
  [Key in keyof ConversationBranchStore]: (
    ...args: Parameters<ConversationBranchStore[Key]>
  ) => Awaited<ReturnType<ConversationBranchStore[Key]>>;
};

/**
 * 分支对话的复制与继承读取授权。
 *
 * 复制只追加分支自己的会话、运行、消息、分块和图片快照行；工具执行、模型尝试和图片对象
 * 按标识共享且不改归属。整个复制在一个事务中完成，失败时不会留下半段历史的会话。
 */
export function createConversationBranchRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
  getSession: (sessionId: string) => SessionSummary | null,
): SyncConversationBranchStore {
  const columnsOf = (table: string) =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String(row['name']));
  /** 复制一行：替换列取占位参数，其余列原样从来源行读取。 */
  const copyRows = (
    table: string,
    replaced: readonly string[],
    where: string,
    values: SQLInputValue[],
    whereValues: SQLInputValue[],
  ) => {
    const columns = columnsOf(table);
    const select = columns.map((column) => (replaced.includes(column) ? '?' : `"${column}"`));
    const ordered = columns.flatMap((column) => {
      const index = replaced.indexOf(column);
      return index < 0 ? [] : [values[index]!];
    });
    db.prepare(
      `INSERT INTO ${table}(${columns.map((column) => `"${column}"`).join(',')}) SELECT ${select.join(',')} FROM ${table} WHERE ${where}`,
    ).run(...ordered, ...whereValues);
  };
  const exists = (table: string) =>
    Boolean(db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(table));

  function sourceMessageOf(messageId: string): string | null {
    const row = db
      .prepare('SELECT source_message_id FROM conversation_branch_messages WHERE message_id=?')
      .get(messageId);
    return row ? String(row['source_message_id']) : null;
  }
  function sourceRunOf(runId: string): string | null {
    const row = db
      .prepare('SELECT source_run_id FROM conversation_branch_runs WHERE run_id=?')
      .get(runId);
    return row ? String(row['source_run_id']) : null;
  }

  return {
    createConversationBranch(value) {
      const input = branchInput.parse(value);
      if (isTeamGroupSessionId(input.sessionId)) fail('branch-unavailable', '群回复不能分支');
      return transact(() => {
        const previous = db
          .prepare(
            'SELECT source_session_id, source_message_id FROM conversation_branches WHERE session_id=?',
          )
          .get(input.branchSessionId);
        if (previous) {
          if (
            previous['source_session_id'] !== input.sessionId ||
            previous['source_message_id'] !== input.messageId
          )
            fail('session-conflict', '会话标识已用于不同内容');
          return getSession(input.branchSessionId)!;
        }
        if (getSession(input.branchSessionId)) fail('session-conflict', '会话标识已用于不同内容');
        if (!getSession(input.sessionId)) fail('session-missing', '会话不存在');
        const anchor = db
          .prepare(
            `SELECT m.sequence, m.role, m.status, r.status AS run_status, r.output_message_id
             FROM messages m JOIN runs r ON r.run_id=m.run_id
             WHERE m.message_id=? AND m.session_id=? AND ${modelMessagePredicate(db, 'm')}`,
          )
          .get(input.messageId, input.sessionId);
        if (
          !anchor ||
          anchor['role'] !== 'assistant' ||
          anchor['status'] !== 'complete' ||
          anchor['run_status'] === 'running' ||
          anchor['output_message_id'] !== input.messageId
        )
          fail('branch-anchor-invalid', '只能从已完成的助手消息分支');
        const through = Number(anchor['sequence']);
        const runs = db
          .prepare(
            `SELECT r.run_id, r.status, r.input_message_id, r.output_message_id,
                    (SELECT COUNT(*) FROM messages m WHERE m.run_id=r.run_id AND m.session_id=r.session_id AND m.sequence<=?) AS copied,
                    (SELECT COUNT(*) FROM messages m WHERE m.run_id=r.run_id AND m.session_id=r.session_id) AS total,
                    (SELECT MIN(sequence) FROM messages m WHERE m.run_id=r.run_id AND m.session_id=r.session_id) AS first
             FROM runs r WHERE r.session_id=?
               AND EXISTS (SELECT 1 FROM messages m WHERE m.run_id=r.run_id AND m.session_id=r.session_id AND m.sequence<=?)
             ORDER BY first`,
          )
          .all(through, input.sessionId, through);
        for (const run of runs)
          if (run['status'] === 'running' || run['copied'] !== run['total'])
            fail('branch-anchor-invalid', '分支点之前存在未结束的运行');

        const now = Date.now();
        copyRows(
          'sessions',
          [
            'session_id',
            'title',
            'created_at',
            'updated_at',
            'next_sequence',
            'pinned_at',
            'archived_at',
            'is_unread',
          ],
          'session_id=?',
          [input.branchSessionId, input.title, now, now, through + 1, null, null, 0],
          [input.sessionId],
        );
        if (exists('conversation_characters'))
          copyRows(
            'conversation_characters',
            ['session_id'],
            'session_id=?',
            [input.branchSessionId],
            [input.sessionId],
          );

        const messageIds = new Map<string, string>();
        for (const row of db
          .prepare('SELECT message_id FROM messages WHERE session_id=? AND sequence<=?')
          .all(input.sessionId, through))
          messageIds.set(String(row['message_id']), randomUUID());

        for (const run of runs) {
          const sourceRunId = String(run['run_id']);
          const runId = randomUUID();
          copyRows(
            'runs',
            ['run_id', 'session_id', 'input_message_id', 'output_message_id'],
            'run_id=?',
            [
              runId,
              input.branchSessionId,
              messageIds.get(String(run['input_message_id']))!,
              messageIds.get(String(run['output_message_id']))!,
            ],
            [sourceRunId],
          );
          for (const message of db
            .prepare('SELECT message_id FROM messages WHERE run_id=? AND session_id=?')
            .all(sourceRunId, input.sessionId)) {
            const sourceMessageId = String(message['message_id']);
            const messageId = messageIds.get(sourceMessageId)!;
            copyRows(
              'messages',
              ['message_id', 'session_id', 'run_id'],
              'message_id=?',
              [messageId, input.branchSessionId, runId],
              [sourceMessageId],
            );
            if (exists('conversation_command_messages'))
              copyRows(
                'conversation_command_messages',
                ['message_id'],
                'message_id=?',
                [messageId],
                [sourceMessageId],
              );
            copyRows(
              'message_parts',
              ['message_id'],
              'message_id=?',
              [messageId],
              [sourceMessageId],
            );
            db.prepare(
              'INSERT INTO conversation_branch_messages(message_id, source_message_id) VALUES (?,?)',
            ).run(messageId, sourceMessageOf(sourceMessageId) ?? sourceMessageId);
            if (exists('message_input_contexts'))
              copyRows(
                'message_input_contexts',
                ['message_id'],
                'message_id=?',
                [messageId],
                [sourceMessageId],
              );
            if (exists('message_images'))
              copyRows(
                'message_images',
                ['message_id'],
                'message_id=?',
                [messageId],
                [sourceMessageId],
              ); // 附件按消息复制成分支自己的行：新附件 ID、新消息与会话，快照共享且不可变；
            // 省略时间按分叉时刻原样继承，诊断用的省略运行置空，不引用来源会话的运行。
            if (exists('message_attachments'))
              for (const row of db
                .prepare(
                  "SELECT attachment_id FROM message_attachments WHERE message_id=? AND state='bound' ORDER BY ordinal",
                )
                .all(sourceMessageId))
                db.prepare(
                  `INSERT INTO message_attachments(attachment_id,state,session_id,message_id,ordinal,kind,name,media_type,bytes,image_json,text_content,omitted_at,omitted_by_run_id,created_at)
                   SELECT ?,'bound',?,?,ordinal,kind,name,media_type,bytes,image_json,text_content,omitted_at,NULL,?
                     FROM message_attachments WHERE attachment_id=?`,
                ).run(
                  randomUUID(),
                  input.branchSessionId,
                  messageId,
                  now,
                  String(row['attachment_id']),
                );
          }
          for (const table of ['run_characters', 'run_origins'])
            if (exists(table)) copyRows(table, ['run_id'], 'run_id=?', [runId], [sourceRunId]);
          if (exists('run_step_checkpoints'))
            db.prepare(
              `INSERT INTO run_step_checkpoints(run_id,session_id,through_part_ordinal,summary,policy_version,attempt_id,created_at)
               SELECT ?,?,through_part_ordinal,summary,policy_version,NULL,? FROM run_step_checkpoints WHERE run_id=?`,
            ).run(runId, input.branchSessionId, now, sourceRunId);
          db.prepare(
            'INSERT INTO conversation_branch_runs(run_id, session_id, source_run_id) VALUES (?,?,?)',
          ).run(runId, input.branchSessionId, sourceRunOf(sourceRunId) ?? sourceRunId);
        }

        // 来源当时对继承图片的预算省略一并带入，分支的模型输入与分叉时一致。
        db.prepare(
          `INSERT OR IGNORE INTO conversation_branch_image_omissions(session_id, execution_id, omitted_by_run_id, created_at)
           SELECT ?, o.execution_id, NULL, ? FROM (
             SELECT execution_id FROM image_context_omissions WHERE session_id=?
             UNION SELECT execution_id FROM conversation_branch_image_omissions WHERE session_id=?
           ) o
           WHERE EXISTS (
             SELECT 1 FROM message_parts p JOIN messages m ON m.message_id=p.message_id
             WHERE m.session_id=? AND p.tool_execution_id=o.execution_id
           )`,
        ).run(input.branchSessionId, now, input.sessionId, input.sessionId, input.branchSessionId);

        // 继承分叉时已生效的压力裁剪标记；来源会话之后新增的标记不影响分支。
        if (exists('tool_result_model_prunes'))
          db.prepare(
            `INSERT OR IGNORE INTO tool_result_model_prunes(session_id, execution_id, policy_version, created_at)
             SELECT ?, p.execution_id, p.policy_version, ?
             FROM tool_result_model_prunes p
             WHERE p.session_id=?
               AND EXISTS (
                 SELECT 1 FROM message_parts mp JOIN messages m ON m.message_id=mp.message_id
                 WHERE m.session_id=? AND mp.tool_execution_id=p.execution_id
               )`,
          ).run(input.branchSessionId, now, input.sessionId, input.branchSessionId);

        db.prepare(
          `INSERT INTO conversation_branches(session_id, source_session_id, source_message_id, source_sequence, created_at)
           VALUES (?,?,?,?,?)`,
        ).run(input.branchSessionId, input.sessionId, input.messageId, through, now);
        return getSession(input.branchSessionId)!;
      });
    },
    getConversationBranch(sessionId): ConversationBranchSource | null {
      const row = db
        .prepare(
          `SELECT b.source_session_id, b.source_message_id, b.source_sequence, b.created_at, s.title
           FROM conversation_branches b LEFT JOIN sessions s ON s.session_id=b.source_session_id
           WHERE b.session_id=?`,
        )
        .get(id.parse(sessionId));
      if (!row) return null;
      return {
        sourceSessionId: String(row['source_session_id']),
        sourceMessageId: String(row['source_message_id']),
        sourceSequence: Number(row['source_sequence']),
        sourceTitle: row['title'] == null ? null : String(row['title']),
        createdAt: Number(row['created_at']),
      };
    },
    getBranchSourceRun(runId) {
      return sourceRunOf(id.parse(runId));
    },
    canSessionReadRun(value) {
      const input = z.object({ sessionId: id, runId: id }).strict().parse(value);
      return Boolean(
        db
          .prepare(
            `SELECT 1 FROM runs WHERE run_id=? AND session_id=?
             UNION ALL
             SELECT 1 FROM conversation_branch_runs WHERE session_id=? AND source_run_id=?
             LIMIT 1`,
          )
          .get(input.runId, input.sessionId, input.sessionId, input.runId),
      );
    },
  };
}
