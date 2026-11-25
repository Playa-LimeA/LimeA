import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { ConnectionError, TODOIST_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

export const todoistOrigin = 'https://api.todoist.com';
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const id = z.string().regex(idPattern);
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cursor = z.string().min(1).max(512).optional();
const limit = z.coerce.number().int().min(1).max(50).optional();

const createTaskBodySchema = z.strictObject({
  content: z.string().trim().min(1).max(2000),
  description: z.string().max(16000).optional(),
  project_id: id.optional(),
  section_id: id.optional(),
  parent_id: id.optional(),
  labels: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  due_string: z.string().trim().min(1).max(256).optional(),
  due_date: dateString.optional(),
  due_datetime: z.string().trim().min(1).max(64).optional(),
  due_lang: z.string().trim().min(2).max(16).optional(),
  deadline_date: dateString.optional(),
});

const updateTaskFields = {
  content: z.string().trim().min(1).max(2000).optional(),
  description: z.string().max(16000).optional(),
  labels: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  due_string: z.string().trim().min(1).max(256).optional(),
  due_date: dateString.optional(),
  due_datetime: z.string().trim().min(1).max(64).optional(),
  due_lang: z.string().trim().min(2).max(16).optional(),
  deadline_date: dateString.optional(),
};

const updateTaskBodySchema = z
  .strictObject(updateTaskFields)
  .refine((value) => Object.values(value).some((item) => item !== undefined));

const createProjectBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000).optional(),
  parent_id: id.optional(),
  color: z
    .string()
    .regex(/^[a-z_]{1,32}$/)
    .optional(),
  is_favorite: z.boolean().optional(),
  view_style: z.enum(['list', 'board', 'calendar']).optional(),
});

const createCommentBodySchema = z
  .strictObject({
    content: z.string().trim().min(1).max(15000),
    task_id: id.optional(),
    project_id: id.optional(),
  })
  .refine((value) => Boolean(value.task_id) !== Boolean(value.project_id));

const writeIds = [
  'create_task',
  'update_task',
  'complete_task',
  'reopen_task',
  'delete_task',
  'create_project',
  'create_comment',
] as const;

const writeToolNames = new Map(
  writeIds.map((item) => [pluginToolName(TODOIST_PLUGIN_ID, item), item]),
);
export const isTodoistWriteTool = (name: string) => writeToolNames.has(name as `plugin_${string}`);

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sortedJson(child)]),
    );
  }
  return value;
}

