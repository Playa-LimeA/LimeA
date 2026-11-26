import type { MessageAttachment } from '../../shared/contracts/attachments.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';

export interface StagedAttachmentRecord {
  attachmentId: string;
  kind: 'image' | 'text';
  name: string;
  mediaType: string;
  bytes: number;
  image?: ImageReadResult;
  text?: string;
}

export interface AttachmentRecord extends StagedAttachmentRecord {
  state: 'staged' | 'queued' | 'bound';
  draftId: string | null;
  inputId: string | null;
  sessionId: string | null;
  messageId: string | null;
  ordinal: number | null;
  omittedAt: number | null;
}

/** 附件草稿与暂存的持久事实；所有者键由主进程给出，每次写入都在事务内核对。 */
export interface AttachmentStore {
  createAttachmentDraft(input: {
    draftId: string;
    ownerKey: string;
    targetSessionId: string | null;
    teamCharacterId?: string;
  }): Promise<void>;
  revokeAttachmentOwner(input: { ownerKey: string }): Promise<void>;
  checkAttachmentDraft(input: {
    draftId: string;
    ownerKey: string;
  }): Promise<{ count: number; textBytes: number }>;
  getStagedAttachment(input: {
    draftId: string;
    ownerKey: string;
    attachmentId: string;
  }): Promise<MessageAttachment | null>;
  insertStagedAttachment(input: {
    draftId: string;
    ownerKey: string;
    record: StagedAttachmentRecord;
  }): Promise<MessageAttachment>;
  removeStagedAttachment(input: {
    draftId: string;
    ownerKey: string;
    attachmentId: string;
  }): Promise<void>;
  discardAttachmentDraft(input: { draftId: string; ownerKey: string }): Promise<void>;
  listDraftAttachments(input: { draftId: string; ownerKey: string }): Promise<MessageAttachment[]>;
  readAttachmentForPreview(
    input:
      | { scope: 'draft'; draftId: string; ownerKey: string; attachmentId: string }
      | { scope: 'queue'; sessionId: string; inputId: string; attachmentId: string }
      | { scope: 'message'; sessionId: string; messageId: string; attachmentId: string },
  ): Promise<AttachmentRecord>;
  /** 已绑定到用户消息的附件（含正文与快照引用），按顺序返回；只供后台投影使用。 */
  listMessageAttachments(messageId: string): Promise<AttachmentRecord[]>;
  getMessageAttachments(attachmentIds: string[]): Promise<AttachmentRecord[]>;
  resetAttachmentDrafts(): Promise<void>;
}
