import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { TODOIST_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { checkTodoistRead, todoistOrigin } from './todoist-operations.ts';
import { exactQueryParams } from './group-query.ts';
import type { GroupReadRequest } from './group-connector-tools.ts';

export const groupTodoistToolIds = [
  'list_tasks',
  'get_task',
  'list_projects',
  'list_labels',
  'list_comments',
  'create_task',
  'update_task',
  'complete_task',
  'reopen_task',
  'delete_task',
  'create_project',
  'create_comment',
] as const;

const tools = new Map<string, (typeof groupTodoistToolIds)[number]>(
  groupTodoistToolIds.map((id) => [pluginToolName(TODOIST_PLUGIN_ID, id), id]),
);

function optionalTrimmed(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return String(value).trim() || undefined;
}

export function permitsGroupTodoistRead(
  name: string,
  input: unknown,
  request: GroupReadRequest,
): boolean {
  if (request.method !== 'GET' || request.body !== undefined) return false;
  const { path } = request;
  if (!path.startsWith('/api/v1/')) return false;
  const url = new URL(path, todoistOrigin);
  try {
    checkTodoistRead({ provider: 'todoist', method: 'GET', url: url.href });
  } catch {
    return false;
  }
  const args = (input ?? {}) as Record<string, unknown>;
  switch (tools.get(name)) {
    case 'list_tasks': {
      const limit = args.limit === undefined ? 20 : String(args.limit);
      const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined;
      if (typeof args.filter === 'string' && args.filter) {
        return (
          url.pathname === '/api/v1/tasks/filter' &&
          exactQueryParams(url.searchParams, {
            limit,
            cursor,
            query: args.filter.trim(),
            lang: typeof args.lang === 'string' && args.lang ? args.lang.trim() : undefined,
          })
        );
      }
      return (
        url.pathname === '/api/v1/tasks' &&
        exactQueryParams(url.searchParams, {
          limit,
          cursor,
          project_id: optionalTrimmed(args.project_id),
          section_id: optionalTrimmed(args.section_id),
          parent_id: optionalTrimmed(args.parent_id),
          label: optionalTrimmed(args.label),
          ids: optionalTrimmed(args.ids),
        })
      );
    }
    case 'get_task':
      return (
        typeof args.taskId === 'string' &&
        url.pathname === '/api/v1/tasks/' + encodeURIComponent(args.taskId) &&
        !url.search
      );
    case 'list_projects': {
      const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined;
      if (typeof args.projectId === 'string' && args.projectId) {
        if (url.pathname === '/api/v1/projects/' + encodeURIComponent(args.projectId))
          return !url.search;
        if (url.pathname === '/api/v1/sections') {
          return exactQueryParams(url.searchParams, {
            project_id: args.projectId,
            limit: args.limit === undefined ? 50 : String(args.limit),
            cursor,
          });
        }
        return false;
      }
      return (
        url.pathname === '/api/v1/projects' &&
        exactQueryParams(url.searchParams, {
          limit: args.limit === undefined ? 30 : String(args.limit),
          cursor,
        })
      );
    }
    case 'list_labels':
      return (
        url.pathname === '/api/v1/labels' &&
        exactQueryParams(url.searchParams, {
          limit: args.limit === undefined ? 50 : String(args.limit),
          cursor: typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined,
        })
      );
    case 'list_comments': {
      if (Boolean(args.task_id) === Boolean(args.project_id)) return false;
      return (
        url.pathname === '/api/v1/comments' &&
        exactQueryParams(url.searchParams, {
          limit: args.limit === undefined ? 20 : String(args.limit),
          task_id: typeof args.task_id === 'string' && args.task_id ? args.task_id : undefined,
          project_id:
            typeof args.project_id === 'string' && args.project_id ? args.project_id : undefined,
          cursor: typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined,
        })
      );
    }
    default:
      return false;
  }
}
