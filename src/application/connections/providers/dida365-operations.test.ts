import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalDida365Write,
  checkDida365Read,
  dida365Origin,
  resolveDida365ToolWrite,
} from './dida365-operations.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

test('Dida365 read whitelist accepts only bounded Open API v1 GET endpoints', () => {
  assert.equal(
    checkDida365Read({
      provider: 'dida365',
      url: `${dida365Origin}/open/v1/project`,
      method: 'GET',
    }),
    'search',
  );
  assert.equal(
    checkDida365Read({
      provider: 'dida365',
      url: `${dida365Origin}/open/v1/project/inbox/data`,
      method: 'GET',
    }),
    'children',
  );
  assert.equal(
    checkDida365Read({
      provider: 'dida365',
      url: `${dida365Origin}/open/v1/project/proj_1/task/task_2`,
      method: 'GET',
    }),
    'page',
  );

  for (const invalid of [
    { provider: 'dida365', url: `${dida365Origin}/open/v1/project?foo=1`, method: 'GET' as const },
    { provider: 'dida365', url: `${dida365Origin}/open/v1/task`, method: 'GET' as const },
    {
      provider: 'dida365',
      url: `${dida365Origin}/open/v1/project`,
      method: 'GET' as const,
      headers: { Authorization: 'Bearer injected' },
    },
    { provider: 'todoist', url: `${dida365Origin}/open/v1/project`, method: 'GET' as const },
  ]) {
    assert.throws(() => checkDida365Read(invalid), { code: 'connection-invalid-read' });
  }
});

test('Dida365 writes canonicalize key ordering, guard inbox mutations and enforce bodyless deletes', () => {
  const fromTool = resolveDida365ToolWrite(pluginToolName('connectors.dida365', 'create_task'), {
    priority: 5,
    title: '整理周报',
    projectId: 'inbox',
  });
  const fromPlugin = canonicalDida365Write({
    method: 'POST',
    path: '/open/v1/task',
    body: {
      projectId: 'inbox',
      title: '整理周报',
      priority: 5,
    },
  });
  assert.equal(fromTool.hash, fromPlugin.hash);
  assert.equal(fromTool.bodyText, fromPlugin.bodyText);

  const completeTool = resolveDida365ToolWrite(
    pluginToolName('connectors.dida365', 'complete_task'),
    { projectId: 'inbox', taskId: 'task_1' },
  );
  const completeWire = canonicalDida365Write({
    method: 'POST',
    path: '/open/v1/project/inbox/task/task_1/complete',
  });
  assert.equal(completeTool.hash, completeWire.hash);
  assert.equal(completeTool.bodyText, undefined);

  assert.throws(
    () =>
      resolveDida365ToolWrite(pluginToolName('connectors.dida365', 'delete_project'), {
        projectId: 'inbox',
      }),
    { code: 'connection-invalid-write' },
  );
  assert.throws(
    () =>
      canonicalDida365Write({
        method: 'POST',
        path: '/open/v1/task/task_1',
        body: { id: 'other', projectId: 'inbox', title: 'Mismatch' },
      }),
    { code: 'connection-invalid-write' },
  );
  assert.throws(
    () =>
      canonicalDida365Write({
        method: 'DELETE',
        path: '/open/v1/project/inbox/task/task_1',
        body: {},
      }),
    { code: 'connection-invalid-write' },
  );
});
