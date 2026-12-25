import { createHash } from 'node:crypto';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginGrantIdentity,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import type { createToolPermissions } from '../../application/conversations/tool-permissions.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type {
  TeamGroupPluginGroup,
  TeamGroupPluginGroupStatus,
  TeamGroupPluginRequest,
  TeamGroupPluginTool,
  TeamGroupResult,
} from '../../shared/contracts/team-group.ts';
import type { PluginRunContext } from '@limea/plugin-api';

export interface DeclaredGroupPluginTool {
  id: string;
  toolName: string;
  title: string;
  groupNote?: string;
}

export interface DeclaredGroupPlugin {
  pluginId: string;
  pluginName: string;
  isConnector: boolean;
  status: TeamGroupPluginGroupStatus;
  identity?: TeamGroupPluginGrantIdentity;
  tools: readonly DeclaredGroupPluginTool[];
}

interface Options {
  store: TeamGroupPluginStore;
  tools: {
    definitions(context: PluginRunContext): ToolDefinition[];
    pluginIdOf(name: string): string | undefined;
    registeredModes?(name: string): readonly string[] | undefined;
    requiresWriteApproval(name: string): boolean;
    validateInput(name: string, input: unknown): void;
  };
  permissions: Pick<
    ReturnType<typeof createToolPermissions>,
    'authorizeConnectionWrite' | 'authorizePluginWrite' | 'capturePluginPolicy'
  >;
  listPlugins(): readonly DeclaredGroupPlugin[];
  bindConnectionRun?(pluginId: string, runId: string, sessionId: string): Promise<void>;
  changed(roomId: string): void;
}

function matchesIdentity(
  current: TeamGroupPluginGrantIdentity | undefined,
  grant: TeamGroupPluginGrantIdentity,
) {
  return Boolean(
    current &&
    current.installationId === grant.installationId &&
    current.digest === grant.digest &&
    (current.connectionId ?? null) === (grant.connectionId ?? null) &&
    (current.generation ?? null) === (grant.generation ?? null) &&
    (current.grantVersion ?? null) === (grant.grantVersion ?? null),
  );
}

function consentRevision(identity: TeamGroupPluginGrantIdentity) {
  const { installationId, digest, connectionId, generation, grantVersion } = identity;
  return createHash('sha256')
    .update(
      JSON.stringify([
        connectionId ?? null,
        generation ?? null,
        installationId,
        digest,
        grantVersion ?? null,
      ]),
    )
    .digest('hex');
}

