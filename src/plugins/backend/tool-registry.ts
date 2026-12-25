import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
export { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { z } from 'zod';
import type { PluginTools, PluginRunContext, PluginInteractionPolicy } from '@limea/plugin-api';
import {
  isConnectorPluginManifest,
  pluginPermissions,
  TOWN_EVENTS_PERMISSION,
  type PluginManifest,
} from '../../shared/contracts/plugin-manifest.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { ConnectionError } from '../../shared/contracts/connections.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import {
  MODE_CONFIG,
  panelAvailableInMode,
  type ConversationMode,
} from '../../shared/conversation-modes.ts';
import {
  pluginToolInputSchema,
  pluginToolResultSchema,
} from '../../shared/contracts/tools/plugin.ts';

type Hooks = Parameters<PluginTools['interaction']>[0];
const connectionFailureDetails: Record<string, string> = {
  'connection-invalid-write':
    '请求尚未发送。请按当前工具的操作名称、目标 ID 和参数格式修正，不要传请求方法或路径。',
  'connection-write-rejected': '服务商明确拒绝了请求参数；请核对对应操作的参考资料和目标字段类型。',
  'connection-capability-denied': '服务商未授予此操作能力；请检查集成授权和页面共享范围。',
  'connection-object-unavailable': '对象不存在或当前连接无法访问，请核对目标 ID 和共享范围。',
  'connection-write-in-progress': '本次请求尚未发送，其他写入仍在执行或等待核对。',
  'connection-write-unknown': '请求可能已经生效。先读取目标核对，不要自动重复写入。',
};
function validatedInput(schema: z.ZodType, input: unknown) {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new FileReadError(
      'plugin-tool-invalid-input',
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')
        .slice(0, 1500),
    );
  return pluginToolInputSchema.parse(parsed.data);
}
export interface InteractionPolicy extends Omit<PluginInteractionPolicy, 'toolIds'> {
  toolNames: string[];
}
export type PluginConnectionFactory = (
  record: import('../../shared/contracts/plugin-management.ts').PluginRecord,
  scope: {
    runId: string;
    sessionId: string;
    executionId: string;
    signal: AbortSignal;
    pluginAccessAllowed?: () => boolean;
  },
) => import('@limea/plugin-api').PluginConnections;
/** 支持私有模型能力的接口版本；新增版本时同步补测试。 */
const PRIVATE_MODEL_VERSIONS = new Set([8, 11, 12, 13, 14, 15, 16]);
export const TOWN_PLUGIN_ID = 'chat.town';
export function supportsTownResidents(manifest: PluginManifest): boolean {
  const permissions = pluginPermissions(manifest);
  return (
    manifest.id === TOWN_PLUGIN_ID &&
    permissions.includes('character:town-state') &&
    permissions.includes('character:town-residents')
  );
}
export function supportsTownEvents(manifest: PluginManifest): boolean {
  const permissions = pluginPermissions(manifest);
  return (
    manifest.apiVersion >= 16 &&
    supportsTownResidents(manifest) &&
    permissions.includes(TOWN_EVENTS_PERMISSION)
  );
}

export type TownToolActor = Readonly<{ characterId: string; residentGeneration: number }>;
type TownToolGrant = Readonly<{ context: PluginRunContext; actor: TownToolActor }>;
export type TownToolActorResolver = (context: PluginRunContext) => Promise<TownToolActor | null>;

export function createPluginToolRegistry(
  connections?: PluginConnectionFactory,
  resolveTownActor?: TownToolActorResolver,
) {
  const userRuns = new Map<string, PluginRunContext>();
  function admitted(context: PluginRunContext) {
    const grant = userRuns.get(context.runId);
    return grant?.sessionId === context.sessionId && grant.mode === context.mode;
  }
  function available(
    entry: { modes: ConversationMode[]; userOnly: boolean },
    context: PluginRunContext,
  ) {
    return entry.modes.includes(context.mode) && (!entry.userOnly || admitted(context));
  }
  const entries = new Map<
    string,
    {
      pluginId: string;
      userOnly: boolean;
      modes: ConversationMode[];
      /** 未声明的旧清单按只读处理，仍走策略快照但不弹审批。 */
      access: 'read' | 'write' | 'local';
      schema: z.ZodType;
      definition: ToolDefinition;
      townDefinition?: (grant: TownToolGrant) => ToolDefinition;
    }
  >();
  const interactions = new Map<string, Hooks>();
  const owners = new Map<string, string>();
  const controllers = new Map<string, AbortController>();
  return {
    admitUserRun(context: PluginRunContext) {
      if (context.mode === 'work' || context.mode === 'chat')
        userRuns.set(context.runId, { ...context });
    },
    assertRunAccess(name: string, context: PluginRunContext) {
      if (entries.get(name)?.userOnly && !admitted(context))
        throw new FileReadError('plugin-tool-unavailable');
    },
    facade(
      manifest: PluginManifest,
      alive: () => boolean,
      record?: import('../../shared/contracts/plugin-management.ts').PluginRecord,
    ): PluginTools {
      const controller = new AbortController();
      controllers.set(manifest.id, controller);
      const townTool = manifest.id === TOWN_PLUGIN_ID;
      const register = (
        id: string,
        handler: Parameters<PluginTools['register']>[1],
        userOnly: boolean,
      ) => {
        const descriptor =
          'tools' in manifest ? manifest.tools.find((tool) => tool.id === id) : undefined;
        if (!alive() || !descriptor || typeof handler !== 'function')
          throw new Error('plugin-tool-undeclared');
        const panel =
          'panels' in manifest
            ? manifest.panels.find((item) => item.id === descriptor.panelId)
            : undefined;
        const modes = descriptor.modes.filter((mode) =>
          mode === 'group'
            ? manifest.apiVersion >= 19 && !descriptor.panelId && !userOnly
            : MODE_CONFIG[mode].available &&
              (!descriptor.panelId || (panel && panelAvailableInMode(panel, mode))),
        );
        const name = pluginToolName(manifest.id, id);
        if (entries.has(name)) throw new Error('plugin-tool-duplicate');
        if (descriptor.inputSchema.type !== 'object') throw new Error('plugin-tool-schema');
        // Reuse the installed schema converter. Unsupported schemas fail at registration.
        const schema = z.fromJSONSchema(descriptor.inputSchema);
        const definition = (grant?: TownToolGrant): ToolDefinition => ({
          name,
          description: `Plugin: plugin://${manifest.id}. An @ mention requests this plugin for that message.\n${descriptor.description}`,
          inputSchema: schema,
          async execute(input, scope) {
            if (scope.pluginAccessAllowed?.() === false)
              throw new FileReadError('team-tools-unavailable');
            const teamGroup = Boolean(scope.sessionId && isTeamGroupSessionId(scope.sessionId));
            const mode = teamGroup ? 'group' : (scope.conversationMode ?? 'work');
            const modeAvailable = mode === 'group' ? teamGroup : MODE_CONFIG[mode].available;
            if (
              !alive() ||
              !modeAvailable ||
              !modes.includes(mode) ||
              !scope.runId ||
              !scope.sessionId ||
              !scope.executionId
            )
              throw new FileReadError('plugin-tool-unavailable');
            const context = { runId: scope.runId, sessionId: scope.sessionId, mode };
            const assertActive = () => {
              if (!alive() || entries.get(name) !== entry || (userOnly && !admitted(context)))
                throw new FileReadError('plugin-tool-unavailable');
            };
            assertActive();
            let actor: TownToolActor | undefined;
            if (townTool) {
              if (
                !grant ||
                mode !== 'chat' ||
                context.runId !== grant.context.runId ||
                context.sessionId !== grant.context.sessionId
              )
                throw new FileReadError('plugin-tool-unavailable');
              scope.signal.throwIfAborted();
              const current = await resolveTownActor?.(context);
              if (
                !current ||
                current.characterId !== grant.actor.characterId ||
                current.residentGeneration !== grant.actor.residentGeneration
              )
                throw new FileReadError('plugin-tool-unavailable');
              actor = current;
            }
            const owner = owners.get(context.runId);
            if (owner && owner !== manifest.id) throw new FileReadError('plugin-interaction-busy');
            const policy = await interactions.get(manifest.id)?.policy(context);
            if (scope.pluginAccessAllowed?.() === false)
              throw new FileReadError('team-tools-unavailable');
            if (policy && !policy.toolIds.includes(id))
              throw new FileReadError('plugin-tool-out-of-turn');
            assertActive();
            const parsed = validatedInput(schema, input);
            if (interactions.has(manifest.id)) owners.set(context.runId, manifest.id);
            const signal = AbortSignal.any([scope.signal, controller.signal]);
            signal.throwIfAborted();
            const lifetime = new AbortController();
            let data;
            try {
              data = await handler(parsed, {
                ...context,
                executionId: scope.executionId,
                signal,
                ...(actor ?? {}),
                ...(isConnectorPluginManifest(manifest) && connections && record
                  ? {
                      connections: connections(record, {
                        ...context,
                        executionId: scope.executionId,
                        signal: AbortSignal.any([signal, lifetime.signal]),
                        ...(scope.pluginAccessAllowed
                          ? { pluginAccessAllowed: scope.pluginAccessAllowed }
                          : {}),
                      }),
                    }
                  : {}),
                ...(!isConnectorPluginManifest(manifest) &&
                PRIVATE_MODEL_VERSIONS.has(manifest.apiVersion) &&
                scope.privateModel
                  ? {
                      privateModel: {
                        imageInputSupported: scope.privateModel.imageInputSupported,
                        request: (input, cancellation) =>
                          scope.privateModel!.request(
                            input,
                            AbortSignal.any([
                              signal,
                              lifetime.signal,
                              ...(cancellation ? [cancellation] : []),
                            ]),
                          ),
                      },
                    }
                  : {}),
              });
            } catch (error) {
              if (error instanceof ConnectionError)
                throw new FileReadError(error.code, connectionFailureDetails[error.code]);
              if (
                isConnectorPluginManifest(manifest) &&
                error instanceof Error &&
                /^connection-[a-z-]{1,64}$/.test(error.message)
              )
                throw new FileReadError(error.message, connectionFailureDetails[error.message]);
              throw error;
            } finally {
              lifetime.abort();
            }
            signal.throwIfAborted();
            return pluginToolResultSchema.parse({
              type: 'plugin',
              pluginId: manifest.id,
              toolId: id,
              title: descriptor.name,
              data,
            });
          },
        });
        const entry = {
          userOnly,
          pluginId: manifest.id,
          schema,
          access: descriptor.access ?? 'read',
          modes,
          definition: definition(),
          ...(supportsTownResidents(manifest) ? { townDefinition: definition } : {}),
        };
        entries.set(name, entry);
        return () => {
          if (entries.get(name) === entry) entries.delete(name);
        };
      };
      return {
        register: (id, handler) => register(id, handler, false),
        registerForUserRun: (id, handler) => register(id, handler, true),
        interaction(hooks) {
          if (!alive() || interactions.has(manifest.id))
            throw new Error('plugin-interaction-duplicate');
          interactions.set(manifest.id, hooks);
          return () => {
            if (interactions.get(manifest.id) === hooks) interactions.delete(manifest.id);
          };
        },
      };
    },
    registeredModes(name: string) {
      return entries.get(name)?.modes;
    },
    pluginIdOf(name: string) {
      return entries.get(name)?.pluginId;
    },
    assertRegistered(manifest: PluginManifest) {
      if (
        'tools' in manifest &&
        manifest.tools.some((tool) => !entries.has(pluginToolName(manifest.id, tool.id)))
      )
        throw new Error('plugin-tool-missing');
    },
    /** 写工具走严格授权路径；只读与只写插件自身存储的工具只做尽力而为的策略快照。 */
    requiresWriteApproval(name: string) {
      return entries.get(name)?.access === 'write';
    },
    validateInput(name: string, input: unknown) {
      const entry = entries.get(name);
      if (!entry) throw new FileReadError('plugin-tool-unavailable');
      validatedInput(entry.schema, input);
    },
    definitions(context: PluginRunContext, townActor?: TownToolActor | null) {
      const enabled =
        context.mode === 'group'
          ? isTeamGroupSessionId(context.sessionId)
          : MODE_CONFIG[context.mode].available;
      return enabled
        ? [...entries.values()]
            .filter((entry) => available(entry, context))
            .flatMap((entry) => {
              if (entry.pluginId !== TOWN_PLUGIN_ID) return [entry.definition];
              if (context.mode !== 'chat' || !townActor || !entry.townDefinition) return [];
              return [entry.townDefinition({ context, actor: townActor })];
            })
        : [];
    },
    async policy(context: PluginRunContext): Promise<InteractionPolicy | null> {
      const owner = owners.get(context.runId);
      if (!owner) return null;
      if (!interactions.has(owner)) throw new FileReadError('plugin-tool-unavailable');
      const policy = await interactions.get(owner)?.policy(context);
      if (!policy) return null;
      return {
        ...policy,
        revision: `${owner}:${policy.revision}`,
        // 重试会强制选择第一项，必须与本轮提供给模型的工具范围一致。
        toolNames: policy.toolIds
          .map((id) => pluginToolName(owner, id))
          .filter((name) => {
            const entry = entries.get(name);
            return entry && available(entry, context);
          }),
      };
    },
    async finished(context: PluginRunContext) {
      userRuns.delete(context.runId);
      const owner = owners.get(context.runId);
      try {
        if (owner) await interactions.get(owner)?.finished(context);
      } finally {
        owners.delete(context.runId);
      }
    },
    remove(pluginId: string) {
      controllers.get(pluginId)?.abort();
      controllers.delete(pluginId);
      interactions.delete(pluginId);
      for (const [name, entry] of entries) if (entry.pluginId === pluginId) entries.delete(name);
      // Retain run ownership until release: disabling a plugin must not hand its live run to another.
    },
  };
}
