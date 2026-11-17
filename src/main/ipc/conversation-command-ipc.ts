import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { submitConversationCommandSchema } from '../../shared/contracts/conversation-commands';
import type { ConversationCommandReceipt } from '../../shared/contracts/conversation-commands';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { BackendOperation } from '../../shared/protocol/backend';
import type { createBackendHost } from '../backend/backend-host';
import type { createModelSettingsStore } from '../settings/model-settings-store';
import type { createUserProfileStore } from '../settings/user-profile-store';

const id = z.string().min(1).max(128);
const requestSchema = z.object({ requestKey: id }).strict();
const sourceSchema = z.object({ sourceSessionId: id }).strict();

/** 命令保持独立的受限入口，空正文只在这里合法。 */
export function registerConversationCommandIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  modelSettings: ReturnType<typeof createModelSettingsStore>;
  userProfile: ReturnType<typeof createUserProfileStore>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  const request = (operation: BackendOperation) =>
    options.backend.request<ConversationCommandReceipt | ConversationCommandReceipt[] | null>(
      operation,
    );
  const context = async () => {
    // 模型配置不是纯打开命令和回执恢复的前提，由应用层按真实操作验证。
    const [connection, profile] = await Promise.all([
      options.modelSettings.getConnection().catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'model-not-configured')
          return undefined;
        throw error;
      }),
      options.userProfile.get(),
    ]);
    return { ...(connection ? { connection } : {}), userProfile: profile };
  };
  const handlers: [string, (raw: unknown) => Promise<unknown>][] = [
    [
      DESKTOP_IPC.chatSubmitConversationCommand,
      async (raw) => {
        const input = submitConversationCommandSchema.parse(raw);
        return request({ type: 'submit-conversation-command', input, ...(await context()) });
      },
    ],
    [
      DESKTOP_IPC.chatGetConversationCommand,
      (raw) => request({ type: 'get-conversation-command', input: requestSchema.parse(raw) }),
    ],
    [
      DESKTOP_IPC.chatListConversationCommands,
      (raw) => request({ type: 'list-conversation-commands', input: sourceSchema.parse(raw) }),
    ],
    [
      DESKTOP_IPC.chatCancelConversationCommand,
      (raw) => request({ type: 'cancel-conversation-command', input: requestSchema.parse(raw) }),
    ],
    [
      DESKTOP_IPC.chatRetryConversationCommand,
      async (raw) => {
        const input = requestSchema.parse(raw);
        return request({ type: 'retry-conversation-command', input, ...(await context()) });
      },
    ],
  ];
  for (const [channel, handle] of handlers) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      options.assertMainFrame(event);
      try {
        await options.backend.start();
        options.assertMainFrame(event);
        return { ok: true, value: await handle(raw) };
      } catch (error) {
        return {
          ok: false,
          code:
            error instanceof z.ZodError
              ? 'conversation-command-invalid'
              : error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code
                : 'conversation-command-failed',
        };
      }
    });
  }
  return () => {
    for (const [channel] of handlers) ipcMain.removeHandler(channel);
  };
}
