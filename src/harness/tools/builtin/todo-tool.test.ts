import assert from 'node:assert/strict';
import test from 'node:test';
import type { TodoDraft } from '../../ports/todo-store.ts';
import type { TodoItem } from '../../../shared/contracts/tools/todo.ts';
import { createTodoTool } from './todo.ts';

function fakeStore() {
  const calls: { sessionId: string; items: readonly TodoDraft[] }[] = [];
  return {
    calls,
    store: {
      replaceSessionTodos(input: { sessionId: string; items: readonly TodoDraft[] }) {
        calls.push(input);
        const items: TodoItem[] = input.items.map((item, index) => ({
          id: `t${index + 1}`,
          content: item.content,
          state: item.state,
        }));
        return Promise.resolve(items);
      },
      listSessionTodos() {
        return Promise.resolve([] as TodoItem[]);
      },
    },
  };
}

const scope = { workspaceRoot: 'E:/repo', signal: new AbortController().signal, sessionId: 's1' };

test('整表替换：状态词在工具边界转成存储用的三态', async () => {
  const { calls, store } = fakeStore();
  const tool = createTodoTool(store);

  const result = await tool.execute(
    {
      items: [
        { content: '看代码', status: 'completed' },
        { content: '写实现', status: 'in_progress' },
        { content: '补测试', status: 'pending' },
      ],
    },
    scope,
  );

  assert.deepEqual(
    calls[0]?.items.map((item) => item.state),
    ['done', 'active', 'pending'],
  );
  assert.equal(calls[0]?.sessionId, 's1');
  assert.deepEqual(result, {
    type: 'todo',
    items: [
      { id: 't1', content: '看代码', state: 'done' },
      { id: 't2', content: '写实现', state: 'active' },
      { id: 't3', content: '补测试', state: 'pending' },
    ],
    summary: { total: 3, pending: 1, active: 1, done: 1 },
  });
});

test('空数组表示清空，不是“什么都不做”', async () => {
  const { calls, store } = fakeStore();
  const result = await createTodoTool(store).execute({ items: [] }, scope);

  assert.deepEqual(calls[0]?.items, []);
  assert.deepEqual(result, {
    type: 'todo',
    items: [],
    summary: { total: 0, pending: 0, active: 0, done: 0 },
  });
});

test('超出上限直接拒绝，不静默截断', async () => {
  const { calls, store } = fakeStore();
  const items = Array.from({ length: 101 }, (_, index) => ({
    content: `任务 ${index}`,
    status: 'pending' as const,
  }));

  await assert.rejects(async () => createTodoTool(store).execute({ items }, scope));
  assert.equal(calls.length, 0);
});

test('缺会话上下文时明确失败，不写到别的会话里', async () => {
  const { calls, store } = fakeStore();
  await assert.rejects(
    async () =>
      createTodoTool(store).execute(
        { items: [{ content: '一条', status: 'pending' }] },
        { workspaceRoot: 'E:/repo', signal: new AbortController().signal },
      ),
    /todo-session-missing/,
  );
  assert.equal(calls.length, 0);
});
