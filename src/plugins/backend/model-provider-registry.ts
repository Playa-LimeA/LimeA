import type {
  ModelProviderPluginHandler,
  PluginDynamicModel,
  PluginModelConnectionState,
} from '@limea/plugin-api';
import {
  MAX_MODEL_OFFERING_ID_LENGTH,
  modelProviderProtocolSchema,
  parsePluginModelOfferingId,
  pluginModelOfferingId,
  pluginModelProviderId,
  type ModelProviderDescriptor,
  type PluginDynamicModelInfo,
  type PluginModelApiProtocol,
  type PluginModelConnectionSnapshot,
  type PluginModelProviderSnapshot,
  type ResolvedPluginModelConnection,
} from '../../shared/contracts/plugin-model-providers.ts';

const CONNECTION_TIMEOUT_MS = 2_000;
const LIST_MODELS_TIMEOUT_MS = 5_000;
const MAX_DISPLAY_NAME_LENGTH = 128;
const MAX_REASON_LENGTH = 200;
const MAX_MODELS_PER_PROVIDER = 500;
const API_KEY_PATTERN = /^[\x21-\x7e]{1,4096}$/;

export interface RegisteredModelProvider {
  pluginId: string;
  descriptor: ModelProviderDescriptor;
  iconResource?: string;
  handler: ModelProviderPluginHandler;
  version: string;
  digest: string;
}

interface ProviderCacheState {
  entry: RegisteredModelProvider;
  providerId: string;
  warmed: boolean;
  connection: PluginModelConnectionSnapshot;
  apiKey: string | null;
  models: PluginDynamicModelInfo[];
  updatedAt: number;
  inflight: Promise<PluginModelProviderSnapshot | null> | null;
  abortController: AbortController | null;
}

function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer ***')
    .trim()
    .slice(0, maxLength);
}

/** 强制校验本机回环地址：仅允许 http://127.0.0.1:<port>/... 或 http://localhost:<port>/...，禁止凭据、查询串与片段。 */
export function validateLocalGatewayBaseURL(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('?') || trimmed.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null;
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

function normalizePositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

function normalizeModels(
  declaredId: string,
  providerId: string,
  rawModels: unknown,
): PluginDynamicModelInfo[] {
  if (!Array.isArray(rawModels)) return [];
  const seen = new Set<string>();
  const normalized: PluginDynamicModelInfo[] = [];
  for (const item of rawModels as PluginDynamicModel[]) {
    if (normalized.length >= MAX_MODELS_PER_PROVIDER) break;
    if (!item || typeof item !== 'object') continue;
    const apiModelId = typeof item.apiModelId === 'string' ? item.apiModelId.trim() : '';
    if (!apiModelId || /[\r\n]/.test(apiModelId)) continue;
    const offeringId = pluginModelOfferingId(declaredId, apiModelId);
    if (offeringId.length > MAX_MODEL_OFFERING_ID_LENGTH) {
      console.warn(`[LimeA] 跳过超长插件模型标识: ${offeringId.slice(0, 64)}...`);
      continue;
    }
    if (seen.has(offeringId)) continue;
    seen.add(offeringId);
    const displayName = sanitizeText(item.displayName, MAX_DISPLAY_NAME_LENGTH) || apiModelId;
    const ownedBy = sanitizeText(item.ownedBy, 64) || undefined;
    const efforts = Array.isArray(item.reasoning?.efforts)
      ? [
          ...new Set(
            item
              .reasoning!.efforts.filter(
                (e): e is string => typeof e === 'string' && e.trim().length > 0,
              )
              .map((e) => e.trim().slice(0, 32)),
          ),
        ]
      : [];
    normalized.push({
      offeringId,
      providerId,
      apiModelId,
      displayName,
      ...(ownedBy ? { ownedBy } : {}),
      contextWindow: normalizePositiveInt(item.contextWindow),
      maxOutputTokens: normalizePositiveInt(item.maxOutputTokens),
      imageInput: item.imageInput === true,
      reasoning: {
        supported: item.reasoning?.supported === true,
        efforts,
        canDisable:
          typeof item.reasoning?.canDisable === 'boolean' ? item.reasoning.canDisable : null,
      },
    });
  }
  return normalized;
}

async function withTimeoutSignal<T>(
  parent: AbortSignal,
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; timedOut: boolean; aborted: boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parent.reason);
  if (parent.aborted) {
    controller.abort(parent.reason);
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, timeoutMs);
  try {
    const value = await work(controller.signal);
    return { ok: true, value };
  } catch {
    return { ok: false, timedOut, aborted: parent.aborted };
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onParentAbort);
  }
}

