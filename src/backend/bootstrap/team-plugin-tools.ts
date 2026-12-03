import type { PluginTeamDirectGrant } from '../../application/ports/plugin-store.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { teamCanCallPlugin } from '../../shared/contracts/team-notice.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import { applyConnectionToolPolicy } from './connection-tool-policy.ts';
import type { PluginRunContext } from '@limea/plugin-api';

export interface TeamPluginToolDeps {
  tools: {
    pluginIdOf(name: string): string | undefined;
    definitions(context: PluginRunContext, townActor?: null): ToolDefinition[];
    requiresWriteApproval(name: string): boolean;
    validateInput(name: string, input: unknown): void;
  };
  teamDirectGrant(pluginId: string): PluginTeamDirectGrant | undefined;
  hasTeamReadResult(runId: string): Promise<boolean>;
  permissions: {
    authorizeConnectionWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope>;
    authorizePluginWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope>;
    capturePluginPolicy(run: RunRecord, execution: ToolExecution): Promise<void>;
  };
}

/** 工具定义捕获本步的团队授权，审批、执行和连接请求都复核同一份授权。 */
export function createTeamPluginToolGate(deps: TeamPluginToolDeps) {
  const canUsePlugins = (run: Pick<RunRecord, 'sessionId' | 'requestKey' | 'inputMessageId'>) =>
    isTeamDirectSession(run.sessionId) &&
    teamCanCallPlugin(run.requestKey, run.inputMessageId, true);
  const readGrant = (toolName: string) => {
    const pluginId = deps.tools.pluginIdOf(toolName);
    return pluginId ? deps.teamDirectGrant(pluginId) : undefined;
  };

  return {
    project(
      run: Pick<
        RunRecord,
        'runId' | 'sessionId' | 'conversationMode' | 'requestKey' | 'inputMessageId'
      >,
    ): ToolDefinition[] {
      if (!canUsePlugins(run)) return [];
      const context = {
        runId: run.runId,
        sessionId: run.sessionId,
        mode: run.conversationMode ?? 'chat',
      } as const;
      return applyConnectionToolPolicy(
        deps.tools.definitions(context, null).flatMap((tool) => {
          const grant = readGrant(tool.name);
          return grant ? [{ ...tool, authorizationContext: grant }] : [];
        }),
      );
    },
    async authorize(
      run: RunRecord,
      record: ToolExecution,
      signal: AbortSignal,
      pending: () => Promise<void>,
      definition?: ToolDefinition,
    ): Promise<ToolScope> {
      const grant = readGrant(record.name);
      if (
        !grant ||
        definition?.name !== record.name ||
        definition.authorizationContext !== grant ||
        !canUsePlugins(run)
      )
        throw new FileReadError('team-tools-unavailable');
      const pluginAccessAllowed = () => deps.teamDirectGrant(grant.pluginId) === grant;
      if ((await deps.hasTeamReadResult(run.runId)) || !pluginAccessAllowed())
        throw new FileReadError('team-tools-unavailable');

      let scope: ToolScope;
      if (isConnectionWriteTool(record.name)) {
        scope = await deps.permissions.authorizeConnectionWrite(run, record, signal, pending);
      } else if (deps.tools.requiresWriteApproval(record.name)) {
        deps.tools.validateInput(record.name, record.input);
        scope = await deps.permissions.authorizePluginWrite(run, record, signal, pending);
      } else {
        await deps.permissions.capturePluginPolicy(run, record);
        scope = { workspaceRoot: '', signal };
      }

      if ((await deps.hasTeamReadResult(run.runId)) || !pluginAccessAllowed())
        throw new FileReadError('team-tools-unavailable');
      return { ...scope, pluginAccessAllowed };
    },
  };
}
