import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_TEXT_MAX_BYTES,
  type MessageAttachment,
} from '../../../../shared/contracts/attachments';
import { IMAGE_MAX_FILE_BYTES } from '../../../../shared/contracts/tools/image-read';

export interface ComposerAttachmentItem {
  attachmentId: string;
  name: string;
  status: 'uploading' | 'ready' | 'error';
  /** 失败原因的错误码，界面按码翻译。 */
  error?: string;
  view?: MessageAttachment;
}

interface DraftState {
  draftId: string | null;
  items: ComposerAttachmentItem[];
  picking?: boolean;
}

type AttachmentServices = Pick<
  DesktopApi,
  | 'attachmentCreateDraft'
  | 'attachmentPick'
  | 'attachmentStageBytes'
  | 'attachmentCancel'
  | 'attachmentDiscardDraft'
>;

// 跨 contextBridge 的错误会丢掉自定义属性；编码回执把错误码放在 message 里。
const errorCode = (cause: unknown) => {
  if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string')
    return cause.code;
  const message = cause instanceof Error ? cause.message.replace(/^Error:\s*/, '') : '';
  return /^[a-z0-9]+(-[a-z0-9]+)+$/.test(message) ? message : 'attachment-failed';
};

/**
 * 输入框附件草稿。每个会话（新会话记为 null）各自保留一份草稿，切换会话后切回仍在。
 * 渲染进程只持有附件标识和展示元数据；拖放与粘贴用浏览器 File 接口读取用户真实给出的文件。
 */
