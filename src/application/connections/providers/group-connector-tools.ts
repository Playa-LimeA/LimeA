import type { ConnectionHttpResponse } from '@limea/plugin-api';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import {
  BAIDU_NETDISK_PLUGIN_ID,
  DIDA365_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  GMAIL_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  TODOIST_PLUGIN_ID,
  type Registration,
} from '../../../shared/contracts/connections.ts';
import {
  gmailMessageListPath,
  groupGmailSearchResultIds,
  groupGmailToolIds,
  permitsGroupGmailRead,
} from './group-gmail-tools.ts';
import {
  githubInstallationsPath,
  groupGithubInstallationIds,
  groupGithubToolIds,
  permitsGroupGithubRead,
} from './group-github-tools.ts';
import { groupTodoistToolIds, permitsGroupTodoistRead } from './group-todoist-tools.ts';
import { groupDida365ToolIds, permitsGroupDida365Read } from './group-dida365-tools.ts';
import {
  groupBaiduNetdiskToolIds,
  permitsGroupBaiduNetdiskRead,
} from './group-baidu-netdisk-tools.ts';
import { groupNotionToolIds, permitsGroupNotionRead } from './group-notion-tools.ts';

export type GroupConnectorPermissionSet =
  | 'gmail-modify'
  | 'github-repository'
  | 'todoist-read-write'
  | 'dida365-read-write'
  | 'baidu-netdisk-read-write'
  | 'notion-read-write';

export interface GroupReadRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
}

export interface GroupConnectorSpec {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly registration: Registration;
  readonly permissionSet: GroupConnectorPermissionSet;
  readonly toolIds: readonly string[];
  permitsRead(
    name: string,
    input: unknown,
    request: GroupReadRequest,
    hits?: ReadonlySet<string>,
  ): boolean;
  isHitListRequest?(toolName: string, path: string): boolean;
  extractHits?(
    path: string,
    query: URLSearchParams,
    result: ConnectionHttpResponse,
  ): string[] | undefined;
}

export const groupConnectorTools: readonly GroupConnectorSpec[] = [
  {
    pluginId: GMAIL_PLUGIN_ID,
    pluginName: 'Gmail',
    registration: 'google',
    permissionSet: 'gmail-modify',
    toolIds: groupGmailToolIds,
    permitsRead: permitsGroupGmailRead,
    isHitListRequest: (_toolName, path) => path === gmailMessageListPath,
    extractHits: (path, query, result) =>
      path === gmailMessageListPath
        ? groupGmailSearchResultIds(result, Number(query.get('maxResults')))
        : undefined,
  },
  {
    pluginId: GITHUB_PLUGIN_ID,
    pluginName: 'GitHub',
    registration: 'github',
    permissionSet: 'github-repository',
    toolIds: groupGithubToolIds,
    permitsRead: permitsGroupGithubRead,
    isHitListRequest: (toolName, path) =>
      toolName === pluginToolName(GITHUB_PLUGIN_ID, 'list_repositories') &&
      path === githubInstallationsPath,
    extractHits: (path, _query, result) =>
      path === githubInstallationsPath ? groupGithubInstallationIds(result) : undefined,
  },
  {
    pluginId: TODOIST_PLUGIN_ID,
    pluginName: 'Todoist',
    registration: 'todoist',
    permissionSet: 'todoist-read-write',
    toolIds: groupTodoistToolIds,
    permitsRead: permitsGroupTodoistRead,
  },
  {
    pluginId: DIDA365_PLUGIN_ID,
    pluginName: '滴答清单',
    registration: 'dida365',
    permissionSet: 'dida365-read-write',
    toolIds: groupDida365ToolIds,
    permitsRead: permitsGroupDida365Read,
  },
  {
    pluginId: BAIDU_NETDISK_PLUGIN_ID,
    pluginName: '百度网盘',
    registration: 'baidu-netdisk',
    permissionSet: 'baidu-netdisk-read-write',
    toolIds: groupBaiduNetdiskToolIds,
    permitsRead: permitsGroupBaiduNetdiskRead,
  },
  {
    pluginId: NOTION_PLUGIN_ID,
    pluginName: 'Notion',
    registration: 'notion',
    permissionSet: 'notion-read-write',
    toolIds: groupNotionToolIds,
    permitsRead: permitsGroupNotionRead,
  },
];

const byPluginId = new Map<string, GroupConnectorSpec>(
  groupConnectorTools.map((spec) => [spec.pluginId, spec]),
);

const byRegistration = new Map<Registration, GroupConnectorSpec>(
  groupConnectorTools.map((spec) => [spec.registration, spec]),
);

const byToolName = new Map<string, { spec: GroupConnectorSpec; toolId: string }>(
  groupConnectorTools.flatMap((spec) =>
    spec.toolIds.map((toolId) => [pluginToolName(spec.pluginId, toolId), { spec, toolId }]),
  ),
);

export const groupConnectorByPluginId = (pluginId: string) => byPluginId.get(pluginId);
export const groupConnectorByRegistration = (registration: Registration) =>
  byRegistration.get(registration);
export const groupConnectorForTool = (toolName: string) => byToolName.get(toolName);
export const isTeamGroupConnectorTool = (toolName: string) => byToolName.has(toolName);
