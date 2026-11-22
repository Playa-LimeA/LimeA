import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { ATTACHMENT_MAX_COUNT, type MessageAttachment } from '../../shared/contracts/attachments';
import { readPickedFile } from './attachment-file';
import type { createBackendHost } from '../backend/backend-host';

/** Chromium 的 ERR_ABORTED：被取消、未提交的导航，原文档仍在。 */
const ERR_ABORTED = -3;

/**
 * 附件草稿按页面文档归属。文档代次只在原文档实际被替换（导航提交或提交错误页）、
 * 渲染进程崩溃或页面销毁时推进，并同步撤销旧所有者键；被取消的导航不影响草稿。
 */
export function registerAttachmentIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  const { backend, assertMainFrame } = options;
  const nonce = randomUUID();
  const generations = new WeakMap<WebContents, number>();
  const tracked = new WeakSet<WebContents>();
  const ownerKey = (sender: WebContents) => `${nonce}:${sender.id}:${generations.get(sender) ?? 0}`;
  const revoke = (sender: WebContents) => {
    const key = ownerKey(sender);
    generations.set(sender, (generations.get(sender) ?? 0) + 1);
    void backend
      .request({ type: 'attachment', action: 'revoke-owner', ownerKey: key })
      .catch(() => {});
  };
  const track = (sender: WebContents) => {
    if (tracked.has(sender)) return;
    tracked.add(sender);
    sender.on('did-navigate', () => revoke(sender));
    sender.on('did-fail-provisional-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== ERR_ABORTED) revoke(sender);
    });
    sender.on('render-process-gone', () => revoke(sender));
    sender.once('destroyed', () => revoke(sender));
  };
  /** 在任何异步等待之前固定调用页面的所有者键。 */
  const caller = (event: IpcMainInvokeEvent) => {
    assertMainFrame(event);
    track(event.sender);
    return ownerKey(event.sender);
  };
  const call = async (key: string, action: string, input?: unknown) => {
    await backend.start();
    return backend.request({
      type: 'attachment',
      action: action as never,
      ownerKey: key,
      input,
    });
  };
  const handlers: Record<string, (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>> =
    {
      [DESKTOP_IPC.attachmentCreateDraft]: (event, input) =>
        call(caller(event), 'create-draft', input),
      [DESKTOP_IPC.attachmentStageBytes]: (event, input) =>
        call(caller(event), 'stage-bytes', input),
      [DESKTOP_IPC.attachmentCancel]: (event, input) => call(caller(event), 'cancel', input),
      [DESKTOP_IPC.attachmentDiscardDraft]: (event, input) =>
        call(caller(event), 'discard-draft', input),
      [DESKTOP_IPC.attachmentListDraft]: (event, input) => call(caller(event), 'list-draft', input),
      [DESKTOP_IPC.attachmentPreview]: (event, input) => call(caller(event), 'preview', input),
      [DESKTOP_IPC.attachmentPick]: async (event, input) => {
        const key = caller(event);
        const draftId = (input as { draftId?: unknown } | null)?.draftId;
        if (typeof draftId !== 'string') throw new Error('attachment-draft-required');
        const window = BrowserWindow.fromWebContents(event.sender);
        const selected = window
          ? await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] })
          : await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
        if (selected.canceled) return { attachments: [], errors: [] };
        const attachments: MessageAttachment[] = [];
        const errors: { name: string; code: string; message: string }[] = [];
        for (const path of selected.filePaths.slice(0, ATTACHMENT_MAX_COUNT)) {
          const name = basename(path);
          try {
            const bytes = await readPickedFile(path);
            attachments.push(
              (await call(key, 'stage-bytes', {
                draftId,
                attachmentId: randomUUID(),
                name,
                bytes,
              })) as MessageAttachment,
            );
          } catch (error) {
            const code =
              (error as { code?: string }).code ??
              (error instanceof Error ? error.message : 'attachment-failed');
            errors.push({ name, code, message: error instanceof Error ? error.message : code });
          }
        }
        return { attachments, errors };
      },
    };
  // Electron 丢弃抛出错误上的自定义属性；沿用受限入口的编码回执，保留可翻译的失败原因。
  for (const [channel, handler] of Object.entries(handlers))
    ipcMain.handle(channel, async (event, input) => {
      try {
        return { ok: true, value: await handler(event, input) };
      } catch (error) {
        const code =
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : error instanceof Error && /^attachment-[a-z-]+$/.test(error.message)
              ? error.message
              : 'attachment-failed';
        return { ok: false, code };
      }
    });
  return {
    /** 发送、入队等入口在任何异步等待之前取得调用页面的所有者键。 */
    ownerKey: caller,
    dispose: () => {
      for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    },
  };
}
