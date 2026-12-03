import { createHash } from 'node:crypto';
import type { ConnectionGrantIdentity } from '../../application/ports/plugin-store.ts';
import type {
  TeamGroupPluginGrant,
  TeamGroupPluginStore,
} from '../../application/ports/team-group-plugin-store.ts';
import {
  groupGmailToolIds,
  isTeamGroupGmailTool,
} from '../../application/connections/providers/group-gmail-tools.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import type { createToolPermissions } from '../../application/conversations/tool-permissions.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { GMAIL_PLUGIN_ID } from '../../shared/contracts/connections.ts';
import type { TeamGroupPluginRequest, TeamGroupResult } from '../../shared/contracts/team-group.ts';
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
  currentIdentity(): ConnectionGrantIdentity | undefined;
  bindRun(runId: string, sessionId: string): Promise<void>;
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
    return isTeamGroupGmailTool(name) && options.tools.pluginIdOf(name) === GMAIL_PLUGIN_ID;
  }

  async function view(roomId: string): Promise<TeamGroupResult> {
    const current = options.currentIdentity();
    const titles = options.toolTitles();
    const saved = new Map(
      (await options.store.listTeamGroupPluginGrants(roomId)).map((grant) => [
        grant.toolName,
        grant,
      ]),
    );
    return {
      kind: 'plugin-tools',
      tools: groupGmailToolIds.flatMap((id) => {
        const toolName = pluginToolName(GMAIL_PLUGIN_ID, id);
        const title = titles.get(toolName);
        const grant = saved.get(toolName);
        const available = Boolean(current && title && activeTool(toolName));
        if (!title && !grant) return [];
        return [
          {
            toolName,
            title: title ?? id,
            available,
            allowed: available && grant !== undefined && matchesIdentity(current, grant),
            ...(available && current ? { consentRevision: consentRevision(current) } : {}),
          },
        ];
      }),
    };
  }

  return {
    async settings(input: TeamGroupPluginRequest): Promise<TeamGroupResult> {
      if (input.op === 'pluginTools') return view(input.roomId);
      if (!isTeamGroupGmailTool(input.toolName))
        return { kind: 'error', code: 'team-group-tools-unavailable' };
      const identity = input.allowed ? options.currentIdentity() : null;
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
      const current = options.currentIdentity();
      if (!current) return [];
      const saved = new Map(
        (await options.store.listTeamGroupRunPluginGrants(run.runId)).map((grant) => [
          grant.toolName,
          grant,
        ]),
      );
      if (!saved.size) return [];
      const definitions = options.tools
        .definitions({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: 'chat',
        })
        .flatMap((definition) => {
          const grant = saved.get(definition.name);
          if (!grant || !matchesIdentity(current, grant) || !activeTool(definition.name)) return [];
          const projected = {
            ...definition,
            requiresWriteOutcomeConfirmation: isConnectionWriteTool(definition.name),
          };
          grants.set(projected, grant);
          return [projected];
        });
      if (definitions.length) await options.bindRun(run.runId, run.sessionId);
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
      const current = () =>
        !signal.aborted &&
        !revocation.signal.aborted &&
        activeTool(record.name) &&
        matchesIdentity(options.currentIdentity(), grant);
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
