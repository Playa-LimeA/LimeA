import type { DatabaseSync } from 'node:sqlite';
import type { TodoDraft, TodoStore } from '../../harness/ports/todo-store.ts';
import {
  TODO_CONTENT_MAX_CHARS,
  TODO_MAX_ITEMS,
  todoIdForOrdinal,
  type TodoItem,
  type TodoState,
} from '../../shared/contracts/tools/todo.ts';

/**
 * 会话待办的读写。
 *
 * 与 QuestionStore 等一样返回同步值：端口声明的是 Promise，
 * 这里是工作线程里的同步实现，由客户端负责包装。
 */
type SyncTodoStore = {
  [Key in keyof TodoStore]: (
    ...args: Parameters<TodoStore[Key]>
  ) => Awaited<ReturnType<TodoStore[Key]>>;
};

export function createTodoRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncTodoStore {
  // 旧库（迁移未跑到 0029）里没有这张表；宁可按空列表处理，也不要让面板整个报错。
  const exists = () =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_todos'").get());

  function list(sessionId: string): TodoItem[] {
    if (!exists()) return [];
    const rows = db
      .prepare(
        'SELECT ordinal, content, state FROM session_todos WHERE session_id = ? ORDER BY ordinal ASC',
      )
      .all(sessionId) as unknown as { ordinal: number; content: string; state: TodoState }[];
    return rows.map((row) => ({
      id: todoIdForOrdinal(row.ordinal),
      content: row.content,
      state: row.state,
    }));
  }

  return {
    listSessionTodos(sessionId: string) {
      return list(sessionId);
    },
    replaceSessionTodos(input: { sessionId: string; items: readonly TodoDraft[] }) {
      // 契约层已经限过条数与长度，这里再收一次口，避免别的调用方绕过工具直接写。
      const items = input.items.slice(0, TODO_MAX_ITEMS).map((item) => ({
        content: item.content.slice(0, TODO_CONTENT_MAX_CHARS),
        state: item.state,
      }));
      const now = Date.now();
      return transact(() => {
        db.prepare('DELETE FROM session_todos WHERE session_id = ?').run(input.sessionId);
        const insert = db.prepare(
          'INSERT INTO session_todos (session_id, ordinal, content, state, updated_at) VALUES (?, ?, ?, ?, ?)',
        );
        items.forEach((item, ordinal) => {
          insert.run(input.sessionId, ordinal, item.content, item.state, now);
        });
        return items.map((item, ordinal) => ({
          id: todoIdForOrdinal(ordinal),
          content: item.content,
          state: item.state,
        }));
      });
    },
  };
}
