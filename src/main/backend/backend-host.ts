import { createMcpVault } from '../mcp/credential-vault';
import { createConnectionVault } from '../connections/credential-vault';
import {
  BrowserError,
  type BrowserHostPort,
  type BrowserPage,
} from '../../shared/contracts/browser';
import type { AskSettings } from '../../shared/contracts/tools/ask';
import { join } from 'node:path';
import { app, utilityProcess, safeStorage, shell } from 'electron';
import type { UtilityProcess } from 'electron';
import type {
  BackendCommand,
  BackendEvent,
  BackendModelContext,
  BackendOperation,
} from '../../shared/protocol/backend';
import type { DatabaseProgress } from '../../shared/contracts/database';
import type { ChatEvent } from '../../shared/contracts/chat';
import type { TeamDesktopReminder } from '../../shared/contracts/team-desktop-reminder';
import { StorageError } from '../../infrastructure/database/errors';

export function createBackendHost(options: {
  computerHost?: {
    request: import('../../shared/contracts/computer-use').ComputerHostPort;
    revoke(): void;
  };
  browserHost?: BrowserHostPort;
  readAskSettings?: () => Promise<AskSettings>;
  appearanceSettingsPath: string;
  dataDirectory: string;
  onProgress: (value: DatabaseProgress) => void;
  onChatEvent: (event: ChatEvent) => void;
  onTeamDesktopReminder?: (value: TeamDesktopReminder) => void;
  onTeamGroupChanged?: (value: import('../../shared/contracts/team-group').TeamGroupChange) => void;
  onGameCenterEvent?: (value: import('../../shared/contracts/game-center').GameCenterEvent) => void;
  onSpeechEvent?: (value: import('../../shared/contracts/speech').SpeechEvent) => void;
  onWindowInvalidation?: (
    change: import('../../shared/contracts/plugin-windows').PluginWindowInvalidation,
  ) => void;
  onModelProvidersChanged?: () => void;
  onPluginDialog?: (
    request: import('../../shared/contracts/plugin-management').PluginDialogRequest,
  ) => Promise<import('../../shared/contracts/plugin-management').PluginDialogResult>;
  /** 定时任务派发前解析当前模型连接；缺省返回 null（后台按无连接退避）。 */
  resolveModelConnection?: (
    selection?: {
      profileId: string;
      offeringId: string;
    },
    teamCharacterId?: string,
  ) => Promise<BackendModelContext | null>;
  onFailure: (error: Error) => void;
}) {
  const mcpVault = createMcpVault({
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
  });
  const connectionVault = createConnectionVault({
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
    browse: (url) => shell.openExternal(url),
  });
  const modelHttpDebug =
    ['1', 'verbose'].includes(process.env['LIMEA_MODEL_HTTP_DEBUG'] ?? '') ||
    (!app.isPackaged && process.env['LIMEA_MODEL_HTTP_DEBUG'] !== '0');
  let child: UtilityProcess | undefined;
  let initialization: Promise<void> | undefined;
  let disposal: Promise<void> | undefined;
  let closing = false;
  let acknowledged = false;
  let exited = false;
  let ready = false;
  let epoch: string | undefined;
  const fileListeners = new Set<
    (event: import('../../shared/contracts/files').FileEvent) => void
  >();
  const invalidationListeners = new Set<() => void>();
  const invalidateFiles = () => {
    options.computerHost?.revoke();
    void options.browserHost?.request({ action: 'revoke' }).catch(() => {});
    epoch = undefined;
    for (const listener of invalidationListeners) listener();
  };
  let requestId = 0;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  const initialized = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<number>();
  void initialized.promise.catch(() => {});
  void closed.promise.catch(() => {});
  void ended.promise.catch(() => {});
  const rejectPending = (error: Error): void => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  const send = (message: BackendCommand): void => {
    child!.postMessage(message);
  };
  return {
    invalidateComputer(runId: string, cancel: boolean) {
      if (child && !closing && !exited) send({ type: 'computer-invalidate', runId, cancel });
    },
    browserChanged(page: BrowserPage) {
      if (child && !closing && !exited) send({ type: 'browser-changed', page });
    },
    getEpoch: () => epoch,
    onFileEvent(listener: (event: import('../../shared/contracts/files').FileEvent) => void) {
      fileListeners.add(listener);
      return () => {
        fileListeners.delete(listener);
      };
    },
    onFilesInvalidated(listener: () => void) {
      invalidationListeners.add(listener);
      return () => {
        invalidationListeners.delete(listener);
      };
    },
    start(): Promise<void> {
      if (initialization) return initialization;
      if (closing) return Promise.reject(new Error('后台正在退出'));
      child = utilityProcess.fork(
        join(__dirname, 'backend.cjs'),
        [
          options.dataDirectory,
          `--appearance-settings=${options.appearanceSettingsPath}`,
          `--app-version=${app.getVersion()}`,
          ...(app.isPackaged ? ['--packaged'] : []),
          ...(modelHttpDebug ? ['--model-http-debug'] : []),
          ...(!app.isPackaged && process.env['LIMEA_DISABLE_SANDBOX_SETUP'] === '1'
            ? ['--skip-sandbox-setup']
            : []),
        ],
        {
          serviceName: 'LimeA Backend',
          stdio: 'pipe',
        },
      );
      child.stdout?.pipe(process.stdout, { end: false });
      child.stderr?.pipe(process.stderr, { end: false });
      const timeout = setTimeout(() => initialized.reject(new Error('后台启动超时')), 30_000);
      child.on('message', (message: BackendEvent) => {
        if (message.type === 'computer-request') {
          const respond = (value?: import('../../shared/contracts/computer-use').ComputerReply) => {
            if (child && !closing && !exited)
              send({ type: 'computer-response', id: message.id, ...(value ? { value } : {}) });
          };
          if (!closing && options.computerHost)
            void options.computerHost.request(message.request).then(respond, () => respond());
          else respond();
          return;
        }
        if (message.type === 'browser-cancel') {
          void options.browserHost
            ?.request({ action: 'revoke', runId: message.runId, permanent: true })
            .catch(() => {});
          return;
        }
        if (message.type === 'browser-request') {
          if ((closing || exited) && message.request.action !== 'revoke') {
            if (!exited)
              send({
                type: 'browser-response',
                id: message.id,
                error: { code: 'browser-host-closing', uncertain: false },
              });
            return;
          }
          const target = child;
          void (
            options.browserHost?.request(message.request) ??
            Promise.reject(new BrowserError('browser-unavailable'))
          ).then(
            (value) => {
              if (target === child && !exited)
                send({ type: 'browser-response', id: message.id, value });
            },
            (error) => {
              if (target === child && !exited)
                send({
                  type: 'browser-response',
                  id: message.id,
                  error: {
                    code: error instanceof BrowserError ? error.code : 'browser-operation-failed',
                    uncertain: error instanceof BrowserError && error.uncertain,
                  },
                });
            },
          );
          return;
        }
        if (message.type === 'ask-settings-request') {
          void (async () => {
            let value: AskSettings | null = null;
            try {
              value = (await options.readAskSettings?.()) ?? null;
            } catch {
              /* 后台收到不可用，不能降级成不限时。 */
            }
            if (!closing && !exited) send({ type: 'ask-settings-response', id: message.id, value });
          })();
          return;
        }
        if (message.type === 'model-connection-request') {
          void (async () => {
            let value: BackendModelContext | null = null;
            try {
              value =
                (await options.resolveModelConnection?.(
                  message.selection,
                  message.teamCharacterId,
                )) ?? null;
            } catch {
              /* 解析失败按无可用连接处理，让定时任务走退避。 */
            }
            if (!closing && !exited)
              send({ type: 'model-connection-response', id: message.id, value });
          })();
          return;
        }
        if (message.type === 'file-event') {
          if (message.value.backendEpoch === epoch)
            for (const listener of fileListeners) listener(message.value);
          return;
        }
        if (
          message.type === 'search-credential-request' ||
          message.type === 'speech-credential-request'
        ) {
          let value: string | null = null;
          try {
            const request = message.request;
            if (safeStorage.isEncryptionAvailable() && request.ciphertext.length <= 32768) {
              const secret: unknown = JSON.parse(
                safeStorage.decryptString(Buffer.from(request.ciphertext, 'base64')),
              );
              if (
                secret &&
                typeof secret === 'object' &&
                'providerId' in secret &&
                secret.providerId === request.providerId &&
                'endpoint' in secret &&
                secret.endpoint === request.endpoint &&
                'apiKey' in secret &&
                typeof secret.apiKey === 'string'
              ) {
                const binding =
                  message.type === 'speech-credential-request' ? message.request : undefined;
                const modern =
                  binding?.configurationId &&
                  'configurationId' in secret &&
                  secret.configurationId === binding.configurationId &&
                  'slot' in secret &&
                  secret.slot === binding.slot;
                const legacy =
                  !binding?.configurationId ||
                  (!('configurationId' in secret) &&
                    binding.providerId === 'limea.minimax' &&
                    binding.configurationId === 'limea.minimax.default' &&
                    binding.slot === 'apiKey');
                if (modern || legacy) value = secret.apiKey;
              }
            }
          } catch {
            /* 密钥解密失败只返回不可用，不输出原始数据。 */
          }
          send({
            type:
              message.type === 'speech-credential-request'
                ? 'speech-credential-response'
                : 'search-credential-response',
            id: message.id,
            value,
          });
          return;
        }
        if (message.type === 'mcp-host-request') {
          const value = mcpVault(message.request);
          if (!closing && !exited) send({ type: 'mcp-host-response', id: message.id, value });
          return;
        }
        if (message.type === 'connection-host-request') {
          void connectionVault(message.request).then((value) => {
            if (!closing && !exited)
              send({ type: 'connection-host-response', id: message.id, value });
          });
          return;
        }
        if (message.type === 'plugin-dialog-request') {
          void (async () => {
            let value: import('../../shared/contracts/plugin-management').PluginDialogResult = {
              status: 'canceled',
            };
            try {
              value = (await options.onPluginDialog?.(message.request)) ?? { status: 'canceled' };
            } catch {
              // 桥接失败一律按取消收尾，不把主进程内部错误暴露给插件。
            }
            send({ type: 'plugin-dialog-response', id: message.id, value });
          })();
          return;
        }
        if (message.type === 'speech-event') {
          options.onSpeechEvent?.(message.value);
          return;
        }
        if (message.type === 'plugin-window-invalidated') {
          options.onWindowInvalidation?.(message.change);
          return;
        }
        if (message.type === 'plugin-model-providers-changed') {
          options.onModelProvidersChanged?.();
          return;
        }
        if (message.type === 'database-progress') {
          options.onProgress(message.value);
          return;
        }
        if (message.type === 'chat-event') {
          options.onChatEvent(message.value);
          return;
        }
        if (message.type === 'team-group-changed') {
          options.onTeamGroupChanged?.(message.value);
          return;
        }
        if (message.type === 'game-center-event') {
          options.onGameCenterEvent?.(message.value);
          return;
        }
        if (message.type === 'team-desktop-reminder') {
          if (!closing) {
            try {
              options.onTeamDesktopReminder?.(message.value);
            } catch {
              console.warn('[LimeA] team-desktop-reminder', 'reminder-dispatch-failed');
            }
          }
          return;
        }
        if (message.type === 'reply') {
          const request = pending.get(message.id);
          if (!request) return;
          pending.delete(message.id);
          if (message.error)
            request.reject(
              Object.assign(new Error(message.error.message), { code: message.error.code }),
            );
          else request.resolve(message.value);
          return;
        }
        if (message.type === 'ready') {
          epoch = message.epoch;
          ready = true;
          initialized.resolve();
          return;
        }
        if (message.type === 'fatal') {
          invalidateFiles();
          if (modelHttpDebug) console.error('[LimeA backend] fatal', message.error);
          const error = new StorageError(message.error);
          initialized.reject(error);
          rejectPending(error);
          if (!closing) options.onFailure(error);
          return;
        }
        invalidateFiles();
        acknowledged = !message.error;
        if (message.error) closed.reject(new StorageError(message.error));
        else closed.resolve();
        send({ type: 'finish' });
      });
      child.on('exit', (code) => {
        invalidateFiles();
        if (modelHttpDebug) console.error('[LimeA backend] exit', { code, closing, acknowledged });
        exited = true;
        const error = new Error(`后台进程退出：${code}，关闭确认：${acknowledged}`);
        initialized.reject(error);
        rejectPending(error);
        if (!acknowledged) closed.reject(error);
        ended.resolve(code);
        if (!closing) options.onFailure(error);
      });
      initialization = initialized.promise.finally(() => clearTimeout(timeout));
      return initialization;
    },
    request<T>(operation: BackendOperation): Promise<T> {
      if (!child || !ready || closing || exited)
        return Promise.reject(new Error('聊天后台未就绪或正在关闭'));
      const id = ++requestId;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: (value) => resolve(value as T), reject });
        try {
          send({ type: 'request', id, operation });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      closing = true;
      invalidateFiles();
      rejectPending(new Error('聊天后台正在退出'));
      disposal = (async () => {
        if (!child) return;
        // 超时只作为失败后的资源回收，不算正常取消或成功关库。
        const timeout = setTimeout(() => {
          closed.reject(new Error('后台关闭超时'));
          if (!exited) child!.kill();
        }, 15_000);
        try {
          if (!exited) send({ type: 'shutdown' });
          let failure: unknown;
          try {
            await closed.promise;
          } catch (error) {
            failure = error;
          }
          const code = await ended.promise;
          if (failure) throw failure;
          if (code !== 0 || !acknowledged) throw new Error(`后台未成功关闭：${code}`);
        } finally {
          clearTimeout(timeout);
        }
      })();
      return disposal;
    },
  };
}
