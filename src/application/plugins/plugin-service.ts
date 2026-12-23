import { randomUUID } from 'node:crypto';
import semver from 'semver';
import { join } from 'node:path';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import {
  inspectPlugin,
  importPlugin,
  PLUGIN_STARTUP_BUDGET_MS,
  type PluginHost,
} from '../../plugins/backend/plugin-host.ts';
import { supportsTownEvents } from '../../plugins/backend/tool-registry.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import {
  pluginId as pluginIdSchema,
  type PluginCategory,
  type PluginTier,
} from '../../shared/contracts/plugin-common.ts';
import {
  isConnectorPluginManifest,
  pluginBackgroundResource,
  pluginPanels,
  pluginWindows,
  pluginSettingsResource,
  pluginIconResource,
  pluginPermissions,
  pluginPage,
  pluginToolPresentation,
} from '../../shared/contracts/plugin-manifest.ts';
import {
  DEFAULT_PLUGIN_STATE,
  pluginCommandInputSchema,
  pluginViewMode,
  type PluginCommandInput,
  type PluginSettingsView,
  type PluginCapability,
  type PluginViewMode,
} from '../../shared/contracts/plugin-management.ts';
import type {
  ConnectionGrantIdentity,
  PluginStore,
  PluginTeamDirectGrant,
  PluginTeamDirectStore,
} from '../ports/plugin-store.ts';

import {
  pluginWindowTarget,
  type PluginWindowBinding,
  type PluginWindowInvalidation,
  type PluginWindowTarget,
} from '../../shared/contracts/plugin-windows.ts';
type TeamDirectGrantTarget = Omit<ConnectionGrantIdentity, 'grantVersion'>;

function matchesTeamDirectGrantTarget(left: TeamDirectGrantTarget, right: TeamDirectGrantTarget) {
  return (
    left.installationId === right.installationId &&
    left.digest === right.digest &&
    left.connectionId === right.connectionId &&
    left.generation === right.generation
  );
}

