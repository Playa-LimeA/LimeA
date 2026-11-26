import type { AttachmentStore, StagedAttachmentRecord } from '../ports/attachment-store.ts';
import type { ImageFiles } from '../ports/image-files.ts';
import { ChatServiceError } from '../conversations/errors.ts';
import { teamDirectSessionId } from '../conversations/team-direct-session.ts';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_STAGE_CONCURRENCY,
  ATTACHMENT_TEXT_MAX_BYTES,
  ATTACHMENT_TEXT_TOTAL_MAX_BYTES,
  attachmentDisplayName,
  attachmentPreviewInputSchema,
  attachmentRefInputSchema,
  attachmentDraftInputSchema,
  createAttachmentDraftInputSchema,
  stageAttachmentBytesInputSchema,
  type AttachmentPreview,
  type MessageAttachment,
} from '../../shared/contracts/attachments.ts';
import { IMAGE_MAX_FILE_BYTES } from '../../shared/contracts/tools/image-read.ts';

const fail = (code: string, message: string): never => {
  throw new ChatServiceError(code, message);
};

/** 只按文件头判断是否为支持的图片；具体格式与解码仍由图片快照完整校验。 */
export function looksLikeImage(bytes: Uint8Array): boolean {
  const at = (offset: number, values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  return (
    at(0, [0xff, 0xd8, 0xff]) ||
    at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    at(0, [0x47, 0x49, 0x46, 0x38]) ||
    (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50]))
  );
}

const TEXT_TYPES: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
};

