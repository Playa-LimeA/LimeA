import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type { TeamGroupPluginGrant } from '../../application/ports/team-group-plugin-store.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import {
  BAIDU_NETDISK_PLUGIN_ID,
  DIDA365_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  GMAIL_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  TODOIST_PLUGIN_ID,
} from '../../shared/contracts/connections.ts';
import type { TeamGroupPluginGroupStatus } from '../../shared/contracts/team-group.ts';
import { createTeamGroupPluginTools } from './team-group-plugin-tools.ts';

test('群设置中的旧账号同意凭证不能启用换绑后的 Gmail 工具', async () => {
  const toolName = pluginToolName(GMAIL_PLUGIN_ID, 'send_message');
  const roomId = 'room:fixture';
  let identity: ConnectionGrantIdentity = {
    connectionId: 'original',
    installationId: 'fixture',
    digest: 'original-digest',
    generation: 1,
    grantVersion: 1,
  };
  const grants: TeamGroupPluginGrant[] = [];
  const changed: string[] = [];
  const gate = createTeamGroupPluginTools({
    store: {
      async listTeamGroupPluginGrants() {
        return grants;
      },
      async setTeamGroupPluginGrant(input) {
        if (input.grant)
          grants.push({
            ...input.grant,
            grantId: 'grant',
            pluginId: GMAIL_PLUGIN_ID,
            roomId: input.roomId,
            toolName: input.toolName,
          });
      },
      async listTeamGroupRunPluginGrants() {
        return [];
      },
      async bindTeamGroupPluginExecution() {
        return false;
      },
      async isTeamGroupPluginExecutionActive() {
        return false;
      },
    },
    tools: { definitions: () => [], pluginIdOf: () => GMAIL_PLUGIN_ID },
    permissions: {
      async authorizeConnectionWrite() {
        throw new Error('unused');
      },
      async capturePluginPolicy() {},
    },
    currentIdentity: (pluginId) => (pluginId === GMAIL_PLUGIN_ID ? identity : undefined),
    async bindRun() {},
    toolTitles: () => new Map([[toolName, 'Send mail']]),
    changed: (room) => changed.push(room),
  });

  const open = async () => {
    const result = await gate.settings({ op: 'pluginTools', roomId });
    assert.equal(result.kind, 'plugin-tools');
    const row = result.tools.find((tool) => tool.toolName === toolName);
    assert.ok(row?.consentRevision);
    return row.consentRevision;
  };
  const previous = await open();
  identity = { ...identity, connectionId: 'replacement', generation: 2 };
  const action = { op: 'setPluginTool', roomId, toolName, allowed: true } as const;
  assert.equal((await gate.settings({ ...action, expectedConnection: previous })).kind, 'error');
  assert.deepEqual(grants, []);
  assert.deepEqual(changed, []);
  const current = await open();
  const enabled = await gate.settings({ ...action, expectedConnection: current });
  assert.equal(enabled.kind, 'plugin-tools');
  assert.equal(enabled.tools.find((tool) => tool.toolName === toolName)?.allowed, true);
  assert.equal(grants[0]?.connectionId, 'replacement');
  assert.deepEqual(changed, [roomId]);
});

