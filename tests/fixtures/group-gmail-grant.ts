import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { pluginToolName } from '../../src/harness/ports/plugin-tool-name.ts';
import { parsePluginManifest } from '../../src/shared/contracts/plugin-manifest.ts';
import { createPluginRepositories } from '../../src/infrastructure/database/plugin-settings.ts';
import { createConnectionRepositories } from '../../src/infrastructure/database/connections.ts';

export function seedGroupGmailPlugin(db: DatabaseSync) {
  const plugin = 'connectors.gmail';
  const grant = {
    installationId: randomUUID(),
    digest: '9'.repeat(64),
    connectionId: randomUUID(),
    generation: 1,
    grantVersion: 1,
  };
  const manifest = parsePluginManifest({
    id: plugin,
    name: 'Test Gmail',
    version: '1.0.0',
    apiVersion: 19,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    connections: [{ provider: 'google', permissionSet: 'gmail-modify' }],
    tools: [
      ['send_message', 'write', ['chat', 'group']],
      ['get_message', 'read', ['chat', 'group']],
      ['search_messages', 'read', ['chat', 'group']],
      ['unknown_tool', 'read', ['chat']],
    ].map(([id, access, modes]) => ({
      id,
      name: id,
      description: id,
      access,
      modes,
      inputSchema: { type: 'object' },
    })),
  });
  const settings = createPluginRepositories(db),
    previous = settings.getPluginState();
  settings.savePluginState({
    expectedRevision: previous.revision,
    state: {
      ...previous,
      revision: previous.revision + 1,
      plugins: [
        ...previous.plugins,
        {
          installationId: grant.installationId,
          digest: grant.digest,
          enabled: true,
          pendingUpdate: false,
          directory: 'fixture',
          manifest,
        },
      ],
    },
  });
  const connections = createConnectionRepositories(db);
  connections.saveConnectionState({
    registration: 'google',
    expectedRevision: 0,
    state: {
      revision: 1,
      authorization: null,
      operations: [],
      current: {
        id: grant.connectionId,
        generation: 1,
        credentialVersion: 1,
        status: 'connected',
        identity: { emailAddress: 'mail@example.test' },
        credentials: 'fixture',
        expiresAt: null,
        expiryKnowledge: 'unknown',
        remoteRevocation: 'not_requested',
        error: null,
        createdAt: 0,
        updatedAt: 0,
      },
      grants: [
        {
          installationId: grant.installationId,
          digest: grant.digest,
          connectionId: grant.connectionId,
          generation: 1,
          version: 1,
          allowed: true,
          permissionSet: 'gmail-modify',
        },
      ],
    },
  });
  return {
    grant,
    sendName: pluginToolName(plugin, 'send_message'),
    readName: pluginToolName(plugin, 'get_message'),
  };
}
