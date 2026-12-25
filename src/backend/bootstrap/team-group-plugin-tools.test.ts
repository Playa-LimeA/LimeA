import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginGrantIdentity,
} from '../../application/ports/team-group-plugin-store.ts';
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
import { createTeamGroupPluginTools, type DeclaredGroupPlugin } from './team-group-plugin-tools.ts';

test('群设置中的旧账号同意凭证不能启用换绑后的连接工具', async () => {
  const toolName = pluginToolName(GMAIL_PLUGIN_ID, 'send_message');
  const roomId = 'room:fixture';
  let identity: TeamGroupPluginGrantIdentity = {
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
    tools: {
      definitions: () => [],
      pluginIdOf: () => GMAIL_PLUGIN_ID,
      requiresWriteApproval: () => false,
      validateInput: () => {},
    },
    permissions: {
      async authorizeConnectionWrite() {
        throw new Error('unused');
      },
      async authorizePluginWrite() {
        throw new Error('unused');
      },
      async capturePluginPolicy() {},
    },
    listPlugins: () => [
      {
        pluginId: GMAIL_PLUGIN_ID,
        pluginName: 'Gmail',
        isConnector: true,
        status: 'available',
        identity,
        tools: [{ id: 'send_message', toolName, title: 'Send mail' }],
      },
    ],
    async bindConnectionRun() {},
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

test('设置视图动态按已声明插件分组、透传 groupNote，并支持连接插件与普通工具插件', async () => {
  const roomId = 'room:multi';
  const gmailId: TeamGroupPluginGrantIdentity = {
    connectionId: 'conn-gmail',
    installationId: 'inst-gmail',
    digest: 'd-gmail',
    generation: 1,
    grantVersion: 1,
  };
  const todoistId: TeamGroupPluginGrantIdentity = {
    connectionId: 'conn-todoist',
    installationId: 'inst-todoist',
    digest: 'd-todoist',
    generation: 1,
    grantVersion: 1,
  };
  const plainPluginId = 'example.group.notes';
  const plainId: TeamGroupPluginGrantIdentity = {
    connectionId: null,
    installationId: 'inst-plain',
    digest: 'd-plain',
    generation: null,
    grantVersion: null,
  };
  const gmailTool = pluginToolName(GMAIL_PLUGIN_ID, 'list_labels');
  const githubWrite = pluginToolName(GITHUB_PLUGIN_ID, 'write');
  const todoistRead = pluginToolName(TODOIST_PLUGIN_ID, 'list_tasks');
  const didaList = pluginToolName(DIDA365_PLUGIN_ID, 'get_project_tasks');
  const notionRequestWrite = pluginToolName(NOTION_PLUGIN_ID, 'request_write');
  const plainRead = pluginToolName(plainPluginId, 'read_notes');
  const plainWrite = pluginToolName(plainPluginId, 'write_notes');

  const statuses = new Map<string, TeamGroupPluginGroupStatus>([
    [GMAIL_PLUGIN_ID, 'available'],
    [GITHUB_PLUGIN_ID, 'not-installed-or-disabled'],
    [TODOIST_PLUGIN_ID, 'not-connected'],
    [DIDA365_PLUGIN_ID, 'ordinary-grant-required'],
    [BAIDU_NETDISK_PLUGIN_ID, 'pending-restart'],
    [NOTION_PLUGIN_ID, 'not-installed-or-disabled'],
    [plainPluginId, 'available'],
  ]);
  const bound: string[] = [];
  const authorized: string[] = [];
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
    {
      ...plainId,
      grantId: 'g3',
      pluginId: plainPluginId,
      roomId,
      toolName: plainWrite,
    },
  ];
  const declaredPlugins = (): DeclaredGroupPlugin[] => [
    {
      pluginId: GMAIL_PLUGIN_ID,
      pluginName: 'Gmail',
      isConnector: true,
      status: statuses.get(GMAIL_PLUGIN_ID)!,
      identity: gmailId,
      tools: [{ id: 'list_labels', toolName: gmailTool, title: '查看标签' }],
    },
    {
      pluginId: GITHUB_PLUGIN_ID,
      pluginName: 'GitHub',
      isConnector: true,
      status: statuses.get(GITHUB_PLUGIN_ID)!,
      identity: gmailId,
      tools: [
        {
          id: 'write',
          toolName: githubWrite,
          title: '修改 GitHub',
          groupNote: '在授权仓库写入，每次需确认。',
        },
      ],
    },
    {
      pluginId: TODOIST_PLUGIN_ID,
      pluginName: 'Todoist',
      isConnector: true,
      status: statuses.get(TODOIST_PLUGIN_ID)!,
      identity: todoistId,
      tools: [{ id: 'list_tasks', toolName: todoistRead, title: '查询待办任务' }],
    },
    {
      pluginId: DIDA365_PLUGIN_ID,
      pluginName: '滴答清单',
      isConnector: true,
      status: statuses.get(DIDA365_PLUGIN_ID)!,
      identity: gmailId,
      tools: [{ id: 'get_project_tasks', toolName: didaList, title: '查看清单任务' }],
    },
    {
      pluginId: BAIDU_NETDISK_PLUGIN_ID,
      pluginName: '百度网盘',
      isConnector: true,
      status: statuses.get(BAIDU_NETDISK_PLUGIN_ID)!,
      tools: [],
    },
    {
      pluginId: NOTION_PLUGIN_ID,
      pluginName: 'Notion',
      isConnector: true,
      status: statuses.get(NOTION_PLUGIN_ID)!,
      identity: gmailId,
      tools: [
        {
          id: 'request_write',
          toolName: notionRequestWrite,
          title: '写入 Notion',
          groupNote: '修改 Notion 工作区内容，每次需确认。',
        },
      ],
    },
    {
      pluginId: plainPluginId,
      pluginName: '群笔记',
      isConnector: false,
      status: statuses.get(plainPluginId)!,
      identity: plainId,
      tools: [
        { id: 'read_notes', toolName: plainRead, title: '读取笔记' },
        {
          id: 'write_notes',
          toolName: plainWrite,
          title: '写入笔记',
          groupNote: '写入外部笔记服务，每次需确认。',
        },
      ],
    },
  ];
  const pluginByTool = new Map<string, string>([
    [gmailTool, GMAIL_PLUGIN_ID],
    [githubWrite, GITHUB_PLUGIN_ID],
    [todoistRead, TODOIST_PLUGIN_ID],
    [didaList, DIDA365_PLUGIN_ID],
    [notionRequestWrite, NOTION_PLUGIN_ID],
    [plainRead, plainPluginId],
    [plainWrite, plainPluginId],
  ]);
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
        return true;
      },
      async isTeamGroupPluginExecutionActive() {
        return true;
      },
    },
    tools: {
      definitions: (context) => {
        assert.equal(context.mode, 'group');
        const execute = async () =>
          ({}) as unknown as import('../../shared/contracts/tools/tool.ts').ToolResult;
        return [
          { name: gmailTool, description: 'gmail', inputSchema: z.object({}), execute },
          { name: todoistRead, description: 'todoist', inputSchema: z.object({}), execute },
          { name: plainWrite, description: 'plainWrite', inputSchema: z.object({}), execute },
        ];
      },
      pluginIdOf: (name) => pluginByTool.get(name),
      requiresWriteApproval: (name) => name === plainWrite,
      validateInput: () => {},
    },
    permissions: {
      async authorizeConnectionWrite() {
        throw new Error('unused');
      },
      async authorizePluginWrite(_run, record) {
        authorized.push(record.name);
        return { workspaceRoot: '', signal: new AbortController().signal };
      },
      async capturePluginPolicy() {},
    },
    listPlugins: declaredPlugins,
    async bindConnectionRun(pluginId, runId) {
      bound.push(`${pluginId}:${runId}`);
    },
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
      [plainPluginId, 'available', true],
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
    '在授权仓库写入，每次需确认。',
  );
  assert.equal(
    view2.groups.find((g) => g.pluginId === NOTION_PLUGIN_ID)?.tools[0]?.scopeNote,
    '修改 Notion 工作区内容，每次需确认。',
  );
  assert.equal(
    view2.groups.find((g) => g.pluginId === plainPluginId)?.tools[1]?.scopeNote,
    '写入外部笔记服务，每次需确认。',
  );
  assert.equal(view2.groups.find((g) => g.pluginId === TODOIST_PLUGIN_ID)?.status, 'load-failed');
  assert.equal(
    view2.groups.find((g) => g.pluginId === BAIDU_NETDISK_PLUGIN_ID)?.status,
    'reauthorization-required',
  );

  statuses.set(TODOIST_PLUGIN_ID, 'available');
  const run = {
    runId: 'run-multi',
    sessionId: 'team-group:room:multi',
    status: 'running',
    requestKey: 'req-1',
  } as unknown as import('../../harness/ports/run-store.ts').RunRecord;
  const projected = await gate.project(run);
  assert.deepEqual(
    projected.map((t) => t.name),
    [gmailTool, todoistRead, plainWrite],
  );
  // 只有连接类插件绑定连接运行，普通工具插件不绑定连接运行
  assert.deepEqual(bound, [`${GMAIL_PLUGIN_ID}:run-multi`, `${TODOIST_PLUGIN_ID}:run-multi`]);

  // 普通工具插件的 write 工具走 authorizePluginWrite
  const plainWriteDef = projected.find((t) => t.name === plainWrite)!;
  await gate.authorize(
    run,
    { executionId: 'exec-plain', name: plainWrite, input: {} } as never,
    new AbortController().signal,
    async () => {},
    plainWriteDef,
  );
  assert.deepEqual(authorized, [plainWrite]);
});
