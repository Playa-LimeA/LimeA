import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PluginTools, PluginRunContext, PluginInteractionPolicy } from '@limea/plugin-api';
import type { PluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { ConnectionError } from '../../shared/contracts/connections.ts';
import { MODE_CONFIG, panelAvailableInMode } from '../../shared/conversation-modes.ts';
import {
  pluginToolInputSchema,
  pluginToolResultSchema,
} from '../../shared/contracts/tools/plugin.ts';

export function pluginToolName(pluginId: string, id: string): `plugin_${string}` {
  return `plugin_${createHash('sha256').update(pluginId).digest('hex').slice(0, 16)}_${id}`;
}
type Hooks = Parameters<PluginTools['interaction']>[0];
export interface InteractionPolicy extends Omit<PluginInteractionPolicy, 'toolIds'> {
  toolNames: string[];
}
export type PluginConnectionFactory = (
  record: import('../../shared/contracts/plugin-management.ts').PluginRecord,
  scope: { runId: string; sessionId: string; executionId: string; signal: AbortSignal },
) => import('@limea/plugin-api').PluginConnections;
export function createPluginToolRegistry(connections?: PluginConnectionFactory) {
  const entries = new Map<
    string,
    { pluginId: string; modes: string[]; definition: ToolDefinition }
  >();
  const interactions = new Map<string, Hooks>();
  const owners = new Map<string, string>();
  const controllers = new Map<string, AbortController>();
  return {
    facade(
      manifest: PluginManifest,
      alive: () => boolean,
      record?: import('../../shared/contracts/plugin-management.ts').PluginRecord,
    ): PluginTools {
      const controller = new AbortController();
      controllers.set(manifest.id, controller);
      return {
        register(id, handler) {
          const descriptor =
            'tools' in manifest ? manifest.tools.find((tool) => tool.id === id) : undefined;
          if (!alive() || !descriptor || typeof handler !== 'function')
            throw new Error('plugin-tool-undeclared');
          const panel =
            'panels' in manifest
              ? manifest.panels.find((item) => item.id === descriptor.panelId)
              : undefined;
          const modes = descriptor.modes.filter(
            (mode) => !descriptor.panelId || (panel && panelAvailableInMode(panel, mode)),
          );
          const name = pluginToolName(manifest.id, id);
          if (entries.has(name)) throw new Error('plugin-tool-duplicate');
          if (descriptor.inputSchema.type !== 'object') throw new Error('plugin-tool-schema');
          // Reuse the installed schema converter. Unsupported schemas fail at registration.
          const schema = z.fromJSONSchema(descriptor.inputSchema);
          const entry = {
            pluginId: manifest.id,
            modes,
            definition: {
              name,
              description: descriptor.description,
              inputSchema: schema,
              async execute(input, scope) {
                const mode = scope.conversationMode ?? 'work';
                if (
                  !alive() ||
                  !MODE_CONFIG[mode].available ||
                  !modes.includes(mode) ||
                  !scope.runId ||
                  !scope.sessionId ||
                  !scope.executionId
                )
                  throw new FileReadError('plugin-tool-unavailable');
                const context = { runId: scope.runId, sessionId: scope.sessionId, mode };
                const owner = owners.get(context.runId);
                if (owner && owner !== manifest.id)
                  throw new FileReadError('plugin-interaction-busy');
                const policy = await interactions.get(manifest.id)?.policy(context);
                if (policy && !policy.toolIds.includes(id))
                  throw new FileReadError('plugin-tool-out-of-turn');
                const parsed = schema.safeParse(input);
                if (!parsed.success) throw new FileReadError('plugin-tool-invalid-input');
                if (interactions.has(manifest.id)) owners.set(context.runId, manifest.id);
                const signal = AbortSignal.any([scope.signal, controller.signal]);
                signal.throwIfAborted();
                const lifetime = new AbortController();
                let data;
                try {
                  data = await handler(pluginToolInputSchema.parse(parsed.data), {
                    ...context,
                    executionId: scope.executionId,
                    signal,
                    ...(manifest.apiVersion === 10 &&
                    manifest.connections.length > 0 &&
                    connections &&
                    record
                      ? {
                          connections: connections(record, {
                            ...context,
                            executionId: scope.executionId,
                            signal: AbortSignal.any([signal, lifetime.signal]),
                          }),
                        }
                      : {}),
                    ...(manifest.apiVersion === 8 && scope.privateModel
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
                  if (error instanceof ConnectionError) throw new FileReadError(error.code);
                  if (
                    manifest.apiVersion === 10 &&
                    error instanceof Error &&
                    /^connection-[a-z-]{1,64}$/.test(error.message)
                  )
                    throw new FileReadError(error.message);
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
            } satisfies ToolDefinition,
          };
          entries.set(name, entry);
          return () => {
            if (entries.get(name) === entry) entries.delete(name);
          };
        },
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
    assertRegistered(manifest: PluginManifest) {
      if (
        'tools' in manifest &&
        manifest.tools.some((tool) => !entries.has(pluginToolName(manifest.id, tool.id)))
      )
        throw new Error('plugin-tool-missing');
    },
    definitions(context: PluginRunContext) {
      return MODE_CONFIG[context.mode].available
        ? [...entries.values()]
            .filter((entry) => entry.modes.includes(context.mode))
            .map((entry) => entry.definition)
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
        toolNames: policy.toolIds.map((id) => pluginToolName(owner, id)),
      };
    },
    async finished(context: PluginRunContext) {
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