test('设置视图按 6 个插件分组并返回全部 7 种状态，多服务投影各自绑定运行', async () => {
  const roomId = 'room:multi';
  const gmailId: ConnectionGrantIdentity = {
    connectionId: 'conn-gmail',
    installationId: 'inst-gmail',
    digest: 'd-gmail',
    generation: 1,
    grantVersion: 1,
  };
  const todoistId: ConnectionGrantIdentity = {
    connectionId: 'conn-todoist',
    installationId: 'inst-todoist',
    digest: 'd-todoist',
    generation: 1,
    grantVersion: 1,
  };
  const gmailTool = pluginToolName(GMAIL_PLUGIN_ID, 'list_labels');
  const githubWrite = pluginToolName(GITHUB_PLUGIN_ID, 'write');
  const todoistRead = pluginToolName(TODOIST_PLUGIN_ID, 'list_tasks');
  const didaList = pluginToolName(DIDA365_PLUGIN_ID, 'get_project_tasks');
  const notionRequestWrite = pluginToolName(NOTION_PLUGIN_ID, 'request_write');
  const statuses = new Map<string, TeamGroupPluginGroupStatus>([
    [GMAIL_PLUGIN_ID, 'available'],
    [GITHUB_PLUGIN_ID, 'not-installed-or-disabled'],
    [TODOIST_PLUGIN_ID, 'not-connected'],
    [DIDA365_PLUGIN_ID, 'ordinary-grant-required'],
    [BAIDU_NETDISK_PLUGIN_ID, 'pending-restart'],
  ]);
  const bound: string[] = [];
  const grants: TeamGroupPluginGrant[] = [
    {
      ...gmailId,
      grantId: 'g1',
      pluginId: GMAIL_PLUGIN_ID,
      roomId,
      toolName: gmailTool,
    },
    {
      ...todoistId,
      grantId: 'g2',
      pluginId: TODOIST_PLUGIN_ID,
      roomId,
      toolName: todoistRead,
    },
  ];
  const gate = createTeamGroupPluginTools({
    store: {
      async listTeamGroupPluginGrants() {
        return grants;
      },
      async setTeamGroupPluginGrant() {},
      async listTeamGroupRunPluginGrants() {
        return grants;
      },
      async bindTeamGroupPluginExecution() {
        return false;
      },
      async isTeamGroupPluginExecutionActive() {
        return false;
      },
    },
    tools: {
      definitions: () => {
        const execute = async () =>
          ({}) as unknown as import('../../shared/contracts/tools/tool.ts').ToolResult;
        return [
          { name: gmailTool, description: 'gmail', inputSchema: z.object({}), execute },
          { name: todoistRead, description: 'todoist', inputSchema: z.object({}), execute },
        ];
      },
      pluginIdOf: (name) => (name === gmailTool ? GMAIL_PLUGIN_ID : TODOIST_PLUGIN_ID),
    },
    permissions: {
      async authorizeConnectionWrite() {
        throw new Error('unused');
      },
      async capturePluginPolicy() {},
    },
    currentIdentity: (pluginId) =>
      pluginId === GMAIL_PLUGIN_ID
        ? gmailId
        : pluginId === TODOIST_PLUGIN_ID
          ? todoistId
          : undefined,
    pluginStatus: (pluginId) => statuses.get(pluginId) ?? 'not-installed-or-disabled',
    async bindRun(pluginId, runId) {
      bound.push(`${pluginId}:${runId}`);
    },
    toolTitles: () =>
      new Map([
        [gmailTool, '查看标签'],
        [githubWrite, '修改 GitHub'],
        [todoistRead, '查询待办任务'],
        [didaList, '查看清单任务'],
        [notionRequestWrite, '写入 Notion'],
      ]),
    changed: () => {},
  });

  const view1 = await gate.settings({ op: 'pluginTools', roomId });
  assert.equal(view1.kind, 'plugin-tools');
  assert.deepEqual(
    view1.groups.map((g) => [g.pluginId, g.status, g.tools.length > 0]),
    [
      [GMAIL_PLUGIN_ID, 'available', true],
      [GITHUB_PLUGIN_ID, 'not-installed-or-disabled', false],
      [TODOIST_PLUGIN_ID, 'not-connected', false],
      [DIDA365_PLUGIN_ID, 'ordinary-grant-required', false],
      [BAIDU_NETDISK_PLUGIN_ID, 'pending-restart', false],
      [NOTION_PLUGIN_ID, 'not-installed-or-disabled', false],
    ],
  );

  statuses.set(GITHUB_PLUGIN_ID, 'available');
  statuses.set(DIDA365_PLUGIN_ID, 'available');
  statuses.set(NOTION_PLUGIN_ID, 'available');
  statuses.set(TODOIST_PLUGIN_ID, 'load-failed');
  statuses.set(BAIDU_NETDISK_PLUGIN_ID, 'reauthorization-required');
  const view2 = await gate.settings({ op: 'pluginTools', roomId });
  assert.equal(view2.kind, 'plugin-tools');
  assert.equal(
    view2.groups.find((g) => g.pluginId === GITHUB_PLUGIN_ID)?.tools[0]?.scopeNote,
    'github-write',
  );
  assert.equal(
    view2.groups.find((g) => g.pluginId === DIDA365_PLUGIN_ID)?.tools[0]?.scopeNote,
    'dida365-list-tasks',
  );
  assert.equal(
    view2.groups.find((g) => g.pluginId === NOTION_PLUGIN_ID)?.tools[0]?.scopeNote,
    'notion-request-write',
  );
  assert.equal(view2.groups.find((g) => g.pluginId === TODOIST_PLUGIN_ID)?.status, 'load-failed');
  assert.equal(
    view2.groups.find((g) => g.pluginId === BAIDU_NETDISK_PLUGIN_ID)?.status,
    'reauthorization-required',
  );

  const projected = await gate.project({
    runId: 'run-multi',
    sessionId: 'team-group:room:multi',
    status: 'running',
    requestKey: 'req-1',
  } as unknown as import('../../harness/ports/run-store.ts').RunRecord);
  assert.deepEqual(
    projected.map((t) => t.name),
    [gmailTool, todoistRead],
  );
  assert.deepEqual(bound, [`${GMAIL_PLUGIN_ID}:run-multi`, `${TODOIST_PLUGIN_ID}:run-multi`]);
});