export function createTeamGroupPluginTools(options: Options) {
  const grants = new WeakMap<ToolDefinition, TeamGroupPluginGrant>();
  const connections = new Map<string, AbortController>();
  const grantKey = (roomId: string, name: string) => roomId + '/' + name;

  function findDeclaredTool(toolName: string) {
    for (const plugin of options.listPlugins()) {
      const tool = plugin.tools.find((item) => item.toolName === toolName);
      if (tool) return { plugin, tool };
    }
    return undefined;
  }

  function activeTool(pluginId: string, toolName: string) {
    return (
      options.tools.pluginIdOf(toolName) === pluginId &&
      (options.tools.registeredModes
        ? Boolean(options.tools.registeredModes(toolName)?.includes('group'))
        : true)
    );
  }

  async function view(roomId: string): Promise<TeamGroupResult> {
    const saved = new Map(
      (await options.store.listTeamGroupPluginGrants(roomId)).map((grant) => [
        grant.toolName,
        grant,
      ]),
    );
    const groups: TeamGroupPluginGroup[] = options.listPlugins().map((plugin) => {
      const current = plugin.identity;
      const tools: TeamGroupPluginTool[] =
        plugin.status === 'available'
          ? plugin.tools.map((tool) => {
              const grant = saved.get(tool.toolName);
              const available = Boolean(current && activeTool(plugin.pluginId, tool.toolName));
              return {
                pluginId: plugin.pluginId,
                pluginName: plugin.pluginName,
                toolName: tool.toolName,
                title: tool.title,
                ...(tool.groupNote ? { scopeNote: tool.groupNote } : {}),
                available,
                allowed: available && grant !== undefined && matchesIdentity(current, grant),
                ...(available && current ? { consentRevision: consentRevision(current) } : {}),
              };
            })
          : [];
      return {
        pluginId: plugin.pluginId,
        pluginName: plugin.pluginName,
        status: plugin.status,
        tools,
      };
    });
    return {
      kind: 'plugin-tools',
      tools: groups.flatMap((group) => group.tools),
      groups,
    };
  }

  return {
    async settings(input: TeamGroupPluginRequest): Promise<TeamGroupResult> {
      if (input.op === 'pluginTools') return view(input.roomId);
      const key = grantKey(input.roomId, input.toolName);
      if (!input.allowed) {
        connections.get(key)?.abort();
        connections.delete(key);
        try {
          await options.store.setTeamGroupPluginGrant({
            roomId: input.roomId,
            toolName: input.toolName,
            grant: null,
          });
        } catch {
          return { kind: 'error', code: 'team-group-tools-unavailable' };
        }
        options.changed(input.roomId);
        return view(input.roomId);
      }
      const found = findDeclaredTool(input.toolName);
      const identity = found?.plugin.status === 'available' ? found.plugin.identity : undefined;
      if (
        !found ||
        !identity ||
        input.expectedConnection !== consentRevision(identity) ||
        !activeTool(found.plugin.pluginId, input.toolName)
      )
        return { kind: 'error', code: 'team-group-tools-unavailable' };
      try {
        await options.store.setTeamGroupPluginGrant({
          roomId: input.roomId,
          toolName: input.toolName,
          grant: identity,
        });
      } catch {
        return { kind: 'error', code: 'team-group-tools-unavailable' };
      }
      options.changed(input.roomId);
      return view(input.roomId);
    },

    async project(run: RunRecord): Promise<ToolDefinition[]> {
      const saved = new Map(
        (await options.store.listTeamGroupRunPluginGrants(run.runId)).map((grant) => [
          grant.toolName,
          grant,
        ]),
      );
      if (!saved.size) return [];
      const pluginsById = new Map(options.listPlugins().map((plugin) => [plugin.pluginId, plugin]));
      const boundConnectors = new Set<string>();
      const definitions = options.tools
        .definitions({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: 'group',
        })
        .flatMap((definition) => {
          const grant = saved.get(definition.name);
          if (!grant) return [];
          const plugin = pluginsById.get(grant.pluginId);
          if (
            !plugin ||
            plugin.status !== 'available' ||
            !plugin.tools.some((tool) => tool.toolName === definition.name) ||
            !matchesIdentity(plugin.identity, grant) ||
            !activeTool(plugin.pluginId, definition.name)
          )
            return [];
          const projected = {
            ...definition,
            requiresWriteOutcomeConfirmation: isConnectionWriteTool(definition.name),
          };
          grants.set(projected, grant);
          if (plugin.isConnector) boundConnectors.add(plugin.pluginId);
          return [projected];
        });
      if (boundConnectors.size && options.bindConnectionRun) {
        await Promise.all(
          [...boundConnectors].map((pluginId) =>
            options.bindConnectionRun!(pluginId, run.runId, run.sessionId),
          ),
        );
      }
      return definitions;
    },

    async authorize(
      run: RunRecord,
      record: ToolExecution,
      signal: AbortSignal,
      pending: () => Promise<void>,
      definition: ToolDefinition,
    ): Promise<ToolScope> {
      const grant = grants.get(definition);
      if (!grant || record.name !== definition.name)
        throw new FileReadError('team-tools-unavailable');
      const key = grantKey(grant.roomId, record.name);
      const revocation = connections.get(key) ?? new AbortController();
      connections.set(key, revocation);
      const current = () => {
        if (signal.aborted || revocation.signal.aborted) return false;
        const found = findDeclaredTool(record.name);
        return Boolean(
          found &&
          found.plugin.pluginId === grant.pluginId &&
          found.plugin.status === 'available' &&
          activeTool(found.plugin.pluginId, record.name) &&
          matchesIdentity(found.plugin.identity, grant),
        );
      };
      if (
        !current() ||
        !(await options.store.bindTeamGroupPluginExecution({
          runId: run.runId,
          executionId: record.executionId,
          toolName: record.name,
          grantId: grant.grantId,
        }))
      )
        throw new FileReadError('team-tools-unavailable');
      const scopedSignal = AbortSignal.any([signal, revocation.signal]);
      let scope: ToolScope | undefined;
      if (isConnectionWriteTool(record.name)) {
        scope = await options.permissions.authorizeConnectionWrite(
          run,
          record,
          scopedSignal,
          pending,
        );
      } else if (options.tools.requiresWriteApproval(record.name)) {
        options.tools.validateInput(record.name, record.input);
        scope = await options.permissions.authorizePluginWrite(run, record, scopedSignal, pending);
      } else {
        await options.permissions.capturePluginPolicy(run, record);
      }
      if (!current() || !(await options.store.isTeamGroupPluginExecutionActive(record.executionId)))
        throw new FileReadError('team-tools-unavailable');
      return { workspaceRoot: '', signal: scopedSignal, ...scope, pluginAccessAllowed: current };
    },
  };
}