/** UTF-8 严格解码；含 NUL 的内容视为二进制。去掉开头的 BOM。 */
export function decodeTextAttachment(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function textMediaType(name: string): string {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return TEXT_TYPES[extension] ?? 'text/plain';
}

/** 所有者键由主进程按调用页面的文档代次给出，渲染进程不能指定。 */
export interface AttachmentCaller {
  ownerKey: string;
}

export function createAttachmentService(options: {
  store: AttachmentStore;
  images: Pick<ImageFiles, 'captureBytes' | 'load'>;
  createId: () => string;
}) {
  const running = new Map<string, AbortController>();
  const key = (draftId: string, attachmentId: string) => `${draftId}:${attachmentId}`;
  return {
    async initialize(): Promise<void> {
      await options.store.resetAttachmentDrafts();
    },
    async createDraft(caller: AttachmentCaller, raw: unknown): Promise<{ draftId: string }> {
      const input = createAttachmentDraftInputSchema.parse(raw);
      const draftId = options.createId();
      await options.store.createAttachmentDraft({
        draftId,
        ownerKey: caller.ownerKey,
        ...('teamCharacterId' in input
          ? {
              teamCharacterId: input.teamCharacterId,
              targetSessionId: teamDirectSessionId(input.teamCharacterId),
            }
          : { targetSessionId: input.sessionId }),
      });
      return { draftId };
    },
    async revokeOwner(ownerKey: string): Promise<void> {
      for (const [id, controller] of running) if (id.startsWith(`${ownerKey}|`)) controller.abort();
      await options.store.revokeAttachmentOwner({ ownerKey });
    },
    async stageBytes(caller: AttachmentCaller, raw: unknown): Promise<MessageAttachment> {
      const input = stageAttachmentBytesInputSchema.parse(raw);
      const scope = { draftId: input.draftId, ownerKey: caller.ownerKey };
      const existing = await options.store.getStagedAttachment({
        ...scope,
        attachmentId: input.attachmentId,
      });
      if (existing) return existing;
      const runningKey = `${caller.ownerKey}|${key(input.draftId, input.attachmentId)}`;
      if (running.has(runningKey)) fail('attachment-busy', '该附件正在处理');
      if (running.size >= ATTACHMENT_STAGE_CONCURRENCY)
        fail('attachment-busy', '附件处理中，请稍后再添加');
      const usage = await options.store.checkAttachmentDraft(scope);
      if (usage.count >= ATTACHMENT_MAX_COUNT)
        fail('attachment-count-exceeded', `每条消息最多 ${ATTACHMENT_MAX_COUNT} 个附件`);
      const name = attachmentDisplayName(input.name);
      const bytes = input.bytes;
      if (!bytes.byteLength) fail('attachment-empty', '文件为空');
      const controller = new AbortController();
      running.set(runningKey, controller);
      // 取消可能与写库交错：写入后再看一次取消信号，已取消则撤回该行。
      const commit = async (record: StagedAttachmentRecord) => {
        const view = await options.store.insertStagedAttachment({ ...scope, record });
        if (controller.signal.aborted) {
          await options.store
            .removeStagedAttachment({ ...scope, attachmentId: record.attachmentId })
            .catch(() => {});
          controller.signal.throwIfAborted();
        }
        return view;
      };
      try {
        if (looksLikeImage(bytes)) {
          if (bytes.byteLength > IMAGE_MAX_FILE_BYTES)
            fail('image-size-exceeded', '图片超过大小上限');
          const image = await options.images.captureBytes(
            bytes,
            input.attachmentId,
            name,
            controller.signal,
          );
          controller.signal.throwIfAborted();
          return await commit({
            attachmentId: input.attachmentId,
            kind: 'image',
            name,
            mediaType: image.mediaType,
            bytes: image.sizeBytes,
            image,
          });
        }
        if (bytes.byteLength > ATTACHMENT_TEXT_MAX_BYTES)
          fail('attachment-text-exceeded', '文本附件超过 256 KiB');
        if (usage.textBytes + bytes.byteLength > ATTACHMENT_TEXT_TOTAL_MAX_BYTES)
          fail('attachment-text-exceeded', '文本附件合计超过 512 KiB');
        const text = decodeTextAttachment(bytes);
        if (text === null) fail('attachment-type-unsupported', '仅支持图片和 UTF-8 文本文件');
        controller.signal.throwIfAborted();
        return await commit({
          attachmentId: input.attachmentId,
          kind: 'text',
          name,
          mediaType: textMediaType(name),
          bytes: bytes.byteLength,
          text: text!,
        });
      } catch (error) {
        if (controller.signal.aborted) fail('attachment-cancelled', '已取消添加附件');
        throw error;
      } finally {
        running.delete(runningKey);
      }
    },
    async cancel(caller: AttachmentCaller, raw: unknown): Promise<void> {
      const input = attachmentRefInputSchema.parse(raw);
      running.get(`${caller.ownerKey}|${key(input.draftId, input.attachmentId)}`)?.abort();
      await options.store.removeStagedAttachment({ ...input, ownerKey: caller.ownerKey });
    },
    async discardDraft(caller: AttachmentCaller, raw: unknown): Promise<void> {
      const input = attachmentDraftInputSchema.parse(raw);
      for (const [id, controller] of running)
        if (id.startsWith(`${caller.ownerKey}|${input.draftId}:`)) controller.abort();
      await options.store.discardAttachmentDraft({ ...input, ownerKey: caller.ownerKey });
    },
    async listDraft(caller: AttachmentCaller, raw: unknown): Promise<MessageAttachment[]> {
      const input = attachmentDraftInputSchema.parse(raw);
      return options.store.listDraftAttachments({ ...input, ownerKey: caller.ownerKey });
    },
    async preview(caller: AttachmentCaller, raw: unknown): Promise<AttachmentPreview> {
      const input = attachmentPreviewInputSchema.parse(raw);
      const record = await options.store.readAttachmentForPreview(
        input.scope === 'draft' ? { ...input, ownerKey: caller.ownerKey } : input,
      );
      if (record.kind === 'text')
        return { kind: 'text', mediaType: record.mediaType, text: record.text!, name: record.name };
      const data = await options.images.load(record.image!, AbortSignal.timeout(10_000));
      return { kind: 'image', mediaType: record.mediaType, data, name: record.name };
    },
  };
}

export type AttachmentService = ReturnType<typeof createAttachmentService>;
