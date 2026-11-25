import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalTodoistWrite,
  checkTodoistRead,
  resolveTodoistToolWrite,
  todoistOrigin,
} from './todoist-operations.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

test('Todoist read whitelist accepts only bounded v1 GET endpoints', () => {
  assert.equal(
    checkTodoistRead({
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/tasks?project_id=proj_1&limit=20`,
      method: 'GET',
    }),
    'search',
  );
  assert.equal(
    checkTodoistRead({
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/tasks/filter?query=today%20%7C%20overdue&limit=10`,
      method: 'GET',
    }),
    'search',
  );
  assert.equal(
    checkTodoistRead({
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/tasks/task_123`,
      method: 'GET',
    }),
    'page',
  );
  assert.equal(
    checkTodoistRead({
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/comments?task_id=task_123&limit=15`,
      method: 'GET',
    }),
    'children',
  );

  for (const invalid of [
    { provider: 'todoist', url: `${todoistOrigin}/rest/v2/tasks`, method: 'GET' as const },
    { provider: 'todoist', url: `${todoistOrigin}/api/v1/tasks?limit=100`, method: 'GET' as const },
    { provider: 'todoist', url: `${todoistOrigin}/api/v1/comments`, method: 'GET' as const },
    {
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/comments?task_id=1&project_id=2`,
      method: 'GET' as const,
    },
    {
      provider: 'todoist',
      url: `${todoistOrigin}/api/v1/tasks`,
      method: 'GET' as const,
      headers: { Authorization: 'Bearer injected' },
    },
    { provider: 'notion', url: `${todoistOrigin}/api/v1/tasks`, method: 'GET' as const },
  ]) {
    assert.throws(() => checkTodoistRead(invalid), { code: 'connection-invalid-read' });
  }
});

test('Todoist writes canonicalize key ordering and enforce bodyless close/reopen/delete', () => {
  const fromTool = resolveTodoistToolWrite(pluginToolName('connectors.todoist', 'create_task'), {
    priority: 4,
    content: 'Ship connector',
    labels: ['work', 'urgent'],
  });
  const fromPlugin = canonicalTodoistWrite({
    method: 'POST',
    path: '/api/v1/tasks',
    body: {
      labels: ['work', 'urgent'],
      content: 'Ship connector',
      priority: 4,
    },
  });
  assert.equal(fromTool.hash, fromPlugin.hash);
  assert.equal(fromTool.bodyText, fromPlugin.bodyText);

  const closeTool = resolveTodoistToolWrite(pluginToolName('connectors.todoist', 'complete_task'), {
    taskId: 'task_99',
  });
  const closeWire = canonicalTodoistWrite({
    method: 'POST',
    path: '/api/v1/tasks/task_99/close',
  });
  assert.equal(closeTool.hash, closeWire.hash);
  assert.equal(closeTool.body, undefined);
  assert.equal(closeTool.bodyText, undefined);

  const deleteTool = resolveTodoistToolWrite(pluginToolName('connectors.todoist', 'delete_task'), {
    taskId: 'task_99',
  });
  assert.equal(deleteTool.method, 'DELETE');
  assert.equal(deleteTool.bodyText, undefined);

  assert.throws(
    () =>
      canonicalTodoistWrite({
        method: 'POST',
        path: '/api/v1/tasks/task_99/close',
        body: {},
      }),
    { code: 'connection-invalid-write' },
  );
  assert.throws(
    () =>
      resolveTodoistToolWrite(pluginToolName('connectors.todoist', 'update_task'), {
        taskId: 'task_99',
      }),
    { code: 'connection-invalid-write' },
  );
});