export function createPluginService(options: {
  store: PluginStore & Partial<PluginTeamDirectStore>;
  host: PluginHost;
  onWindowInvalidation?: (change: PluginWindowInvalidation) => void;
  dataDirectory: string;
  hostVersion?: string;
  currentTeamDirectGrant?: (pluginId: string) => ConnectionGrantIdentity | undefined;
}) {
  const host = options.host;
  let state = structuredClone(DEFAULT_PLUGIN_STATE);
  const teamDirectGrants = new Map<string, PluginTeamDirectGrant>();
  let mutations: Promise<unknown> = Promise.resolve();
  const teamDirectGrant = (pluginId: string) => {
    const grant = teamDirectGrants.get(pluginId);
    if (!grant) return undefined;
    const record = state.plugins.find((p) => p.manifest.id === pluginId);
    if (
      !record?.enabled ||
      record.pendingUpdate ||
      host.failures.has(pluginId) ||
      !isConnectorPluginManifest(record.manifest) ||
      record.installationId !== grant.installationId ||
      record.digest !== grant.digest
    )
      return undefined;
    const current = options.currentTeamDirectGrant?.(pluginId);
    return current &&
      current.grantVersion === grant.grantVersion &&
      matchesTeamDirectGrantTarget(current, grant)
      ? grant
      : undefined;
  };
  function resolveWindow(input: PluginWindowTarget): PluginWindowBinding | null {
    const target = pluginWindowTarget.parse(input);
    const record = host.installations.get(target.pluginId);
    const active = host.records.get(target.pluginId);
    if (
      !record?.enabled ||
      !record.installationId ||
      record.pendingUpdate ||
      !active ||
      active.installationId !== record.installationId ||
      active.digest !== record.digest ||
      host.failures.has(target.pluginId) ||
      host.windowActivations.get(target.pluginId) !== target.activationId
    )
      return null;
    const descriptor = pluginWindows(record.manifest).find((w) => w.id === target.windowId);
    if (!descriptor) return null;
    return {
      ...target,
      installationId: record.installationId,
      name: record.manifest.name,
      digest: record.digest,
      directory: record.directory,
      descriptor,
    };
  }
  const settings = (): PluginSettingsView => ({
    revision: state.revision,
    viewMode: state.viewMode ?? 'auto',
    plugins: state.plugins.map((p) => {
      const background = pluginBackgroundResource(p.manifest);
      const settingsEntry = pluginSettingsResource(p.manifest);
      const icon = pluginIconResource(p.manifest);
      const page = pluginPage(p.manifest);
      const toolPresentation = pluginToolPresentation(p.manifest);
      const capabilities = new Set<PluginCapability>();
      if ('memory' in p.manifest && p.manifest.memory) capabilities.add('memory');
      if (p.manifest.providers.length) capabilities.add('search');
      if ('speech' in p.manifest && p.manifest.speech.length) capabilities.add('speech');
      if (background) capabilities.add('background');
      if (settingsEntry) capabilities.add('settings');
      for (const panel of pluginPanels(p.manifest)) capabilities.add(panel.placement);
      if ('tools' in p.manifest && p.manifest.tools.length) capabilities.add('tools');
      const declared = pluginWindows(p.manifest);
      if (declared.length) capabilities.add('window');
      const loadable = p.enabled && !p.pendingUpdate && !host.failures.has(p.manifest.id);
      const activationId =
        loadable && declared.length ? host.windowActivations.get(p.manifest.id) : undefined;
      const windows = declared.length
        ? {
            items: declared.map(({ id, title }) => ({ id, title })),
            ...(activationId ? { activationId } : {}),
          }
        : undefined;
      return {
        ...(windows ? { windows } : {}),
        id: p.manifest.id,
        name: p.manifest.name,
        ...('skills' in p.manifest
          ? {
              skills: p.manifest.skills.map((entry) => ({
                name: `${p.manifest.id}:${entry.split('/').at(-2)!}`,
                title: entry.split('/').at(-2)!,
              })),
            }
          : {}),
        version: p.manifest.version,
        enabled: p.enabled,
        ...(p.tier ? { tier: p.tier } : {}),
        ...(p.category ? { category: p.category } : {}),
        ...(icon ? { iconUrl: `limea-plugin://${p.digest}/${icon}` } : {}),
        ...('tools' in p.manifest
          ? {
              tools: p.manifest.tools.map((tool) => {
                const name = pluginToolName(p.manifest.id, tool.id);
                const modes = loadable ? host.tools.registeredModes(name) : undefined;
                return {
                  pluginId: p.manifest.id,
                  pluginName: toolPresentation.name,
                  name,
                  ...(modes ? { registeredModes: [...modes] } : {}),
                  title: tool.name,
                  ...(tool.access ? { access: tool.access } : {}),
                  ...(toolPresentation.icon
                    ? { iconUrl: `limea-plugin://${p.digest}/${toolPresentation.icon}` }
                    : {}),
                };
              }),
            }
          : {}),
        capabilities: [...capabilities],
        status: p.pendingUpdate
          ? 'pending-restart'
          : !p.enabled
            ? 'disabled'
            : host.failures.has(p.manifest.id)
              ? 'failed'
              : 'active',
        ...(host.failures.has(p.manifest.id) ? { reason: host.failures.get(p.manifest.id)! } : {}),
        // 背景地址只在插件可用时下发，渲染侧不自行拼接受控资源地址。
        ...(loadable && background
          ? { backgroundUrl: `limea-plugin://${p.digest}/${background}` }
          : {}),
        permissions: pluginPermissions(p.manifest),
        ...(supportsTownEvents(p.manifest) ? { supportsTownEvents: true } : {}),
        ...(page
          ? {
              page: {
                entry: page.entry,
                resourceBase: `limea-plugin://${p.digest}/`,
                description: page.description,
                ...(page.author ? { author: page.author } : {}),
                ...(page.illustration
                  ? { illustrationUrl: `limea-plugin://${p.digest}/${page.illustration}` }
                  : {}),
              },
            }
          : {}),
        ...(isConnectorPluginManifest(p.manifest) && p.installationId
          ? {
              connectionAccess: {
                installationId: p.installationId,
                digest: p.digest,
                permissionLabel: p.manifest.connections[0]!.permissionSet,
                teamDirectEnabled: Boolean(teamDirectGrant(p.manifest.id)),
              },
            }
          : {}),
        ...(loadable && settingsEntry
          ? {
              settingsPanel: {
                entry: settingsEntry,
                resourceBase: `limea-plugin://${p.digest}/`,
              },
            }
          : {}),
        panels: loadable
          ? pluginPanels(p.manifest).map((panel) => ({
              ...panel,
              ...(activationId && windows && panel.placement !== 'teamOffice' ? { windows } : {}),
              pluginId: p.manifest.id,
              resourceBase: `limea-plugin://${p.digest}/`,
              ...('tools' in p.manifest
                ? {
                    tools: p.manifest.tools
                      .filter((tool) => tool.panelId === panel.id)
                      .map((tool) => ({
                        id: tool.id,
                        name: pluginToolName(p.manifest.id, tool.id),
                        title: tool.name,
                      })),
                  }
                : {}),
            }))
          : [],
      };
    }),
  });
  const mutate = <T>(action: () => Promise<T>): Promise<T> => {
    const task = mutations.then(action);
    mutations = task.catch(() => {});
    return task;
  };
  const synchronizeInstallations = () => {
    host.installations.clear();
    for (const p of state.plugins) host.installations.set(p.manifest.id, p);
  };
  const persist = async (next: typeof state) => {
    const previous = state;
    state = await options.store.savePluginState({
      expectedRevision: state.revision,
      state: { ...next, revision: state.revision + 1 },
    });
    synchronizeInstallations();
    for (const old of previous.plugins) {
      const id = old.manifest.id;
      const current = host.installations.get(id);
      const activationId = host.windowActivations.get(id);
      if (
        activationId &&
        (!current?.enabled ||
          current.pendingUpdate ||
          current.digest !== old.digest ||
          current.installationId !== old.installationId)
      ) {
        host.revokeWindows(id);
        options.onWindowInvalidation?.({ type: 'revoke', activationId });
      }
      if (old.installationId && old.installationId !== current?.installationId)
        options.onWindowInvalidation?.({ type: 'remove', installationId: old.installationId });
    }
  };

  return {
    tools: host.tools,
    resolveWindow,
    async windowCommand(target: PluginWindowTarget, input: PluginCommandInput) {
      if (!resolveWindow(target) || input.pluginId !== target.pluginId)
        throw new FileReadError('plugin-command-unknown');
      const parsed = pluginCommandInputSchema.parse(input);
      const result = await host.invokeCommand(
        parsed.pluginId,
        parsed.method,
        parsed.payload,
        target.windowId,
      );
      if (!resolveWindow(target)) throw new FileReadError('plugin-command-unknown');
      return result ?? null;
    },
    resources: (options?: { includeInactiveIcons?: boolean }) =>
      options?.includeInactiveIcons
        ? state.plugins.map((record) =>
            record.enabled &&
            !record.pendingUpdate &&
            !host.failures.has(record.manifest.id) &&
            host.records.has(record.manifest.id)
              ? host.records.get(record.manifest.id)!
              : { ...record, enabled: false },
          )
        : state.plugins
            .filter((p) => p.enabled)
            .flatMap((p) => {
              const active = host.records.get(p.manifest.id);
              return active ? [active] : [];
            }),

    settings,
    /** 渲染侧触发插件命令；命令不是状态变更，不进入串行变更队列。 */
    async command(input: PluginCommandInput) {
      const parsed = pluginCommandInputSchema.parse(input);
      const record = state.plugins.find((p) => p.manifest.id === parsed.pluginId);
      if (!record || !record.enabled || record.pendingUpdate)
        throw new FileReadError('plugin-command-unknown');
      const result = await host.invokeCommand(parsed.pluginId, parsed.method, parsed.payload);
      return { result: (result ?? null) as import('../../shared/contracts/json.ts').JsonValue };
    },
    async initialize() {
      state = await options.store.getPluginState();
      teamDirectGrants.clear();
      for (const grant of (await options.store.listPluginTeamDirectGrants?.()) ?? [])
        teamDirectGrants.set(grant.pluginId, grant);
      synchronizeInstallations();
      if (state.plugins.some((p) => p.pendingUpdate || !p.installationId))
        await persist({
          ...state,
          plugins: state.plugins.map((p) => ({
            ...p,
            pendingUpdate: false,
            installationId: p.installationId ?? randomUUID(),
          })),
        });
      const deadline = Date.now() + PLUGIN_STARTUP_BUDGET_MS;
      for (const plugin of state.plugins)
        if (plugin.enabled) {
          if (Date.now() >= deadline) {
            host.failures.set(plugin.manifest.id, 'search-plugin-load-failed');
            continue;
          }
          await host.load(plugin, deadline - Date.now());
        }
    },

    import(
      directory: string,
      updatePluginId?: string,
      metadata?: { tier?: PluginTier; category?: PluginCategory },
    ) {
      return mutate(async () => {
        const checked = await inspectPlugin(directory);
        const previous = state.plugins.find((p) => p.manifest.id === checked.manifest.id);
        if (updatePluginId !== undefined) {
          pluginIdSchema.parse(updatePluginId);
          if (checked.manifest.id !== updatePluginId || !previous)
            throw new FileReadError('search-plugin-update-target');
          if (previous.digest === checked.digest) return settings();
          if (!semver.gt(checked.manifest.version, previous.manifest.version))
            throw new FileReadError('search-plugin-update-version');
        } else if (previous) throw new FileReadError('search-plugin-duplicate-id');
        const imported = await importPlugin(
          directory,
          join(options.dataDirectory, 'search-plugins'),
          options.hostVersion,
        );
        const assignedTier = metadata?.tier ?? previous?.tier;
        const assignedCategory = metadata?.category ?? previous?.category;
        const record = {
          ...imported,
          installationId: previous?.installationId ?? randomUUID(),
          ...(assignedTier ? { tier: assignedTier } : {}),
          ...(assignedCategory ? { category: assignedCategory } : {}),
        };
        if (record.digest !== checked.digest) throw new FileReadError('search-plugin-changed');
        const old = previous;
        if (
          state.plugins.some(
            (p) =>
              p.manifest.id !== record.manifest.id &&
              p.manifest.providers.some((a) =>
                record.manifest.providers.some((b) => a.id === b.id),
              ),
          )
        )
          throw new FileReadError('search-duplicate-provider');
        if (old?.digest === record.digest) return settings();
        await persist({
          ...state,
          plugins: [
            ...state.plugins.map((p) =>
              p.manifest.id === record.manifest.id
                ? { ...record, enabled: old?.enabled ?? false, pendingUpdate: Boolean(old) }
                : p,
            ),
            ...(!old ? [record] : []),
          ],
        });
        return settings();
      });
    },
    setViewMode(viewMode: PluginViewMode) {
      return mutate(async () => {
        const next = pluginViewMode.parse(viewMode);
        if ((state.viewMode ?? 'auto') === next) return settings();
        await persist({ ...state, viewMode: next });
        return settings();
      });
    },
    enable(pluginId: string, enabled: boolean) {
      return mutate(async () => {
        if (typeof enabled !== 'boolean' || !state.plugins.some((p) => p.manifest.id === pluginId))
          throw new FileReadError('search-plugin-missing');
        if (enabled)
          host.memory.check(state.plugins.find((p) => p.manifest.id === pluginId)!.manifest);
        await persist({
          ...state,
          plugins: state.plugins.map((p) => (p.manifest.id === pluginId ? { ...p, enabled } : p)),
        });
        const record = state.plugins.find((p) => p.manifest.id === pluginId)!;
        if (!enabled) await host.unload(pluginId);
        else if (!record.pendingUpdate) await host.load(record);
        return settings();
      });
    },
    setTeamDirectEnabled(pluginId: string, enabled: boolean, expected?: TeamDirectGrantTarget) {
      return mutate(async () => {
        if (typeof enabled !== 'boolean') throw new FileReadError('search-plugin-missing');
        const record = state.plugins.find((p) => p.manifest.id === pluginId);
        if (!record) throw new FileReadError('search-plugin-missing');
        if (!isConnectorPluginManifest(record.manifest))
          throw new FileReadError('plugin-team-direct-unsupported');
        if (!options.store.setPluginTeamDirectGrant)
          throw new FileReadError('plugin-team-direct-unavailable');
        if (!enabled) {
          await options.store.setPluginTeamDirectGrant({ pluginId, grant: null });
          teamDirectGrants.delete(pluginId);
          return settings();
        }
        const current = options.currentTeamDirectGrant?.(pluginId);
        if (
          !record.enabled ||
          record.pendingUpdate ||
          host.failures.has(pluginId) ||
          !current ||
          !expected ||
          !matchesTeamDirectGrantTarget(current, expected) ||
          current.installationId !== record.installationId ||
          current.digest !== record.digest
        )
          throw new FileReadError('plugin-team-direct-unavailable');
        if (teamDirectGrant(pluginId)) return settings();
        await options.store.setPluginTeamDirectGrant({ pluginId, grant: current });
        teamDirectGrants.set(pluginId, { ...current, pluginId });
        return settings();
      });
    },
    teamDirectGrant,
    remove(pluginId: string) {
      return mutate(async () => {
        await persist({
          ...state,
          plugins: state.plugins.filter((p) => p.manifest.id !== pluginId),
        });
        teamDirectGrants.delete(pluginId);
        await host.unload(pluginId);
        return settings();
      });
    },

    async dispose() {
      await mutations;
      await host.dispose();
    },
  };
}