export function useComposerAttachments(
  services: AttachmentServices,
  sessionId: string | null,
  teamCharacterId?: string,
  onDraftActivity?: () => void,
) {
  const drafts = useRef(new Map<string | null, DraftState>());
  const [, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const key = teamCharacterId ?? sessionId;
  const team = teamCharacterId !== undefined;
  const stateFor = useCallback((target: string | null): DraftState => {
    let state = drafts.current.get(target);
    if (!state) drafts.current.set(target, (state = { draftId: null, items: [] }));
    return state;
  }, []);
  const current = stateFor(key);
  const pendingDraft = useRef(new Map<string | null, Promise<string>>());
  const ensureDraft = useCallback(
    async (target: string | null) => {
      const state = stateFor(target);
      if (state.draftId) return state.draftId;
      let pending = pendingDraft.current.get(target);
      if (!pending) {
        pending = services
          .attachmentCreateDraft(
            team && target !== null ? { teamCharacterId: target } : { sessionId: target },
          )
          .then(({ draftId }) => {
            stateFor(target).draftId = draftId;
            return draftId;
          })
          .finally(() => pendingDraft.current.delete(target));
        pendingDraft.current.set(target, pending);
      }
      return pending;
    },
    [services, stateFor, team],
  );
  const update = useCallback(
    (target: string | null, attachmentId: string, patch: Partial<ComposerAttachmentItem>) => {
      const state = stateFor(target);
      state.items = state.items.map((item) =>
        item.attachmentId === attachmentId ? { ...item, ...patch } : item,
      );
      refresh();
    },
    [refresh, stateFor],
  );

  const addFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length) onDraftActivity?.();
      const target = key;
      const state = stateFor(target);
      const room = ATTACHMENT_MAX_COUNT - state.items.length;
      for (const [index, file] of files.entries()) {
        const attachmentId = crypto.randomUUID();
        const name = file.name || 'pasted-image.png';
        if (index >= room) {
          state.items = [
            ...state.items,
            { attachmentId, name, status: 'error', error: 'attachment-count-exceeded' },
          ];
          continue;
        }
        // 读取字节前先按大小预检，避免把超限文件整段读入内存。
        const limit = file.type.startsWith('image/')
          ? IMAGE_MAX_FILE_BYTES
          : ATTACHMENT_TEXT_MAX_BYTES;
        if (file.size > limit) {
          state.items = [
            ...state.items,
            {
              attachmentId,
              name,
              status: 'error',
              error: file.type.startsWith('image/')
                ? 'image-size-exceeded'
                : 'attachment-text-exceeded',
            },
          ];
          continue;
        }
        state.items = [...state.items, { attachmentId, name, status: 'uploading' }];
        refresh();
        void (async () => {
          try {
            const draftId = await ensureDraft(target);
            const bytes = new Uint8Array(await file.arrayBuffer());
            const view = await services.attachmentStageBytes({
              draftId,
              attachmentId,
              name,
              bytes,
            });
            // 用户在上传期间已移除：撤回暂存。
            if (!stateFor(target).items.some((item) => item.attachmentId === attachmentId)) {
              await services.attachmentCancel({ draftId, attachmentId }).catch(() => {});
              return;
            }
            update(target, attachmentId, { status: 'ready', view, name: view.name });
          } catch (cause) {
            update(target, attachmentId, { status: 'error', error: errorCode(cause) });
          }
        })();
      }
      refresh();
    },
    [ensureDraft, key, onDraftActivity, refresh, services, stateFor, update],
  );

  const pick = useCallback(async () => {
    const target = key;
    const state = stateFor(target);
    if (state.picking) return;
    onDraftActivity?.();
    state.picking = true;
    refresh();
    try {
      const draftId = await ensureDraft(target);
      const result = await services.attachmentPick({ draftId });
      state.items = [
        ...state.items,
        ...result.attachments.map((view) => ({
          attachmentId: view.attachmentId,
          name: view.name,
          status: 'ready' as const,
          view,
        })),
        ...result.errors.map((failure) => ({
          attachmentId: crypto.randomUUID(),
          name: failure.name,
          status: 'error' as const,
          error: failure.code,
        })),
      ];
    } catch (cause) {
      state.items = [
        ...state.items,
        { attachmentId: crypto.randomUUID(), name: '', status: 'error', error: errorCode(cause) },
      ];
    } finally {
      state.picking = false;
      refresh();
    }
  }, [ensureDraft, key, onDraftActivity, refresh, services, stateFor]);

  const remove = useCallback(
    async (attachmentId: string) => {
      const target = key;
      const state = stateFor(target);
      const item = state.items.find((entry) => entry.attachmentId === attachmentId);
      if (item) onDraftActivity?.();
      state.items = state.items.filter((entry) => entry.attachmentId !== attachmentId);
      refresh();
      if (item && item.status !== 'error' && state.draftId)
        await services.attachmentCancel({ draftId: state.draftId, attachmentId }).catch(() => {});
    },
    [key, onDraftActivity, refresh, services, stateFor],
  );

  /** 发送或入队成功后：附件已绑定，草稿作废，下一条消息使用新草稿。 */
  const clear = useCallback(
    (target: string | null) => {
      const state = stateFor(target);
      const draftId = state.draftId;
      drafts.current.delete(target);
      refresh();
      if (draftId) void services.attachmentDiscardDraft({ draftId }).catch(() => {});
    },
    [refresh, services, stateFor],
  );

  // 卸载时丢弃全部草稿；页面重载由主进程按文档代次撤销。
  useEffect(
    () => () => {
      for (const state of drafts.current.values())
        if (state.draftId)
          void services.attachmentDiscardDraft({ draftId: state.draftId }).catch(() => {});
    },
    [services],
  );

  const ready = current.items.filter((item) => item.status === 'ready');
  return {
    sessionKey: key,
    items: current.items,
    uploading:
      Boolean(current.picking) || current.items.some((item) => item.status === 'uploading'),
    /** 可随消息提交的附件；有失败项时仍可发送其余附件，失败项需用户移除或忽略。 */
    submission:
      current.draftId && ready.length
        ? {
            attachmentDraftId: current.draftId,
            attachmentIds: ready.map((item) => item.attachmentId),
          }
        : undefined,
    hasImages: ready.some((item) => item.view?.kind === 'image'),
    addFiles,
    pick,
    remove,
    clear,
  };
}

export type ComposerAttachments = ReturnType<typeof useComposerAttachments>;
