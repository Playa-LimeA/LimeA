import { join } from 'node:path';
import type { SearchStore } from '../ports/search-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { anysearchProvider } from '../../integrations/search/anysearch.ts';
import { deepseekProvider } from '../../integrations/search/deepseek.ts';
import { createSearchPluginHost, importSearchPlugin } from '../../plugins/backend/search-host.ts';
import { PLUGIN_STARTUP_BUDGET_MS } from '../../plugins/backend/plugin-host.ts';
import { createSearchHttp, searchError } from '../../infrastructure/web/search-http.ts';
import { abortable } from '../../infrastructure/web/network.ts';
import {
  DEFAULT_SEARCH_STATE,
  publicSearchConfigSchema,
  searchProviderId,
  pluginBackgroundResource,
  pluginCommandInputSchema,
  type PluginCommandInput,
  type PluginDialogRequest,
  type PluginDialogResult,
  type SearchPlan,
  type SearchSettingsView,
  type SearchCredentialRequest,
  type PublicSearchConfig,
} from '../../shared/contracts/web-search.ts';
import {
  WEB_SEARCH_TIMEOUT_MS,
  WEB_SEARCH_MAX_RESULT_BYTES,
  webSearchInputSchema,
  webSearchResultSchema,
  searchSourceSchema,
  type WebSearchResult,
  type SearchSource,
} from '../../shared/contracts/tools/web-search.ts';

