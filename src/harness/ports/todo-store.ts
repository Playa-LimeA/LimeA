import type { TodoItem, TodoState } from '../../shared/contracts/tools/todo.ts';

/**
 * 会话待办的存储端口。
 *
 * 语义和工具一致：整表替换，不做增量。列表很短（最多 TODO_MAX_ITEMS 条），
 * 全量重写的代价远低于维护「删了哪条、改了哪条」的对账。
 */
export interface TodoDraft {
  content: string;
  state: TodoState;
}

export interface TodoStore {
  /** 用 items 整体替换该会话的待办，返回带 id 的结果（顺序与传入一致）。 */
  replaceSessionTodos(input: {
    sessionId: string;
    items: readonly TodoDraft[];
  }): Promise<TodoItem[]>;
  /** 当前会话的待办；没有时返回空数组。 */
  listSessionTodos(sessionId: string): Promise<TodoItem[]>;
}