export function canonicalTodoistWrite(raw: unknown) {
  try {
    const parsed = z
      .strictObject({
        method: z.enum(['POST', 'DELETE']),
        path: z.string().max(256),
        body: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(raw);
    const { method, path } = parsed;
    if (
      (method === 'POST' &&
        /^\/api\/v1\/tasks\/[A-Za-z0-9_-]{1,64}\/(?:close|reopen)$/.test(path)) ||
      (method === 'DELETE' && /^\/api\/v1\/tasks\/[A-Za-z0-9_-]{1,64}$/.test(path))
    ) {
      if (parsed.body !== undefined) throw new Error();
      const hash = createHash('sha256')
        .update(JSON.stringify([method, path, null]))
        .digest('hex');
      return { method, path, body: undefined, bodyText: undefined, hash };
    }
    if (method !== 'POST' || parsed.body === undefined) throw new Error();
    let checked: Record<string, unknown>;
    if (path === '/api/v1/tasks') checked = createTaskBodySchema.parse(parsed.body);
    else if (/^\/api\/v1\/tasks\/[A-Za-z0-9_-]{1,64}$/.test(path))
      checked = updateTaskBodySchema.parse(parsed.body);
    else if (path === '/api/v1/projects') checked = createProjectBodySchema.parse(parsed.body);
    else if (path === '/api/v1/comments') checked = createCommentBodySchema.parse(parsed.body);
    else throw new Error();
    const sorted = sortedJson(checked) as Record<string, unknown>;
    const bodyText = JSON.stringify(sorted);
    if (Buffer.byteLength(bodyText) > 24000) throw new Error();
    const hash = createHash('sha256')
      .update(JSON.stringify([method, path, sorted]))
      .digest('hex');
    return { method, path, body: sorted, bodyText, hash };
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
}

export function resolveTodoistToolWrite(name: string, input: unknown) {
  const tool = writeToolNames.get(name as `plugin_${string}`);
  if (!tool) throw new ConnectionError('connection-write-denied');
  try {
    if (tool === 'create_task')
      return canonicalTodoistWrite({
        method: 'POST',
        path: '/api/v1/tasks',
        body: createTaskBodySchema.parse(input),
      });
    if (tool === 'update_task') {
      const { taskId, ...rest } = z.strictObject({ taskId: id, ...updateTaskFields }).parse(input);
      return canonicalTodoistWrite({
        method: 'POST',
        path: `/api/v1/tasks/${taskId}`,
        body: updateTaskBodySchema.parse(rest),
      });
    }
    if (tool === 'complete_task' || tool === 'reopen_task') {
      const { taskId } = z.strictObject({ taskId: id }).parse(input);
      return canonicalTodoistWrite({
        method: 'POST',
        path: `/api/v1/tasks/${taskId}/${tool === 'complete_task' ? 'close' : 'reopen'}`,
      });
    }
    if (tool === 'delete_task') {
      const { taskId } = z.strictObject({ taskId: id }).parse(input);
      return canonicalTodoistWrite({
        method: 'DELETE',
        path: `/api/v1/tasks/${taskId}`,
      });
    }
    if (tool === 'create_project')
      return canonicalTodoistWrite({
        method: 'POST',
        path: '/api/v1/projects',
        body: createProjectBodySchema.parse(input),
      });
    return canonicalTodoistWrite({
      method: 'POST',
      path: '/api/v1/comments',
      body: createCommentBodySchema.parse(input),
    });
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('connection-invalid-write');
  }
}

export function checkTodoistRead(input: ConnectionHttpRequest): 'search' | 'page' | 'children' {
  try {
    const url = new URL(input.url);
    if (
      input.provider !== 'todoist' ||
      input.method !== 'GET' ||
      input.body !== undefined ||
      Object.keys(input.headers ?? {}).length > 0 ||
      url.origin !== todoistOrigin ||
      url.username ||
      url.password ||
      url.hash ||
      input.url.length > 4096
    )
      throw new Error();
    const pairs = [...url.searchParams];
    const params = Object.fromEntries(pairs);
    if (pairs.length !== Object.keys(params).length) throw new Error();

    if (url.pathname === '/api/v1/tasks') {
      z.strictObject({
        project_id: id.optional(),
        section_id: id.optional(),
        parent_id: id.optional(),
        label: z.string().trim().min(1).max(60).optional(),
        ids: z
          .string()
          .regex(/^[A-Za-z0-9_,-]{1,640}$/)
          .optional(),
        cursor,
        limit,
      }).parse(params);
      return 'search';
    }
    if (url.pathname === '/api/v1/tasks/filter') {
      z.strictObject({
        query: z.string().trim().min(1).max(512),
        lang: z.string().trim().min(2).max(16).optional(),
        cursor,
        limit,
      }).parse(params);
      return 'search';
    }
    if (/^\/api\/v1\/(?:tasks|projects)\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname) && !url.search) {
      return 'page';
    }
    if (url.pathname === '/api/v1/projects' || url.pathname === '/api/v1/labels') {
      z.strictObject({ cursor, limit }).parse(params);
      return 'search';
    }
    if (url.pathname === '/api/v1/sections') {
      z.strictObject({ project_id: id.optional(), cursor, limit }).parse(params);
      return 'children';
    }
    if (url.pathname === '/api/v1/comments') {
      z.strictObject({
        task_id: id.optional(),
        project_id: id.optional(),
        cursor,
        limit,
      })
        .refine((value) => Boolean(value.task_id) !== Boolean(value.project_id))
        .parse(params);
      return 'children';
    }
    throw new Error();
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}
