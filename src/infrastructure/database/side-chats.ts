import { createMessageInputContexts } from './message-input-contexts.ts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { SessionSummary } from '../../application/ports/conversation-store.ts';
import type {
  SideChat,
  SideChatSourceMessage,
  SideChatStore,
  SideChatTurn,
} from '../../application/ports/side-chat-store.ts';
import { fail } from './errors.ts';
import { modelMessagePredicate } from './conversation-command-messages.ts';

const id = z.string().min(1).max(128);
const sequence = z.number().int().min(0);
const EXCERPT_LENGTH = 120;

type SyncSideChatStore = {
  [Key in keyof SideChatStore]: (
    ...args: Parameters<SideChatStore[Key]>
  ) => Awaited<ReturnType<SideChatStore[Key]>>;
};

function sideChatOf(row: Record<string, unknown>): SideChat {
  return {
    parentSessionId: String(row['parent_session_id']),
    sideSessionId: String(row['side_session_id']),
    createdAt: Number(row['created_at']),
  };
}

/**
 * 侧边聊天的归属与每轮引用记录。
 *
 * 侧聊会话是一条普通会话行（沿用主会话的模式、工作区与权限档位），历史由它自己持有；
 * 主聊内容不复制，每轮按记录的截止序号现读。
 */
export function createSideChatRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
  getSession: (sessionId: string) => SessionSummary | null,
): SyncSideChatStore {
  const inputContexts = createMessageInputContexts(db);
  const columnsOf = (table: string) =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String(row['name']));
  const find = (parentSessionId: string) => {
    const row = db
      .prepare('SELECT * FROM side_chats WHERE parent_session_id=?')
      .get(parentSessionId);
    return row ? sideChatOf(row) : null;
  };

  return {
    ensureSideChat(value) {
      const input = z
        .object({
          parentSessionId: id,
          sideSessionId: id,
          title: z.string().trim().min(1).max(256),
        })
        .strict()
        .parse(value);
      return transact(() => {
        const existing = find(input.parentSessionId);
        if (existing) return existing;
        if (!getSession(input.parentSessionId)) fail('session-missing', '会话不存在');
        if (
          db.prepare('SELECT 1 FROM side_chats WHERE side_session_id=?').get(input.parentSessionId)
        )
          fail('side-chat-unavailable', '侧边对话不能再开侧边对话');
        if (getSession(input.sideSessionId)) fail('session-conflict', '会话标识已用于不同内容');
        const now = Date.now();
        // 复制主会话行：模式、工作区绑定、权限与思考档位跟随主会话，其余状态重置。
        const replaced: Record<string, unknown> = {
          session_id: input.sideSessionId,
          title: input.title,
          preview: '',
          created_at: now,
          updated_at: now,
          next_sequence: 1,
          pinned_at: null,
          archived_at: null,
          is_unread: 0,
        };
        const columns = columnsOf('sessions');
        const values = columns.filter((column) => column in replaced);
        db.prepare(
          `INSERT INTO sessions(${columns.map((column) => `"${column}"`).join(',')})
           SELECT ${columns.map((column) => (column in replaced ? '?' : `"${column}"`)).join(',')}
           FROM sessions WHERE session_id=?`,
        ).run(
          ...values.map((column) => replaced[column] as string | number | null),
          input.parentSessionId,
        );
        db.prepare(
          'INSERT INTO side_chats(parent_session_id, side_session_id, created_at) VALUES (?,?,?)',
        ).run(input.parentSessionId, input.sideSessionId, now);
        return find(input.parentSessionId)!;
      });
    },
    getSideChat(parentSessionId) {
      return find(id.parse(parentSessionId));
    },
    getSideChatParent(sideSessionId) {
      const row = db
        .prepare('SELECT parent_session_id FROM side_chats WHERE side_session_id=?')
        .get(id.parse(sideSessionId));
      return row ? String(row['parent_session_id']) : null;
    },
    resolveSideChatReference(value) {
      const input = z
        .object({ parentSessionId: id, focusMessageId: id.optional() })
        .strict()
        .parse(value);
      if (input.focusMessageId) {
        const row = db
          .prepare(
            `SELECT sequence FROM messages WHERE message_id=? AND session_id=? AND status='complete' AND role IN ('user','assistant') AND ${modelMessagePredicate(db)}`,
          )
          .get(input.focusMessageId, input.parentSessionId);
        if (!row) fail('side-chat-focus-invalid', '只能引用主对话中已完成的消息');
        return {
          parentSessionId: input.parentSessionId,
          focusMessageId: input.focusMessageId,
          throughSequence: Number(row['sequence']),
        };
      }
      const row = db
        .prepare(
          `SELECT MAX(sequence) AS through FROM messages WHERE session_id=? AND role='assistant' AND status='complete' AND ${modelMessagePredicate(db)}`,
        )
        .get(input.parentSessionId);
      return {
        parentSessionId: input.parentSessionId,
        focusMessageId: null,
        throughSequence: Number(row?.['through'] ?? 0),
      };
    },
    recordSideChatTurn(value) {
      const input = z
        .object({
          runId: id,
          sideSessionId: id,
          parentSessionId: id,
          focusMessageId: id.nullable(),
          throughSequence: sequence,
        })
        .strict()
        .parse(value);
      const owner = db
        .prepare('SELECT parent_session_id FROM side_chats WHERE side_session_id=?')
        .get(input.sideSessionId);
      if (!owner || owner['parent_session_id'] !== input.parentSessionId)
        fail('side-chat-unavailable', '侧边对话与主对话不匹配');
      db.prepare(
        `INSERT INTO side_chat_turns(run_id, side_session_id, parent_session_id, focus_message_id, through_sequence, created_at)
         VALUES (?,?,?,?,?,?)`,
      ).run(
        input.runId,
        input.sideSessionId,
        input.parentSessionId,
        input.focusMessageId,
        input.throughSequence,
        Date.now(),
      );
    },
    listSideChatTurns(sideSessionId): SideChatTurn[] {
      return db
        .prepare(
          `SELECT t.*, substr(m.content, 1, ${EXCERPT_LENGTH}) AS excerpt
           FROM side_chat_turns t LEFT JOIN messages m
             ON m.message_id=t.focus_message_id AND m.session_id=t.parent_session_id
           WHERE t.side_session_id=? ORDER BY t.created_at, t.run_id`,
        )
        .all(id.parse(sideSessionId))
        .map((row) => ({
          runId: String(row['run_id']),
          parentSessionId: String(row['parent_session_id']),
          focusMessageId: row['focus_message_id'] == null ? null : String(row['focus_message_id']),
          focusExcerpt: row['excerpt'] == null ? null : String(row['excerpt']),
          throughSequence: Number(row['through_sequence']),
          createdAt: Number(row['created_at']),
        }));
    },
    readSideChatSource(value): SideChatSourceMessage[] {
      const input = z
        .object({
          parentSessionId: id,
          afterSequence: sequence,
          throughSequence: sequence,
          limit: z.number().int().min(1).max(1000),
        })
        .strict()
        .parse(value);
      return db
        .prepare(
          `SELECT message_id, sequence, role, content FROM messages
           WHERE session_id=? AND sequence>? AND sequence<=? AND status='complete'
             AND role IN ('user','assistant') AND content <> ''
             AND ${modelMessagePredicate(db)}
           ORDER BY sequence DESC LIMIT ?`,
        )
        .all(input.parentSessionId, input.afterSequence, input.throughSequence, input.limit)
        .map((row) => ({
          messageId: String(row['message_id']),
          sequence: Number(row['sequence']),
          role: row['role'] === 'user' ? ('user' as const) : ('assistant' as const),
          content: String(row['content']),
          inputContext: inputContexts.read(String(row['message_id'])),
        }));
    },
  };
}
