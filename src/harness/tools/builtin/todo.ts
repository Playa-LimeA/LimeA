import type { TodoStore } from '../../ports/todo-store.ts';
import type { ToolScope } from '../../ports/tool.ts';
import {
  summarizeTodos,
  todoInputSchema,
  todoInputSchemaForLanguage,
  todoItemsFrom,
  todoResultSchema,
} from '../../../shared/contracts/tools/todo.ts';

/**
 * 会话待办工具。
 *
 * 只写会话自己的状态：不碰磁盘、网络、命令，因此不需要审批（见 tool-permissions）。
 * 语义是整表替换——模型每次给完整列表，省掉「哪条要删」的对账。
 */
export function createTodoTool(store: TodoStore) {
  return {
    name: 'Todo' as const,
    description:
      'Replace the todo list for the current session. Pass the complete list every time; it overwrites the previous one, and an empty array clears it. Use it to plan multi-step work and to keep the user informed of progress: exactly one item should be in_progress at a time. This only touches session state — it does not write files, run commands or browse.',
    descriptionByLanguage: {
      'zh-CN':
        '整体替换当前会话的待办列表。每次都要传完整列表，它会覆盖上一份；传空数组表示清空。用于规划多步骤任务并让用户看到进度：同一时刻应只有一条处于 in_progress。它只改会话状态，不写文件、不执行命令、不联网。',
    },
    inputSchema: todoInputSchema,
    inputSchemaByLanguage: { 'zh-CN': todoInputSchemaForLanguage('zh-CN') },
    async execute(input: unknown, scope: ToolScope) {
      const parsed = todoInputSchema.parse(input);
      const sessionId = scope.sessionId;
      if (!sessionId) throw new Error('todo-session-missing');

      // 状态词映射只做一次，放在契约里，工具和存储都不重复判 in_progress。
      const items = await store.replaceSessionTodos({
        sessionId,
        items: todoItemsFrom(parsed).map(({ content, state }) => ({ content, state })),
      });

      return todoResultSchema.parse({
        type: 'todo',
        items,
        summary: summarizeTodos(items),
      });
    },
  };
}
