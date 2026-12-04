import { createHash } from 'node:crypto';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import {
  groupConnectorForTool,
  groupConnectorTools,
  isTeamGroupConnectorTool,
} from '../../application/connections/providers/group-connector-tools.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import type { createToolPermissions } from '../../application/conversations/tool-permissions.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import {
  DIDA365_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  NOTION_PLUGIN_ID,
} from '../../shared/contracts/connections.ts';
import type {
  TeamGroupPluginGroup,
  TeamGroupPluginGroupStatus,
  TeamGroupPluginRequest,
  TeamGroupPluginTool,
  TeamGroupResult,
} from '../../shared/contracts/team-group.ts';
import type { PluginRunContext } from '@limea/plugin-api';

interface Options {
  store: TeamGroupPluginStore;
  tools: {
    definitions(context: PluginRunContext): ToolDefinition[];
    pluginIdOf(name: string): string | undefined;
  };
  permissions: Pick<
    ReturnType<typeof createToolPermissions>,
    'authorizeConnectionWrite' | 'capturePluginPolicy'
  >;
  currentIdentity(pluginId: string): ConnectionGrantIdentity | undefined;
  pluginStatus?(pluginId: string): TeamGroupPluginGroupStatus;
  bindRun(pluginId: string, runId: string, sessionId: string): Promise<void>;
  toolTitles(): ReadonlyMap<string, string>;
  changed(roomId: string): void;
}

function matchesIdentity(
  current: ConnectionGrantIdentity | undefined,
  grant: ConnectionGrantIdentity,
) {
  return Boolean(
    current &&
    current.connectionId === grant.connectionId &&
    current.generation === grant.generation &&
    current.installationId === grant.installationId &&
    current.digest === grant.digest &&
    current.grantVersion === grant.grantVersion,
  );
}

function consentRevision(identity: ConnectionGrantIdentity) {
  const { connectionId, generation, installationId, digest, grantVersion } = identity;
  return createHash('sha256')
    .update(JSON.stringify([connectionId, generation, installationId, digest, grantVersion]))
    .digest('hex');
}

export function createTeamGroupPluginTools(options: Options) {
  const grants = new WeakMap<ToolDefinition, TeamGroupPluginGrant>();
  const connections = new Map<string, AbortController>();
  const grantKey = (roomId: string, name: string) => roomId + '/' + name;

  function activeTool(name: string) {
    const found = groupConnectorForTool(name);
    return Boolean(found && options.tools.pluginIdOf(name) === found.spec.pluginId);
  }

  async function view(roomId: string): Promise<TeamGroupResult> {
    const titles = options.toolTitles();
    const saved = new Map(
      (await options.store.listTeamGroupPluginGrants(roomId)).map((grant) => [
        grant.toolName,
        grant,
      ]),
    );
    const groups: TeamGroupPluginGroup[] = groupConnectorTools.map((spec) => {
      const current = options.currentIdentity(spec.pluginId);
      const status: TeamGroupPluginGroupStatus = options.pluginStatus
        ? options.pluginStatus(spec.pluginId)
        : current
          ? 'available'
          : 'not-connected';
      const tools: TeamGroupPluginTool[] =
        status === 'available'
          ? spec.toolIds.flatMap((id) => {
              const toolName = pluginToolName(spec.pluginId, id);
              const title = titles.get(toolName);
              const grant = saved.get(toolName);
              const available = Boolean(current && title && activeTool(toolName));
              if (!title && !grant) return [];
              const scopeNote: TeamGroupPluginTool['scopeNote'] =
                spec.pluginId === GITHUB_PLUGIN_ID && id === 'write'
                  ? 'github-write'
                  : spec.pluginId === DIDA365_PLUGIN_ID && id === 'get_project_tasks'
                    ? 'dida365-list-tasks'
                    : spec.pluginId === NOTION_PLUGIN_ID && id === 'request_write'
                      ? 'notion-request-write'
                      : undefined;
              return [
                {
                  pluginId: spec.pluginId,
                  pluginName: spec.pluginName,
                  toolName,
                  title: title ?? id,
                  ...(scopeNote ? { scopeNote } : {}),
                  available,
                  allowed: available && grant !== undefined && matchesIdentity(current, grant),
                  ...(available && current ? { consentRevision: consentRevision(current) } : {}),
                },
              ];
            })
          : [];
      return {
        pluginId: spec.pluginId,
        pluginName: spec.pluginName,
        status,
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
      const found = groupConnectorForTool(input.toolName);
      if (!found) return { kind: 'error', code: 'team-group-tools-unavailable' };
      const identity = input.allowed ? options.currentIdentity(found.spec.pluginId) : null;
      if (
        input.allowed &&
        (!identity ||
          input.expectedConnection !== consentRevision(identity) ||
          !activeTool(input.toolName) ||
          !options.toolTitles().has(input.toolName))
      )
        return { kind: 'error', code: 'team-group-tools-unavailable' };
      const key = grantKey(input.roomId, input.toolName);
      if (!input.allowed) {
        connections.get(key)?.abort();
        connections.delete(key);
      }
      try {
        await options.store.setTeamGroupPluginGrant({
          roomId: input.roomId,
          toolName: input.toolName,
          grant: identity ?? null,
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
      const boundPlugins = new Set<string>();
      const definitions = options.tools
        .definitions({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: 'chat',
        })
        .flatMap((definition) => {
          const grant = saved.get(definition.name);
          if (!grant || !isTeamGroupConnectorTool(definition.name)) return [];
          const found = groupConnectorForTool(definition.name);
          if (!found) return [];
          const current = options.currentIdentity(found.spec.pluginId);
          if (!matchesIdentity(current, grant) || !activeTool(definition.name)) return [];
          const projected = {
            ...definition,
            requiresWriteOutcomeConfirmation: isConnectionWriteTool(definition.name),
          };
          grants.set(projected, grant);
          boundPlugins.add(found.spec.pluginId);
          return [projected];
        });
      if (boundPlugins.size) {
        await Promise.all(
          [...boundPlugins].map((pluginId) => options.bindRun(pluginId, run.runId, run.sessionId)),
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
      const found = groupConnectorForTool(record.name);
      if (!grant || !found || record.name !== definition.name)
        throw new FileReadError('team-tools-unavailable');
      const key = grantKey(grant.roomId, record.name);
      const revocation = connections.get(key) ?? new AbortController();
      connections.set(key, revocation);
      const current = () =>
        !signal.aborted &&
        !revocation.signal.aborted &&
        activeTool(record.name) &&
        matchesIdentity(options.currentIdentity(found.spec.pluginId), grant);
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
      const scope = isConnectionWriteTool(record.name)
        ? await options.permissions.authorizeConnectionWrite(run, record, scopedSignal, pending)
        : undefined;
      if (!scope) await options.permissions.capturePluginPolicy(run, record);
      if (!current() || !(await options.store.isTeamGroupPluginExecutionActive(record.executionId)))
        throw new FileReadError('team-tools-unavailable');
      return { workspaceRoot: '', signal: scopedSignal, ...scope, pluginAccessAllowed: current };
    },
  };
}