function awaitWithSignal<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function toPublicSnapshot(state: ProviderCacheState): PluginModelProviderSnapshot {
  return {
    pluginId: state.entry.pluginId,
    declaredId: state.entry.descriptor.id,
    providerId: state.providerId,
    profileId: state.providerId,
    name: state.entry.descriptor.name,
    ...(state.entry.iconResource
      ? {
          iconResource: state.entry.iconResource,
          iconUrl: `limea-plugin://${state.entry.digest}/${state.entry.iconResource}`,
        }
      : {}),
    managedProfile: state.entry.descriptor.managedProfile,
    connection: { ...state.connection },
    models: state.models.map((m) => ({
      ...m,
      reasoning: { ...m.reasoning, efforts: [...m.reasoning.efforts] },
    })),
    updatedAt: state.updatedAt,
  };
}

export function createModelProviderRegistry(options: { onChange?: () => void } = {}) {
  const states = new Map<string, ProviderCacheState>();
  const notify = () => {
    try {
      options.onChange?.();
    } catch (error) {
      console.warn('[LimeA] 插件模型渠道变更通知失败', error);
    }
  };

  /**
   * 共享刷新只受内部超时和注销/销毁控制器约束，不绑定单个调用方的 AbortSignal，
   * 避免并发 Singleflight 中某个调用方取消时连带中断其他调用方或污染共享缓存。
   */
  async function runRefresh(
    state: ProviderCacheState,
  ): Promise<PluginModelProviderSnapshot | null> {
    const controller = new AbortController();
    state.abortController = controller;
    try {
      const connResult = await withTimeoutSignal(controller.signal, CONNECTION_TIMEOUT_MS, (sig) =>
        Promise.resolve(state.entry.handler.resolveConnection(sig)),
      );
      if (states.get(state.providerId) !== state || controller.signal.aborted) return null;

      if (connResult.ok === false) {
        if (connResult.aborted) return null;
        state.warmed = true;
        state.apiKey = null;
        state.models = [];
        state.connection = {
          status: 'offline',
          baseURL: null,
          protocol: 'chat-completions',
          supportedProtocols: ['chat-completions'],
          reason: connResult.timedOut ? '探测本机网关超时' : '未检测到本机网关运行',
        };
        state.updatedAt = Date.now();
        notify();
        return toPublicSnapshot(state);
      }

      const rawConn: PluginModelConnectionState = connResult.value;
      if (!rawConn || typeof rawConn !== 'object' || rawConn.status !== 'ready') {
        const status = rawConn?.status === 'error' ? 'error' : 'offline';
        state.warmed = true;
        state.apiKey = null;
        state.models = [];
        state.connection = {
          status,
          baseURL: null,
          protocol: 'chat-completions',
          supportedProtocols: ['chat-completions'],
          reason:
            sanitizeText(rawConn && 'reason' in rawConn ? rawConn.reason : '', MAX_REASON_LENGTH) ||
            (status === 'offline' ? '未检测到本机网关运行' : '模型网关状态异常'),
        };
        state.updatedAt = Date.now();
        notify();
        return toPublicSnapshot(state);
      }

      const baseURL = validateLocalGatewayBaseURL(rawConn.baseURL);
      const apiKey = typeof rawConn.apiKey === 'string' ? rawConn.apiKey.trim() : '';
      const parsedProtocol = modelProviderProtocolSchema.safeParse(rawConn.protocol);
      if (!baseURL || !API_KEY_PATTERN.test(apiKey) || !parsedProtocol.success) {
        state.warmed = true;
        state.apiKey = null;
        state.models = [];
        state.connection = {
          status: 'error',
          baseURL: null,
          protocol: 'chat-completions',
          supportedProtocols: ['chat-completions'],
          reason: !baseURL ? '插件返回的接口地址不是有效的本机回环地址' : '插件返回的连接参数无效',
        };
        state.updatedAt = Date.now();
        notify();
        return toPublicSnapshot(state);
      }

      const supportedProtocols: PluginModelApiProtocol[] = Array.isArray(rawConn.supportedProtocols)
        ? [
            ...new Set(
              rawConn.supportedProtocols
                .map((p) => modelProviderProtocolSchema.safeParse(p))
                .filter((r): r is { success: true; data: PluginModelApiProtocol } => r.success)
                .map((r) => r.data),
            ),
          ]
        : [parsedProtocol.data];
      if (!supportedProtocols.includes(parsedProtocol.data)) {
        supportedProtocols.unshift(parsedProtocol.data);
      }

      const modelsResult = await withTimeoutSignal(
        controller.signal,
        LIST_MODELS_TIMEOUT_MS,
        (sig) => Promise.resolve(state.entry.handler.listModels(sig)),
      );
      if (states.get(state.providerId) !== state || controller.signal.aborted) return null;

      if (modelsResult.ok === false) {
        if (modelsResult.aborted) return null;
        state.warmed = true;
        state.apiKey = null;
        state.models = [];
        state.connection = {
          status: 'error',
          baseURL,
          protocol: parsedProtocol.data,
          supportedProtocols,
          ...(sanitizeText(rawConn.version, 32)
            ? { version: sanitizeText(rawConn.version, 32) }
            : {}),
          reason: modelsResult.timedOut ? '拉取模型列表超时' : '拉取模型列表失败',
        };
        state.updatedAt = Date.now();
        notify();
        return toPublicSnapshot(state);
      }

      const models = normalizeModels(
        state.entry.descriptor.id,
        state.providerId,
        modelsResult.value,
      );
      state.warmed = true;
      state.apiKey = apiKey;
      state.models = models;
      state.connection = {
        status: 'ready',
        baseURL,
        protocol: parsedProtocol.data,
        supportedProtocols,
        ...(sanitizeText(rawConn.version, 32)
          ? { version: sanitizeText(rawConn.version, 32) }
          : {}),
      };
      state.updatedAt = Date.now();
      notify();
      return toPublicSnapshot(state);
    } finally {
      if (state.abortController === controller) state.abortController = null;
      state.inflight = null;
    }
  }

  function refresh(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<PluginModelProviderSnapshot | null> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }
    const state = states.get(providerId);
    if (!state) return Promise.resolve(null);
    if (!state.inflight) {
      state.inflight = runRefresh(state);
    }
    return awaitWithSignal(state.inflight, signal);
  }

  return {
    has(declaredId: string): boolean {
      return states.has(pluginModelProviderId(declaredId));
    },
    register(entry: RegisteredModelProvider): () => void {
      const providerId = pluginModelProviderId(entry.descriptor.id);
      if (states.has(providerId)) {
        throw new Error('plugin-model-provider-duplicate');
      }
      const state: ProviderCacheState = {
        entry,
        providerId,
        warmed: false,
        connection: {
          status: 'loading',
          baseURL: null,
          protocol: 'chat-completions',
          supportedProtocols: ['chat-completions'],
        },
        apiKey: null,
        models: [],
        updatedAt: Date.now(),
        inflight: null,
        abortController: null,
      };
      states.set(providerId, state);
      notify();
      // 同步注册完成后异步预热，不阻塞插件 apply() 5 秒生命周期预算。
      queueMicrotask(() => {
        if (states.get(providerId) === state) {
          void refresh(providerId).catch(() => {});
        }
      });
      return () => {
        if (states.get(providerId) !== state) return;
        state.abortController?.abort();
        states.delete(providerId);
        notify();
      };
    },
    listSnapshots(): PluginModelProviderSnapshot[] {
      return [...states.values()].map(toPublicSnapshot);
    },
    getSnapshot(providerId: string): PluginModelProviderSnapshot | null {
      const state = states.get(providerId);
      return state ? toPublicSnapshot(state) : null;
    },
    refresh,
    async resolveConnection(
      offeringId: string,
      signal?: AbortSignal,
    ): Promise<ResolvedPluginModelConnection | null> {
      const parsed = parsePluginModelOfferingId(offeringId);
      if (!parsed) return null;
      const state = states.get(parsed.providerId);
      if (!state) return null;
      if (!state.warmed) {
        await refresh(parsed.providerId, signal);
      }
      if (states.get(parsed.providerId) !== state) return null;
      if (state.connection.status !== 'ready' || !state.connection.baseURL || !state.apiKey) {
        return null;
      }
      const dynamicModel = state.models.find((m) => m.offeringId === offeringId);
      if (!dynamicModel) return null;
      return {
        pluginId: state.entry.pluginId,
        providerId: state.providerId,
        profileId: state.providerId,
        offeringId: dynamicModel.offeringId,
        baseURL: state.connection.baseURL,
        apiKey: state.apiKey,
        protocol: state.connection.protocol,
        dynamicModel: {
          ...dynamicModel,
          reasoning: { ...dynamicModel.reasoning, efforts: [...dynamicModel.reasoning.efforts] },
        },
      };
    },
    dispose(): void {
      for (const state of states.values()) {
        state.abortController?.abort();
      }
      states.clear();
    },
  };
}

export type ModelProviderRegistry = ReturnType<typeof createModelProviderRegistry>;
