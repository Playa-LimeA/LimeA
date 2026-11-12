import type { SearchStore } from '../ports/search-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { PluginHost } from '../../plugins/backend/plugin-host.ts';
import { builtinSearchProviders } from '@limea/search-providers';
import { createSearchHttp } from '../../infrastructure/web/search-http.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { abortable } from '../../shared/abortable.ts';
import {
  DEFAULT_SEARCH_STATE,
  publicSearchConfigSchema,
  searchProviderId,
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
  host: Pick<PluginHost, 'providers' | 'installations' | 'registerBuiltin' | 'onDisable'>;
  resolveCredential(request: SearchCredentialRequest): Promise<string | null>;
  http?: typeof createSearchHttp;
}) {
  const host = options.host;
  const builtinEndpoints = new Map(
    builtinSearchProviders.map(({ provider, endpoint }) => [provider.id, endpoint] as const),
  );
  for (const { provider } of builtinSearchProviders) host.registerBuiltin(provider);
  let state = structuredClone(DEFAULT_SEARCH_STATE);
  let mutations: Promise<unknown> = Promise.resolve();
  const active = new Map<AbortController, string>();
  const offDisable = host.onDisable((id) => {
    for (const [controller, owner] of active)
      if (owner === id) controller.abort(new FileReadError('search-source-disabled'));
  });
  const defaultEndpoint = (id: string): string =>
    builtinEndpoints.get(id) ?? 'https://example.com/';
  const configFor = (id: string): PublicSearchConfig =>
    state.sources[id]?.config ?? {
      endpoint: defaultEndpoint(id),
      credentialConfigured: false,
      options: {},
    };
  const availability = (id: string) => {
    const found = host.providers.get(id);
    if (!found) return { status: 'missing' as const, reason: 'search-source-unavailable' };
    if (!builtinEndpoints.has(id) && !state.sources[id])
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
    const names = new Map(
      builtinSearchProviders.map(({ provider }) => [provider.id, provider.name] as const),
    );
    for (const plugin of host.installations.values())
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
    };
  };
  const mutate = <T>(action: () => Promise<T>): Promise<T> => {
    const task = mutations.then(action);
    mutations = task.catch(() => {});
    return task;
  };
  const persist = async (next: typeof state) => {
    state = await options.store.saveSearchState({
      expectedRevision: state.revision,
      state: { ...next, revision: state.revision + 1 },
    });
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
    if (plan?.mode !== 'external') throw new FileReadError('search-source-unavailable');
    const found = host.providers.get(plan.providerId);
    if (!found || found.version !== plan.providerVersion || found.digest !== plan.pluginDigest)
      throw new FileReadError('search-source-disabled');
    if (found.pluginId !== 'limea.builtin' && !host.installations.get(found.pluginId)?.enabled)
      throw new FileReadError('search-source-disabled');
    if (scope.approvedWebOrigin !== new URL(plan.publicConfig.endpoint).origin)
      throw new FileReadError('search-domain-not-approved');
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
        throw new FileReadError('search-invalid-response');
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
      if (raw.sources.length && !sources.length) throw new FileReadError('search-invalid-response');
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
      if (scope.signal.aborted) throw new FileReadError('search-cancelled');
      if (stop.signal.aborted) throw new FileReadError('search-source-disabled');
      if (timeout.aborted) throw new FileReadError('search-timeout');
      throw new FileReadError(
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
    settings,
    externalPlan,
    execute,
    async initialize() {
      state = await options.store.getSearchState();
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
    async test(providerId: string) {
      // 测试不改变默认来源，也不创建虚假的聊天工具记录。
      const found = host.providers.get(providerId);
      if (!found || availability(providerId).status !== 'ready')
        throw new FileReadError('search-source-unavailable');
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
          // 连通性测试没有文件操作，不绑定用户工作区。
          workspaceRoot: '',
          signal: new AbortController().signal,
        },
      );
      return { sourceCount: result.sources.length };
    },
    async dispose() {
      await mutations;
      for (const c of active.keys()) c.abort();
      offDisable();
    },
  };
}
export type SearchService = ReturnType<typeof createSearchService>;
