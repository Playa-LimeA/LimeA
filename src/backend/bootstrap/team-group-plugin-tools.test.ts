import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type { TeamGroupPluginGrant } from '../../application/ports/team-group-plugin-store.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { GMAIL_PLUGIN_ID } from '../../shared/contracts/connections.ts';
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
    currentIdentity: () => identity,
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
