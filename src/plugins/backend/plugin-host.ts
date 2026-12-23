import {
  createPluginToolRegistry,
  supportsTownEvents,
  supportsTownResidents,
  type TownToolActorResolver,
} from './tool-registry.ts';
import { createMemoryRegistry } from './memory-registry.ts';
import { createModelProviderRegistry } from './model-provider-registry.ts';
import { canvasDocumentSchema } from '../../shared/canvas.ts';
import { Context, type Fiber } from '@deepseek-ai/cordis';
import { readFile, readdir, lstat, mkdir, copyFile, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import semver from 'semver';
import type { WebSearchProvider } from './search-api.ts';
import type { AbilityPluginContext, SpeechChannelProvider } from '@limea/plugin-api';
import type { SpeechDescriptor } from '../../shared/contracts/speech-channels.ts';
import {
  parsePluginManifest,
  pluginBackgroundResource,
  pluginIconResource,
  pluginModelProviders,
  pluginPermissions,
  pluginPanels,
  pluginWindows,
  pluginSettingsResource,
  pluginPage,
} from '../../shared/contracts/plugin-manifest.ts';
import { pluginId as pluginIdSchema } from '../../shared/contracts/plugin-common.ts';
import {
  pluginMethodName,
  pluginDialogFiltersSchema,
  type PluginDialogRequest,
  type PluginDialogResult,
  type PluginRecord,
} from '../../shared/contracts/plugin-management.ts';
import { searchError } from '../../infrastructure/web/search-http.ts';
import { createPluginStorage } from './database-service.ts';
import { pluginStorageId } from './database-protocol.ts';
import { createPluginImageThumbnail } from './image-thumbnail.ts';

export interface RegisteredSearchProvider {
  provider: WebSearchProvider;
  version: string;
  digest: string;
  pluginId: string;
}
export interface RegisteredSpeechProvider {
  provider: SpeechChannelProvider;
  descriptor: SpeechDescriptor;
  version: string;
  digest: string;
  pluginId: string;
}
/** 插件命令单次调用的超时上限：对话框选择属于用户交互，需要比生命周期更宽的预算。 */
export const PLUGIN_COMMAND_TIMEOUT_MS = 120_000;
export const PLUGIN_PACKAGE_LIMITS = {
  maxExpanded: 40 * 1024 * 1024,
  maxFile: 32 * 1024 * 1024,
  maxEntries: 5000,
} as const;
/** 插件数据目录：storage 根下按插件 ID 隔离；ID 已由清单校验，不含路径分隔符。 */
export function pluginDataDirectory(storageRoot: string, pluginId: string): string {
  return join(storageRoot, 'plugin-data', pluginStorageId.parse(pluginId));
}
export interface PluginHostBridge {
  connections?: import('./tool-registry.ts').PluginConnectionFactory;
  isSessionRunning?: (sessionId: string) => Promise<boolean>;
  listTownCharacters?: NonNullable<AbilityPluginContext['townCharacters']>['list'];
  townEvents?: {
    polish: (
      pluginDigest: string,
      input: import('@limea/plugin-api').TownEventPolishInput,
      signal: AbortSignal,
    ) => Promise<import('@limea/plugin-api').TownEventPolishResult>;
    getSettings: () => Promise<import('@limea/plugin-api').TownEventSettings>;
  };
  resolveTownActor?: TownToolActorResolver;
  databaseWorkerPath?: string;
  /** 后台进程没有对话框能力，选择文件的请求经主进程桥接完成。 */
  dialog?: (request: PluginDialogRequest) => Promise<PluginDialogResult>;
  /** 插件数据目录的 storage 根；缺省时 facade 不分配数据目录。 */
  dataRoot?: string;
  /** 动态模型渠道注册、刷新或注销时回调，用于通知宿主与界面同步。 */
  onModelProvidersChanged?: () => void;
}
export const PLUGIN_LIFECYCLE_TIMEOUT_MS = 5000;
export const PLUGIN_STARTUP_BUDGET_MS = 10000;
async function within<T>(work: PromiseLike<T> | T, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(work),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(searchError('search-plugin-restart-required')),
          Math.max(1, timeoutMs),
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export function createAbilityPluginHost(
  hostVersion = '0.1.0',
  lifecycleTimeoutMs = PLUGIN_LIFECYCLE_TIMEOUT_MS,
  bridge: PluginHostBridge = {},
) {
  const context = new Context();
  const tools = createPluginToolRegistry(bridge.connections, bridge.resolveTownActor);
  const memory = createMemoryRegistry();
  const modelProviders = createModelProviderRegistry({
    ...(bridge.onModelProvidersChanged ? { onChange: bridge.onModelProvidersChanged } : {}),
  });
  const providers = new Map<string, RegisteredSearchProvider>();
  const speechProviders = new Map<string, RegisteredSpeechProvider>();
  const commands = new Map<
    string,
    {
      run: (payload?: import('@limea/plugin-api').JsonValue) => unknown;
      pluginId: string;
      windowId: string | undefined;
    }
  >();
  const installations = new Map<string, PluginRecord>();
  const windowActivations = new Map<string, string>();
  const records = new Map<string, PluginRecord>();
  const active = new Map<string, Fiber>();
  const tokens = new Map<string, { active: boolean; controller: AbortController }>();
  const blocked = new Set<string>();
  const failures = new Map<string, string>();
  const listeners = new Set<(pluginId: string) => void>();
  const townDeletionListeners = new Set<() => void | Promise<void>>();
  const register = (entry: RegisteredSearchProvider) => {
    if (providers.has(entry.provider.id)) throw searchError('search-duplicate-provider');
    providers.set(entry.provider.id, entry);
    return () => {
      if (providers.get(entry.provider.id) === entry) providers.delete(entry.provider.id);
    };
  };
  return {
    tools,
    memory,
    modelProviders,
    providers,
    speechProviders,
    records,
    windowActivations,
    revokeWindows(id: string) {
      if (!windowActivations.delete(id)) return;
      const token = tokens.get(id);
      if (token) {
        token.active = false;
        token.controller.abort();
      }
      tools.remove(id);
    },
    installations,
    failures,
    registerSpeechBuiltin(provider: SpeechChannelProvider, descriptor: SpeechDescriptor) {
      if (speechProviders.has(provider.id)) throw searchError('speech-provider-duplicate');
      speechProviders.set(provider.id, {
        provider,
        descriptor,
        version: '1',
        digest: 'builtin',
        pluginId: 'limea.builtin',
      });
    },
    registerBuiltin(provider: WebSearchProvider) {
      return register({ provider, version: '1', digest: 'builtin', pluginId: 'limea.builtin' });
    },
    onDisable(listener: (pluginId: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load(record: PluginRecord, timeoutMs = lifecycleTimeoutMs) {
      const { manifest } = record;
      if (active.has(manifest.id)) return;
      const token = { active: true, controller: new AbortController() };
      tokens.set(manifest.id, token);
      const deadline = Date.now() + Math.min(timeoutMs, lifecycleTimeoutMs);
      const guard = <T>(work: PromiseLike<T> | T) => within(work, deadline - Date.now());
      try {
        const memoryFacade = memory.reserve(manifest, () => token.active);
        if (blocked.has(manifest.id)) throw searchError('search-plugin-restart-required');
        if (
          !semver.valid(manifest.version) ||
          !semver.validRange(manifest.hostVersion) ||
          !semver.satisfies(hostVersion, manifest.hostVersion)
        )
          throw searchError('search-plugin-incompatible');
        const checked = await guard(inspectPlugin(record.directory));
        if (
          checked.digest !== record.digest ||
          JSON.stringify(checked.manifest) !== JSON.stringify(record.manifest)
        )
          throw searchError('search-plugin-changed');
        // 保留原生动态导入，插件不进入应用构建依赖图。
        const loaded = (await guard(
          import(/* @vite-ignore */ pathToFileURL(resolve(record.directory, manifest.entry)).href),
        )) as { apply?: (ctx: AbilityPluginContext) => void | Promise<void> };
        if (typeof loaded.apply !== 'function') throw searchError('search-plugin-invalid-entry');
        // 数据目录由宿主分配：装载即创建，插件无需关心根路径细节。
        if (bridge.dataRoot)
          await guard(
            mkdir(pluginDataDirectory(bridge.dataRoot, manifest.id), { recursive: true }),
          );
        const fiber = context.plugin({
          name: manifest.id,
          async apply(ctx) {
            const storage = createPluginStorage({
              directory: bridge.dataRoot ? pluginDataDirectory(bridge.dataRoot, manifest.id) : '',
              pluginId: manifest.id,
              isActive: () => token.active,
              ...(bridge.databaseWorkerPath ? { workerPath: bridge.databaseWorkerPath } : {}),
            });
            ctx.effect(() => () => storage.dispose());
            const pluginAbortController = token.controller;
            const registerCommand = (
              method: string,
              handler: Parameters<AbilityPluginContext['commands']['register']>[1],
              windowId?: string,
            ) => {
              if (!token.active) throw searchError('search-plugin-restart-required');
              if (typeof handler !== 'function' || !pluginMethodName.safeParse(method).success)
                throw searchError('search-plugin-invalid-entry');
              // 方法名自动限定在插件 ID 命名空间内，渲染侧只能按 pluginId + method 调用。
              const key = `${manifest.id}.${method}`;
              if (commands.has(key)) throw searchError('search-plugin-invalid-provider');
              const entry = { run: handler, pluginId: manifest.id, windowId };
              const revoke = () => {
                if (commands.get(key) === entry) commands.delete(key);
              };
              ctx.effect(() => {
                if (!token.active) throw searchError('search-plugin-restart-required');
                commands.set(key, entry);
                return revoke;
              });
              return revoke;
            };
            ctx.effect(() => () => pluginAbortController.abort());
            const facade: AbilityPluginContext = {
              ...(memoryFacade ? { memory: memoryFacade } : {}),
              canvas: { validate: (value) => canvasDocumentSchema.parse(value) },
              images: {
                async thumbnail(source) {
                  if (!token.active) throw searchError('search-plugin-restart-required');
                  const result = await createPluginImageThumbnail(source);
                  if (!token.active) throw searchError('search-plugin-restart-required');
                  return result;
                },
              },
              storage,
              tools: tools.facade(manifest, () => token.active, record),
              ...(supportsTownResidents(manifest) && bridge.listTownCharacters
                ? {
                    townCharacters: {
                      async list(characterIds) {
                        if (!token.active) throw new Error('plugin-town-character-unavailable');
                        if (
                          !Array.isArray(characterIds) ||
                          characterIds.some(
                            (id) => typeof id !== 'string' || !id || id.length > 128,
                          )
                        )
                          throw new Error('plugin-town-character-invalid');
                        const characters = await bridge.listTownCharacters!(characterIds);
                        if (!token.active) throw new Error('plugin-town-character-unavailable');
                        return characters;
                      },
                      onDeleted(listener) {
                        if (!token.active) throw new Error('plugin-town-character-unavailable');
                        const notify = () => {
                          if (token.active) return listener();
                        };
                        townDeletionListeners.add(notify);
                        const unsubscribe = () => {
                          townDeletionListeners.delete(notify);
                        };
                        ctx.effect(() => unsubscribe);
                        return unsubscribe;
                      },
                    },
                  }
                : {}),
              ...(supportsTownEvents(manifest) && bridge.townEvents
                ? {
                    townEvents: {
                      async polish(input) {
                        if (!token.active || pluginAbortController.signal.aborted) {
                          return { status: 'disabled' };
                        }
                        try {
                          const result = await bridge.townEvents!.polish(
                            record.digest,
                            input,
                            pluginAbortController.signal,
                          );
                          if (!token.active || pluginAbortController.signal.aborted) {
                            return { status: 'disabled' };
                          }
                          return result;
                        } catch {
                          return { status: 'failed' };
                        }
                      },
                      async getSettings() {
                        if (!token.active || pluginAbortController.signal.aborted) {
                          return { enabled: false, dailyPolishLimit: 0 };
                        }
                        return bridge.townEvents!.getSettings();
                      },
                    },
                  }
                : {}),
              sessions: {
                isRunning: async (sessionId) => {
                  if (!token.active || !bridge.isSessionRunning)
                    throw new Error('plugin-session-unavailable');
                  return bridge.isSessionRunning(sessionId);
                },
              },
              speech: {
                register(provider) {
                  if (!token.active) throw searchError('search-plugin-restart-required');
                  const descriptor =
                    'speech' in manifest
                      ? manifest.speech.find((p) => p.id === provider.id)
                      : undefined;
                  if (
                    !descriptor ||
                    !provider.id.startsWith(manifest.id + '.') ||
                    provider.id.startsWith('limea.') ||
                    speechProviders.has(provider.id) ||
                    typeof provider.synthesize !== 'function' ||
                    typeof provider.checkConfig !== 'function' ||
                    typeof provider.validateConfig !== 'function'
                  )
                    throw searchError('speech-provider-duplicate');
                  for (const name of [
                    'listVoices',
                    'listModels',
                    'uploadReference',
                    'cloneVoice',
                  ] as const)
                    if (descriptor.capabilities[name] !== (typeof provider[name] === 'function'))
                      throw searchError('speech-plugin-load-failed');
                  for (const action of descriptor.actions)
                    if (
                      !provider.actions?.[action.name] ||
                      ['run', 'validateInput', 'validateOutput'].some(
                        (key) =>
                          typeof (
                            provider.actions![action.name] as unknown as Record<string, unknown>
                          )[key] !== 'function',
                      )
                    )
                      throw searchError('speech-plugin-load-failed');
                  const id = descriptor.id;
                  const registered: SpeechChannelProvider = {
                    id,
                    checkConfig: provider.checkConfig.bind(provider),
                    validateConfig: provider.validateConfig.bind(provider),
                    synthesize: provider.synthesize.bind(provider),
                  };
                  for (const name of [
                    'listVoices',
                    'listModels',
                    'uploadReference',
                    'cloneVoice',
                    'migrateConfig',
                  ] as const)
                    if (provider[name])
                      Object.assign(registered, { [name]: provider[name]!.bind(provider) });
                  if (provider.actions)
                    registered.actions = Object.fromEntries(
                      descriptor.actions.map((action) => {
                        const value = provider.actions![action.name]!;
                        return [
                          action.name,
                          {
                            validateInput: value.validateInput.bind(value),
                            validateOutput: value.validateOutput.bind(value),
                            run: value.run.bind(value),
                          },
                        ];
                      }),
                    );
                  const entry = {
                    provider: registered,
                    descriptor,
                    version: manifest.version,
                    digest: record.digest,
                    pluginId: manifest.id,
                  };
                  const revoke = () => {
                    if (speechProviders.get(id) === entry) speechProviders.delete(id);
                  };
                  ctx.effect(() => {
                    if (!token.active) throw searchError('search-plugin-restart-required');
                    speechProviders.set(id, entry);
                    return revoke;
                  });
                  return revoke;
                },
              },
              ...(pluginModelProviders(manifest).length > 0
                ? {
                    modelProviders: {
                      register(provider) {
                        if (!token.active) throw searchError('search-plugin-restart-required');
                        const descriptor = pluginModelProviders(manifest).find(
                          (item) => item.id === provider.id,
                        );
                        if (
                          !descriptor ||
                          !provider.id.startsWith(manifest.id + '.') ||
                          provider.id.startsWith('limea.') ||
                          modelProviders.has(provider.id) ||
                          typeof provider.resolveConnection !== 'function' ||
                          typeof provider.listModels !== 'function'
                        ) {
                          throw new Error('plugin-model-provider-invalid');
                        }
                        const iconResource = descriptor.icon ?? pluginIconResource(manifest);
                        let revoke: (() => void) | undefined;
                        ctx.effect(() => {
                          if (!token.active) throw searchError('search-plugin-restart-required');
                          revoke = modelProviders.register({
                            pluginId: manifest.id,
                            descriptor,
                            ...(iconResource ? { iconResource } : {}),
                            handler: {
                              id: descriptor.id,
                              resolveConnection: provider.resolveConnection.bind(provider),
                              listModels: provider.listModels.bind(provider),
                            },
                            version: manifest.version,
                            digest: record.digest,
                          });
                          return () => revoke?.();
                        });
                        return () => revoke?.();
                      },
                    },
                  }
                : {}),
              webSearch: {
                register(provider) {
                  if (!token.active) throw searchError('search-plugin-restart-required');
                  if (
                    !manifest.providers.some((p) => p.id === provider.id) ||
                    provider.id.startsWith('limea.') ||
                    typeof provider.checkConfig !== 'function' ||
                    typeof provider.search !== 'function'
                  )
                    throw searchError('search-plugin-invalid-provider');
                  const declared = manifest.providers.find((p) => p.id === provider.id)!;
                  let revoke: (() => void) | undefined;
                  ctx.effect(() => {
                    if (!token.active) throw searchError('search-plugin-restart-required');
                    revoke = register({
                      provider: {
                        id: provider.id,
                        name: declared.name,
                        checkConfig: provider.checkConfig.bind(provider),
                        search: provider.search.bind(provider),
                      },
                      version: manifest.version,
                      digest: record.digest,
                      pluginId: manifest.id,
                    });
                    return revoke;
                  });
                  return () => revoke?.();
                },
              },
              onDispose(dispose) {
                if (!token.active) throw searchError('search-plugin-restart-required');
                ctx.effect(() => dispose);
              },
              commands: { register: (method, handler) => registerCommand(method, handler) },
              ...(manifest.apiVersion === 18 &&
              record.installationId &&
              pluginWindows(manifest).length
                ? {
                    windowHost: {
                      installationKey: createHash('sha256')
                        .update(JSON.stringify([record.installationId, record.digest]))
                        .digest('hex'),
                      signal: pluginAbortController.signal,
                      registerCommand(windowId, method, handler) {
                        if (!pluginWindows(manifest).some((win) => win.id === windowId))
                          throw searchError('search-plugin-invalid-entry');
                        return registerCommand(method, handler, windowId);
                      },
                    },
                  }
                : {}),
              dialog: {
                async pickFile(filters) {
                  if (!token.active) throw searchError('search-plugin-restart-required');
                  const parsed = pluginDialogFiltersSchema.parse(filters);
                  if (!bridge.dialog) throw searchError('plugin-dialog-unavailable');
                  return bridge.dialog({ filters: parsed });
                },
              },
              dataDirectory: bridge.dataRoot
                ? pluginDataDirectory(bridge.dataRoot, manifest.id)
                : '',
            };
            await loaded.apply!(facade);
          },
        });
        active.set(manifest.id, fiber);
        await guard(fiber);
        tools.assertRegistered(manifest);
        memory.assertRegistered(manifest);
        if ('speech' in manifest && manifest.speech.some((d) => !speechProviders.has(d.id)))
          throw searchError('speech-plugin-load-failed');
        // 权限模型当前是审计层而非沙箱层：声明即文档，留作未来强制化的锚点。
        const permissions = pluginPermissions(manifest);
        if (permissions.length)
          console.info(`[LimeA] 插件 ${manifest.id} 声明权限：${permissions.join(', ')}（仅审计）`);
        records.set(manifest.id, record);
        if (pluginWindows(manifest).length) windowActivations.set(manifest.id, randomUUID());
        failures.delete(manifest.id);
      } catch (error) {
        token.active = false;
        token.controller.abort();
        tools.remove(manifest.id);
        memory.remove(manifest.id);
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'search-plugin-restart-required'
        )
          blocked.add(manifest.id);
        const fiber = active.get(manifest.id);
        if (fiber)
          void within(fiber.dispose(), lifecycleTimeoutMs).catch(() => {
            blocked.add(manifest.id);
            failures.set(manifest.id, 'search-plugin-restart-required');
          });
        active.delete(manifest.id);
        records.delete(manifest.id);
        for (const [id, entry] of speechProviders)
          if (entry.pluginId === manifest.id) speechProviders.delete(id);
        for (const [id, entry] of providers)
          if (entry.pluginId === manifest.id) providers.delete(id);
        for (const [key, entry] of commands)
          if (entry.pluginId === manifest.id) commands.delete(key);
        failures.set(
          manifest.id,
          blocked.has(manifest.id)
            ? 'search-plugin-restart-required'
            : error instanceof Error &&
                'code' in error &&
                (String(error.code).startsWith('plugin-database-') ||
                  String(error.code).startsWith('plugin-memory-'))
              ? String(error.code)
              : 'search-plugin-load-failed',
        );
      }
    },
    async unload(pluginId: string) {
      tools.remove(pluginId);
      memory.remove(pluginId);
      const token = tokens.get(pluginId);
      if (token) {
        token.active = false;
        token.controller.abort();
      }
      windowActivations.delete(pluginId);
      records.delete(pluginId);
      for (const [id, entry] of speechProviders)
        if (entry.pluginId === pluginId) speechProviders.delete(id);
      for (const [id, entry] of providers) if (entry.pluginId === pluginId) providers.delete(id);
      for (const [key, entry] of commands) if (entry.pluginId === pluginId) commands.delete(key);
      for (const listener of listeners) listener(pluginId);
      try {
        await within(active.get(pluginId)?.dispose(), lifecycleTimeoutMs);
      } catch {
        blocked.add(pluginId);
        failures.set(pluginId, 'search-plugin-restart-required');
      } finally {
        active.delete(pluginId);
        if (!blocked.has(pluginId)) failures.delete(pluginId);
      }
    },
    async dispose() {
      for (const id of active.keys()) for (const listener of listeners) listener(id);
      for (const [id, token] of tokens) {
        token.active = false;
        token.controller.abort();
        tools.remove(id);
        memory.remove(id);
      }
      await within(context.fiber.dispose(), lifecycleTimeoutMs).catch(() => {});
      providers.clear();
      speechProviders.clear();
      modelProviders.dispose();
      commands.clear();
      records.clear();
      windowActivations.clear();
      active.clear();
    },
    notifyTownCharacterDeleted() {
      for (const notify of townDeletionListeners) {
        void Promise.resolve()
          .then(notify)
          .catch((error) => console.warn('[LimeA] 小镇删卡通知失败', error));
      }
    },
    /** 调用已启用插件注册的命令；插件未注册、已停用或超时都按失败返回。 */
    async invokeCommand(
      pluginId: string,
      method: string,
      payload?: import('@limea/plugin-api').JsonValue,
      windowId?: string,
    ) {
      if (
        !pluginIdSchema.safeParse(pluginId).success ||
        !pluginMethodName.safeParse(method).success
      )
        throw searchError('plugin-command-unknown');
      const entry = commands.get(`${pluginId}.${method}`);
      if (
        !entry ||
        !active.has(pluginId) ||
        !tokens.get(pluginId)?.active ||
        (entry.windowId !== undefined && entry.windowId !== windowId)
      )
        throw searchError('plugin-command-unknown');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.resolve(entry.run(payload)),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(searchError('plugin-command-timeout')),
              PLUGIN_COMMAND_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

/** 仅检查产物，不执行模块；导入与再次启用都验证全部内容摘要。 */
export async function inspectPlugin(directory: string) {
  const root = await realpath(directory);
  const manifestPath = join(root, 'limea.plugin.json');
  if ((await lstat(manifestPath)).isSymbolicLink() || (await lstat(manifestPath)).size > 262144)
    throw searchError('search-plugin-invalid-manifest');
  const manifestBytes = (await lstat(manifestPath)).size;
  // 按 apiVersion 分派解析，失败时错误带字段路径，插件作者能定位到具体字段。
  const manifest = parsePluginManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
  pluginStorageId.parse(manifest.id);
  if (
    !semver.valid(manifest.version) ||
    !semver.validRange(manifest.hostVersion) ||
    new Set(manifest.providers.map((p) => p.id)).size !== manifest.providers.length
  )
    throw searchError('search-plugin-invalid-manifest');
  if ('speech' in manifest) {
    const ids = manifest.speech.map((p) => p.id);
    if (
      new Set(ids).size !== ids.length ||
      manifest.speech.some((p) => !p.id.startsWith(manifest.id + '.'))
    )
      throw searchError('speech-plugin-load-failed');
  }
  const background = pluginBackgroundResource(manifest);
  const settingsEntry = pluginSettingsResource(manifest);
  if (manifest.apiVersion === 1 && manifestBytes > 16384)
    throw searchError('search-plugin-invalid-manifest');
  const entry = resolve(root, manifest.entry);
  const entryRelative = relative(root, entry);
  if (
    !entryRelative ||
    entryRelative.startsWith('..') ||
    isAbsolute(entryRelative) ||
    !entry.endsWith('.mjs')
  )
    throw searchError('search-plugin-invalid-entry');
  const files: string[] = [];
  let bytes = 0;
  let entries = 0;
  async function walk(path: string) {
    for (const item of (await readdir(path, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (++entries > PLUGIN_PACKAGE_LIMITS.maxEntries || item.isSymbolicLink())
        throw searchError('search-plugin-invalid-files');
      const full = join(path, item.name);
      if (item.isDirectory()) await walk(full);
      else if (item.isFile()) {
        const { size } = await lstat(full);
        bytes += size;
        if (size > PLUGIN_PACKAGE_LIMITS.maxFile || bytes > PLUGIN_PACKAGE_LIMITS.maxExpanded)
          throw searchError('search-plugin-too-large');
        files.push(relative(root, full));
      } else throw searchError('search-plugin-invalid-files');
    }
  }
  await walk(root);
  const page = pluginPage(manifest);
  const toolIcon = 'toolPresentation' in manifest ? manifest.toolPresentation?.icon : undefined;
  if (toolIcon && !files.some((file) => file.replaceAll('\\', '/') === toolIcon))
    throw new Error('plugin-tool-icon-invalid');
  for (const modelProvider of pluginModelProviders(manifest)) {
    if (
      modelProvider.icon &&
      !files.some((file) => file.replaceAll('\\', '/') === modelProvider.icon)
    ) {
      throw new Error('plugin-model-provider-icon-invalid');
    }
  }
  for (const asset of [page?.entry, page?.illustration]) {
    if (
      asset &&
      (asset === entryRelative.replaceAll('\\', '/') ||
        !files.some((file) => file.replaceAll('\\', '/') === asset))
    )
      throw new Error('plugin-page-resource-invalid');
  }
  if (!files.includes(entryRelative)) throw searchError('search-plugin-invalid-entry');
  if (
    'skills' in manifest &&
    (new Set(manifest.skills).size !== manifest.skills.length ||
      manifest.skills.some((skill) => !files.some((file) => file.replaceAll('\\', '/') === skill)))
  )
    throw new Error('plugin-skill-resource-invalid');
  if (
    settingsEntry &&
    (settingsEntry === entryRelative.replaceAll('\\', '/') ||
      !files.some((file) => file.replaceAll('\\', '/') === settingsEntry))
  )
    throw searchError('speech-resource-denied');
  // 背景页是渲染侧入口，与 speech 面板同待遇：必须出现在插件文件清单内。
  if (background && !files.some((f) => f.replaceAll('\\', '/') === background))
    throw searchError('speech-resource-denied');
  for (const [i, win] of pluginWindows(manifest).entries()) {
    if (
      win.entry === entryRelative.replaceAll('\\', '/') ||
      !files.some((file) => file.replaceAll('\\', '/') === win.entry)
    )
      throw new Error(`plugin-manifest-field: windows.${i}.entry: invalid window module`);
  }
  for (const panel of pluginPanels(manifest))
    for (const asset of [panel.entry, panel.icon])
      if (
        asset &&
        (asset === entryRelative.replaceAll('\\', '/') ||
          !files.some((f) => f.replaceAll('\\', '/') === asset))
      )
        throw searchError('speech-resource-denied');
  if (
    'resources' in manifest &&
    manifest.resources.some((p) => !files.some((f) => f.replaceAll('\\', '/') === p))
  )
    throw searchError('speech-resource-denied');
  if ('speech' in manifest)
    for (const descriptor of manifest.speech) {
      for (const file of [descriptor.panel, descriptor.icon])
        if (file && !files.some((f) => f.replaceAll('\\', '/') === file))
          throw searchError('speech-resource-denied');
    }
  const hashes: Record<string, string> = {};
  const hash = createHash('sha256');
  for (const file of files) {
    const content = await readFile(join(root, file));
    hashes[file.replaceAll('\\', '/')] = createHash('sha256').update(content).digest('hex');
    hash.update(JSON.stringify({ path: file.replaceAll('\\', '/'), bytes: content.byteLength }));
    hash.update('\0');
    hash.update(content);
  }
  return { manifest, digest: hash.digest('hex'), files, root, hashes };
}

export async function importPlugin(
  directory: string,
  managedRoot: string,
  hostVersion = '0.1.0',
): Promise<PluginRecord> {
  const checked = await inspectPlugin(directory);
  if (!semver.satisfies(hostVersion, checked.manifest.hostVersion))
    throw searchError('search-plugin-incompatible');
  const target = join(managedRoot, `${checked.manifest.id}-${checked.digest}`);
  const staging = join(managedRoot, `.import-${randomUUID()}`);
  try {
    await mkdir(staging, { recursive: true });
    for (const file of checked.files) {
      const destination = join(staging, file);
      await mkdir(resolve(destination, '..'), { recursive: true });
      await copyFile(join(checked.root, file), destination);
    }
    const copied = await inspectPlugin(staging);
    if (
      copied.digest !== checked.digest ||
      JSON.stringify(copied.manifest) !== JSON.stringify(checked.manifest)
    )
      throw searchError('search-plugin-changed');
    try {
      await rename(staging, target);
    } catch (error) {
      if (
        !['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '') ||
        (await inspectPlugin(target)).digest !== checked.digest
      )
        throw error;
    }
  } finally {
    const stagingTarget = resolve(staging);
    const child = relative(resolve(managedRoot), stagingTarget);
    if (child.startsWith('.import-') && !child.includes('/') && !child.includes('\\'))
      await rm(stagingTarget, { recursive: true, force: true });
  }
  return {
    manifest: checked.manifest,
    directory: target,
    digest: checked.digest,
    enabled: false,
    pendingUpdate: false,
  };
}

export type PluginHost = ReturnType<typeof createAbilityPluginHost>;
