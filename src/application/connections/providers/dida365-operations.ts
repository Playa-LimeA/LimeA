import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { ConnectionError, DIDA365_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

export const dida365Origin = 'https://api.dida365.com';
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const id = z.string().regex(idPattern);
const nonInboxProjectId = id.refine((value) => value.toLowerCase() !== 'inbox');
const dateTimeString = z.string().trim().min(1).max(64);
const prioritySchema = z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(5)]);

const checklistItemSchema = z.strictObject({
  id: id.optional(),
  title: z.string().trim().min(1).max(500),
  status: z.union([z.literal(0), z.literal(1)]).optional(),
  isAllDay: z.boolean().optional(),
  startDate: dateTimeString.optional(),
  completedTime: dateTimeString.optional(),
  timeZone: z.string().trim().min(1).max(64).optional(),
  sortOrder: z.number().int().optional(),
});

const taskFields = {
  title: z.string().trim().min(1).max(2000),
  content: z.string().max(16000).optional(),
  desc: z.string().max(4000).optional(),
  isAllDay: z.boolean().optional(),
  startDate: dateTimeString.optional(),
  dueDate: dateTimeString.optional(),
  timeZone: z.string().trim().min(1).max(64).optional(),
  reminders: z.array(z.string().trim().min(1).max(128)).max(10).optional(),
  repeatFlag: z.string().trim().min(1).max(256).optional(),
  priority: prioritySchema.optional(),
  sortOrder: z.number().int().optional(),
  items: z.array(checklistItemSchema).max(100).optional(),
};

const createTaskBodySchema = z.strictObject({
  ...taskFields,
  projectId: id.optional(),
});

const updateTaskBodySchema = z.strictObject({
  ...taskFields,
  id,
  projectId: id,
});

const projectFields = {
  name: z.string().trim().min(1).max(120),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  sortOrder: z.number().int().optional(),
  viewMode: z.enum(['list', 'kanban', 'timeline']).optional(),
  kind: z.enum(['TASK', 'NOTE']).optional(),
};

const createProjectBodySchema = z.strictObject(projectFields);

const updateProjectFields = {
  name: projectFields.name.optional(),
  color: projectFields.color,
  sortOrder: projectFields.sortOrder,
  viewMode: projectFields.viewMode,
  kind: projectFields.kind,
};

const updateProjectBodySchema = z
  .strictObject(updateProjectFields)
  .refine((value) => Object.values(value).some((item) => item !== undefined));

const writeIds = [
  'create_task',
  'update_task',
  'complete_task',
  'delete_task',
  'create_project',
  'update_project',
  'delete_project',
] as const;

const writeToolNames = new Map(
  writeIds.map((item) => [pluginToolName(DIDA365_PLUGIN_ID, item), item]),
);
export const isDida365WriteTool = (name: string) => writeToolNames.has(name as `plugin_${string}`);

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

export function canonicalDida365Write(raw: unknown) {
  try {
    const parsed = z
      .strictObject({
        method: z.enum(['POST', 'DELETE']),
        path: z.string().max(256),
        body: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(raw);
    const { method, path } = parsed;
    const deleteProjectMatch = /^\/open\/v1\/project\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (
      (method === 'POST' &&
        /^\/open\/v1\/project\/[A-Za-z0-9_-]{1,64}\/task\/[A-Za-z0-9_-]{1,64}\/complete$/.test(
          path,
        )) ||
      (method === 'DELETE' &&
        /^\/open\/v1\/project\/[A-Za-z0-9_-]{1,64}\/task\/[A-Za-z0-9_-]{1,64}$/.test(path)) ||
      (method === 'DELETE' && deleteProjectMatch)
    ) {
      if (deleteProjectMatch && deleteProjectMatch[1]!.toLowerCase() === 'inbox') throw new Error();
      if (parsed.body !== undefined) throw new Error();
      const hash = createHash('sha256')
        .update(JSON.stringify([method, path, null]))
        .digest('hex');
      return { method, path, body: undefined, bodyText: undefined, hash };
    }
    if (method !== 'POST' || parsed.body === undefined) throw new Error();
    let checked: Record<string, unknown>;
    const updateTaskMatch = /^\/open\/v1\/task\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    const updateProjectMatch = /^\/open\/v1\/project\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (path === '/open/v1/task') {
      checked = createTaskBodySchema.parse(parsed.body);
    } else if (updateTaskMatch) {
      const value = updateTaskBodySchema.parse(parsed.body);
      if (value.id !== updateTaskMatch[1]) throw new Error();
      checked = value;
    } else if (path === '/open/v1/project') {
      checked = createProjectBodySchema.parse(parsed.body);
    } else if (updateProjectMatch) {
      if (updateProjectMatch[1]!.toLowerCase() === 'inbox') throw new Error();
      checked = updateProjectBodySchema.parse(parsed.body);
    } else {
      throw new Error();
    }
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

export function resolveDida365ToolWrite(name: string, input: unknown) {
  const tool = writeToolNames.get(name as `plugin_${string}`);
  if (!tool) throw new ConnectionError('connection-write-denied');
  try {
    if (tool === 'create_task') {
      return canonicalDida365Write({
        method: 'POST',
        path: '/open/v1/task',
        body: createTaskBodySchema.parse(input),
      });
    }
    if (tool === 'update_task') {
      const { taskId, ...rest } = z
        .strictObject({ taskId: id, projectId: id, ...taskFields })
        .parse(input);
      return canonicalDida365Write({
        method: 'POST',
        path: `/open/v1/task/${taskId}`,
        body: { id: taskId, ...rest },
      });
    }
    if (tool === 'complete_task' || tool === 'delete_task') {
      const { projectId, taskId } = z.strictObject({ projectId: id, taskId: id }).parse(input);
      return canonicalDida365Write({
        method: tool === 'complete_task' ? 'POST' : 'DELETE',
        path:
          tool === 'complete_task'
            ? `/open/v1/project/${projectId}/task/${taskId}/complete`
            : `/open/v1/project/${projectId}/task/${taskId}`,
      });
    }
    if (tool === 'create_project') {
      return canonicalDida365Write({
        method: 'POST',
        path: '/open/v1/project',
        body: createProjectBodySchema.parse(input),
      });
    }
    if (tool === 'update_project') {
      const { projectId, ...rest } = z
        .strictObject({ projectId: nonInboxProjectId, ...updateProjectFields })
        .parse(input);
      return canonicalDida365Write({
        method: 'POST',
        path: `/open/v1/project/${projectId}`,
        body: updateProjectBodySchema.parse(rest),
      });
    }
    const { projectId } = z.strictObject({ projectId: nonInboxProjectId }).parse(input);
    return canonicalDida365Write({
      method: 'DELETE',
      path: `/open/v1/project/${projectId}`,
    });
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('connection-invalid-write');
  }
}

export function checkDida365Read(input: ConnectionHttpRequest): 'search' | 'page' | 'children' {
  try {
    const url = new URL(input.url);
    if (
      input.provider !== 'dida365' ||
      input.method !== 'GET' ||
      input.body !== undefined ||
      Object.keys(input.headers ?? {}).length > 0 ||
      url.origin !== dida365Origin ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      input.url.length > 4096
    )
      throw new Error();
    if (url.pathname === '/open/v1/project') return 'search';
    if (/^\/open\/v1\/project\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname)) return 'page';
    if (/^\/open\/v1\/project\/[A-Za-z0-9_-]{1,64}\/data$/.test(url.pathname)) return 'children';
    if (/^\/open\/v1\/project\/[A-Za-z0-9_-]{1,64}\/task\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname))
      return 'page';
    throw new Error();
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}
