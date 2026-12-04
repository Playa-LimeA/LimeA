import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { DIDA365_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { checkDida365Read, dida365Origin } from './dida365-operations.ts';
import type { GroupReadRequest } from './group-connector-tools.ts';

export const groupDida365ToolIds = [
  'list_projects',
  'get_project_tasks',
  'get_task',
  'create_task',
  'update_task',
  'complete_task',
  'delete_task',
  'create_project',
  'update_project',
  'delete_project',
] as const;

const tools = new Map<string, (typeof groupDida365ToolIds)[number]>(
  groupDida365ToolIds.map((id) => [pluginToolName(DIDA365_PLUGIN_ID, id), id]),
);

export function permitsGroupDida365Read(
  name: string,
  input: unknown,
  request: GroupReadRequest,
): boolean {
  if (request.method !== 'GET' || request.body !== undefined) return false;
  const { path } = request;
  if (!path.startsWith('/open/v1/')) return false;
  const url = new URL(path, dida365Origin);
  try {
    checkDida365Read({ provider: 'dida365', method: 'GET', url: url.href });
  } catch {
    return false;
  }
  const args = (input ?? {}) as Record<string, unknown>;
  switch (tools.get(name)) {
    case 'list_projects':
      return url.pathname === '/open/v1/project' && !url.search;
    case 'get_project_tasks': {
      const projectId =
        typeof args.projectId === 'string' && args.projectId ? args.projectId : 'inbox';
      return (
        url.pathname === '/open/v1/project/' + encodeURIComponent(projectId) + '/data' &&
        !url.search
      );
    }
    case 'get_task':
      return (
        typeof args.projectId === 'string' &&
        typeof args.taskId === 'string' &&
        url.pathname ===
          '/open/v1/project/' +
            encodeURIComponent(args.projectId) +
            '/task/' +
            encodeURIComponent(args.taskId) &&
        !url.search
      );
    default:
      return false;
  }
}