const safeCodes = new Set([
  'search-key-required',
  'search-domain-not-approved',
  'search-request-limit',
  'search-invalid-endpoint',
  'search-invalid-request',
  'search-private-network-denied',
  'search-auth-failed',
  'search-quota-exhausted',
  'search-rate-limited',
  'search-redirect-denied',
  'search-service-unavailable',
  'search-response-too-large',
  'search-invalid-response',
]);
export function createSearchService(options: {
  store: SearchStore;
  dataDirectory: string;
  hostVersion?: string;
  resolveCredential(request: SearchCredentialRequest): Promise<string | null>;
  /** 插件文件选择桥接：转发到主进程对话框，路径只回给插件不回给渲染进程。 */
  pluginDialog?: (request: PluginDialogRequest) => Promise<PluginDialogResult>;
  http?: typeof createSearchHttp;
}) {
  const host = createSearchPluginHost(options.hostVersion, undefined, {
    ...(options.pluginDialog ? { dialog: options.pluginDialog } : {}),
    dataRoot: options.dataDirectory,
  });
  host.registerBuiltin(anysearchProvider);
  host.registerBuiltin(deepseekProvider);
  let state = structuredClone(DEFAULT_SEARCH_STATE);
  let mutations: Promise<unknown> = Promise.resolve();
  const active = new Map<AbortController, string>();
  host.onDisable((id) => {
    for (const [controller, owner] of active)
      if (owner === id) controller.abort(searchError('search-source-disabled'));
  });
  const defaultEndpoint = (id: string): string =>
    id === 'limea.anysearch'
      ? 'https://api.anysearch.com/'
      : id === 'limea.deepseek'
        ? 'https://api.deepseek.com/'
        : 'https://example.com/';
  const configFor = (id: string): PublicSearchConfig =>
    state.sources[id]?.config ?? {
      endpoint: defaultEndpoint(id),
      credentialConfigured: false,
      options: {},
    };
  const availability = (id: string) => {
    const found = host.providers.get(id);
    if (!found) return { status: 'missing' as const, reason: 'search-source-unavailable' };
    if (id !== 'limea.anysearch' && id !== 'limea.deepseek' && !state.sources[id])
      return { status: 'unconfigured' as const, reason: 'search-config-required' };
    try {
      const result = found.provider.checkConfig(structuredClone(configFor(id)));
      if (result?.status === 'ready') return { status: 'ready' as const };
      if (result?.status === 'unconfigured' || result?.status === 'invalid')
        return {
          status: result.status,
          reason:
            typeof result.reason === 'string' && /^[a-z0-9-]{1,128}$/.test(result.reason)
              ? result.reason
              : 'search-config-invalid',
        };
      return { status: 'invalid' as const, reason: 'search-config-invalid' };
    } catch {
      return { status: 'invalid' as const, reason: 'search-config-invalid' };
    }
  };
  const settings = (): SearchSettingsView => {
    const names = new Map<string, string>([
      ['limea.anysearch', 'AnySearch'],
      ['limea.deepseek', 'DeepSeek'],
    ]);
    for (const plugin of state.plugins)
      for (const p of plugin.manifest.providers) names.set(p.id, p.name);
    if (state.selectedProviderId && !names.has(state.selectedProviderId))
      names.set(state.selectedProviderId, state.selectedProviderId);
    return {
      revision: state.revision,
      selectedProviderId: state.selectedProviderId,
      providers: [...names].map(([id, name]) => ({
        id,
        name,
        ...availability(id),
        config: structuredClone(configFor(id)),
        revision: state.sources[id]?.revision ?? 0,
      })),
      plugins: state.plugins.map((p) => {
        const background = pluginBackgroundResource(p.manifest);
        const loadable = p.enabled && !p.pendingUpdate && !host.failures.has(p.manifest.id);
        return {
          id: p.manifest.id,
          name: p.manifest.name,
          version: p.manifest.version,
          enabled: p.enabled,
          status: p.pendingUpdate
            ? 'pending-restart'
            : !p.enabled
              ? 'disabled'
              : host.failures.has(p.manifest.id)
                ? 'failed'
                : 'active',
          ...(host.failures.has(p.manifest.id)
            ? { reason: host.failures.get(p.manifest.id)! }
            : {}),
          // 背景地址只在插件可用时下发，渲染侧不自行拼接受控资源地址。
          ...(loadable && background
            ? { backgroundUrl: `limea-plugin://${p.digest}/${background}` }
            : {}),
        };
      }),
    };
  };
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
    state = await options.store.saveSearchState({
      expectedRevision: state.revision,
      state: { ...next, revision: state.revision + 1 },
    });
    synchronizeInstallations();
  };
  const externalPlan = (): SearchPlan => {
    const id = state.selectedProviderId;
    if (!id) return { mode: 'disabled', reason: 'search-disabled', routingPolicyVersion: 1 };
    const found = host.providers.get(id);
    const status = availability(id);
    if (!found || status.status !== 'ready')
      return {
        mode: 'disabled',
        reason:
          'reason' in status
            ? (status.reason ?? 'search-source-unavailable')
            : 'search-source-unavailable',
        routingPolicyVersion: 1,
      };
    return {
      mode: 'external',
      providerId: id,
      providerName: found.provider.name,
      providerVersion: found.version,
      pluginDigest: found.digest,
      configRevision: state.sources[id]?.revision ?? 0,
      publicConfig: structuredClone(configFor(id)),
      routingPolicyVersion: 1,
    };
  };
  const execute = async (input: unknown, scope: ToolScope): Promise<WebSearchResult> => {
    const parsed = webSearchInputSchema.parse(input);
    const plan = scope.searchPlan;
    if (plan?.mode !== 'external') throw searchError('search-source-unavailable');
    const found = host.providers.get(plan.providerId);
    if (!found || found.version !== plan.providerVersion || found.digest !== plan.pluginDigest)
      throw searchError('search-source-disabled');
    if (
      found.pluginId !== 'limea.builtin' &&
      !state.plugins.some((p) => p.manifest.id === found.pluginId && p.enabled)
    )
      throw searchError('search-source-disabled');
    if (scope.approvedWebOrigin !== new URL(plan.publicConfig.endpoint).origin)
      throw searchError('search-domain-not-approved');
    const stop = new AbortController();
    const timeout = AbortSignal.timeout(WEB_SEARCH_TIMEOUT_MS);
    const signal = AbortSignal.any([stop.signal, timeout, scope.signal]);
    active.set(stop, found.pluginId);
    try {
      const raw = await abortable(
        Promise.resolve().then(() =>
          found.provider.search(
            {
              query: parsed.query,
              maxResults: parsed.max_results,
              ...(scope.searchLanguage ? { language: scope.searchLanguage } : {}),
            },
            {
              signal,
              options: structuredClone(plan.publicConfig.options),
              credentials: {
                async getApiKey() {
                  const current = state.sources[plan.providerId];
                  if (
                    !current?.credential ||
                    current.config.endpoint !== plan.publicConfig.endpoint
                  )
                    return null;
                  return abortable(
                    options.resolveCredential({
                      providerId: plan.providerId,
                      endpoint: plan.publicConfig.endpoint,
                      ciphertext: current.credential,
                    }),
                    signal,
                  );
                },
              },
              http: (options.http ?? createSearchHttp)({
                endpoint: plan.publicConfig.endpoint,
                approvedOrigin: scope.approvedWebOrigin!,
                ...(scope.fullAccess ? { fullAccess: true } : {}),
                signal,
              }),
            },
          ),
        ),
        signal,
      );
      signal.throwIfAborted();
      if (!raw || !Array.isArray(raw.sources) || raw.sources.length > 100)
        throw searchError('search-invalid-response');
      let truncated = Boolean(raw.truncated) || raw.sources.length > parsed.max_results;
      const sources: SearchSource[] = [];
      for (const item of raw.sources.slice(0, 100)) {
        const value = item as SearchSource;
        if (
          !value ||
          typeof value.title !== 'string' ||
          typeof value.url !== 'string' ||
          (value.snippet !== undefined && typeof value.snippet !== 'string')
        ) {
          truncated = true;
          continue;
        }
        const source = searchSourceSchema.safeParse({
          title: value.title.slice(0, 512),
          url: value.url,
          ...(value.snippet ? { snippet: value.snippet.slice(0, 1600) } : {}),
        });
        if (!source.success) {
          truncated = true;
          continue;
        }
        if (sources.length < parsed.max_results) sources.push(source.data);
      }
      if (raw.sources.length && !sources.length) throw searchError('search-invalid-response');
      const result: WebSearchResult = {
        type: 'web-search',
        query: parsed.query,
        providerId: plan.providerId,
        providerName: plan.providerName,
        providerVersion: plan.providerVersion,
        configRevision: plan.configRevision,
        sources,
        truncated,
        ...(typeof raw.requestId === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(raw.requestId)
          ? { requestId: raw.requestId }
          : {}),
      };
      while (Buffer.byteLength(JSON.stringify(result)) > WEB_SEARCH_MAX_RESULT_BYTES) {
        result.truncated = true;
        const longest = result.sources
          .filter((s) => s.snippet)
          .sort((a, b) => (b.snippet?.length ?? 0) - (a.snippet?.length ?? 0))[0];
        if (longest?.snippet)
          longest.snippet = longest.snippet.slice(0, Math.floor(longest.snippet.length / 2));
        else result.sources.pop();
      }
      return webSearchResultSchema.parse(result);
    } catch (error) {
      if (scope.signal.aborted) throw searchError('search-cancelled');
      if (stop.signal.aborted) throw searchError('search-source-disabled');
      if (timeout.aborted) throw searchError('search-timeout');
      throw searchError(
        error &&
          typeof error === 'object' &&
          'code' in error &&
          typeof error.code === 'string' &&
          safeCodes.has(error.code)
          ? error.code
          : 'search-service-unavailable',
      );
    } finally {
      active.delete(stop);
    }
  };
  return {
    host,
    resources: () =>
      state.plugins
        .filter((p) => p.enabled)
        .flatMap((p) => {
          const active = host.records.get(p.manifest.id);
          return active ? [active] : [];
        }),
    settings,
    externalPlan,
    execute,
    /** 渲染侧触发插件命令；命令不是状态变更，不进入串行变更队列。 */
    async command(input: PluginCommandInput) {
      const parsed = pluginCommandInputSchema.parse(input);
      const record = state.plugins.find((p) => p.manifest.id === parsed.pluginId);
      if (!record || !record.enabled || record.pendingUpdate)
        throw searchError('plugin-command-unknown');
      const result = await host.invokeCommand(parsed.pluginId, parsed.method, parsed.payload);
      return { result: (result ?? null) as import('../../shared/contracts/web-search').JsonValue };
    },
    async initialize() {
      state = await options.store.getSearchState();
      synchronizeInstallations();
      if (state.plugins.some((p) => p.pendingUpdate))
        await persist({
          ...state,
          plugins: state.plugins.map((p) => ({ ...p, pendingUpdate: false })),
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
    select(providerId: string | null) {
      return mutate(async () => {
        if (providerId !== null) searchProviderId.parse(providerId);
        await persist({ ...state, selectedProviderId: providerId });
        return settings();
      });
    },
    saveSource(input: {
      providerId: string;
      endpoint: string;
      options: PublicSearchConfig['options'];
      credential?: string | null;
    }) {
      return mutate(async () => {
        const id = searchProviderId.parse(input.providerId);
        const old = state.sources[id];
        const credential =
          input.credential !== undefined
            ? input.credential
            : old?.config.endpoint === input.endpoint
              ? old.credential
              : null;
        const config = publicSearchConfigSchema.parse({
          endpoint: input.endpoint,
          options: input.options,
          credentialConfigured: Boolean(credential),
        });
        await persist({
          ...state,
          sources: {
            ...state.sources,
            [id]: { config, credential, revision: (old?.revision ?? 0) + 1 },
          },
        });
        return settings();
      });
    },
    import(directory: string) {
      return mutate(async () => {
        const record = await importSearchPlugin(
          directory,
          join(options.dataDirectory, 'search-plugins'),
          options.hostVersion,
        );
        const old = state.plugins.find((p) => p.manifest.id === record.manifest.id);
        if (
          state.plugins.some(
            (p) =>
              p.manifest.id !== record.manifest.id &&
              p.manifest.providers.some((a) =>
                record.manifest.providers.some((b) => a.id === b.id),
              ),
          )
        )
          throw searchError('search-duplicate-provider');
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
    enable(pluginId: string, enabled: boolean) {
      return mutate(async () => {
        if (typeof enabled !== 'boolean' || !state.plugins.some((p) => p.manifest.id === pluginId))
          throw searchError('search-plugin-missing');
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
    remove(pluginId: string) {
      return mutate(async () => {
        await persist({
          ...state,
          plugins: state.plugins.filter((p) => p.manifest.id !== pluginId),
        });
        await host.unload(pluginId);
        return settings();
      });
    },
    async test(providerId: string) {
      // 测试不改变默认来源，也不创建虚假的聊天工具记录。
      const found = host.providers.get(providerId);
      if (!found || availability(providerId).status !== 'ready')
        throw searchError('search-source-unavailable');
      const plan: SearchPlan = {
        mode: 'external',
        providerId,
        providerName: found.provider.name,
        providerVersion: found.version,
        pluginDigest: found.digest,
        configRevision: state.sources[providerId]?.revision ?? 0,
        publicConfig: structuredClone(configFor(providerId)),
        routingPolicyVersion: 1,
      };
      const result = await execute(
        { query: 'LimeA connection test', max_results: 1 },
        {
          searchPlan: plan,
          approvedWebOrigin: new URL(plan.publicConfig.endpoint).origin,
          workspaceRoot: options.dataDirectory,
          signal: new AbortController().signal,
        },
      );
      return { sourceCount: result.sources.length };
    },
    async dispose() {
      await mutations;
      for (const c of active.keys()) c.abort();
      await host.dispose();
    },
  };
}
export type SearchService = ReturnType<typeof createSearchService>;
