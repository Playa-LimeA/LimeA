import type { DatabaseSync } from 'node:sqlite';
import { fail } from './errors.ts';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_TEXT_TOTAL_MAX_BYTES,
  type MessageAttachment,
} from '../../shared/contracts/attachments.ts';
import { imageReadResultSchema } from '../../shared/contracts/tools/image-read.ts';
import type {
  AttachmentRecord,
  StagedAttachmentRecord,
} from '../../application/ports/attachment-store.ts';

const COLUMNS =
  'attachment_id,state,draft_id,input_id,session_id,message_id,ordinal,kind,name,media_type,bytes,image_json,text_content,omitted_at';

export function attachmentsAvailable(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='message_attachments'").get());
}

export function readAttachmentRow(row: Record<string, unknown>): AttachmentRecord {
  const kind = String(row['kind']) as 'image' | 'text';
  return {
    attachmentId: String(row['attachment_id']),
    state: String(row['state']) as AttachmentRecord['state'],
    draftId: row['draft_id'] === null ? null : String(row['draft_id']),
    inputId: row['input_id'] === null ? null : String(row['input_id']),
    sessionId: row['session_id'] === null ? null : String(row['session_id']),
    messageId: row['message_id'] === null ? null : String(row['message_id']),
    ordinal: row['ordinal'] === null ? null : Number(row['ordinal']),
    kind,
    name: String(row['name']),
    mediaType: String(row['media_type']),
    bytes: Number(row['bytes']),
    omittedAt: row['omitted_at'] === null ? null : Number(row['omitted_at']),
    ...(kind === 'image'
      ? { image: imageReadResultSchema.parse(JSON.parse(String(row['image_json']))) }
      : { text: String(row['text_content']) }),
  };
}

/** 渲染进程只拿到展示元数据，不含正文、像素或任何路径。 */
export function attachmentView(record: AttachmentRecord): MessageAttachment {
  return {
    attachmentId: record.attachmentId,
    kind: record.kind,
    name: record.name,
    bytes: record.bytes,
    mediaType: record.mediaType,
    ...(record.image
      ? {
          image: {
            width: record.image.width!,
            height: record.image.height!,
            sha256: record.image.sha256,
          },
        }
      : {}),
    ...(record.text !== undefined ? { text: { chars: [...record.text].length } } : {}),
    ...(record.omittedAt !== null ? { omitted: true as const } : {}),
  };
}

function textBytes(db: DatabaseSync, column: 'draft_id' | 'message_id' | 'input_id', id: string) {
  const row = db
    .prepare(
      `SELECT count(*) count, coalesce(sum(CASE WHEN kind='text' THEN bytes ELSE 0 END),0) text FROM message_attachments WHERE ${column}=?`,
    )
    .get(id)!;
  return { count: Number(row['count']), text: Number(row['text']) };
}

/** 草稿必须存在、未撤销，且所有者键与调用页面一致。 */
export function assertDraftOwner(db: DatabaseSync, draftId: string, ownerKey: string) {
  const row = db
    .prepare(
      `SELECT d.draft_id, d.owner_key, d.target_session_id, r.owner_key revoked
         FROM attachment_drafts d LEFT JOIN attachment_revoked_owners r ON r.owner_key=d.owner_key
        WHERE d.draft_id=?`,
    )
    .get(draftId);
  if (!row || row['revoked'] !== null || row['owner_key'] !== ownerKey)
    fail('attachment-draft-unavailable', '附件草稿已失效，请重新添加附件');
  return {
    targetSessionId: row['target_session_id'] === null ? null : String(row['target_session_id']),
  };
}

export function listAttachments(
  db: DatabaseSync,
  column: 'message_id' | 'input_id',
  id: string,
): AttachmentRecord[] {
  if (!attachmentsAvailable(db)) return [];
  return db
    .prepare(`SELECT ${COLUMNS} FROM message_attachments WHERE ${column}=? ORDER BY ordinal`)
    .all(id)
    .map((row) => readAttachmentRow(row));
}

/** 已绑定到用户消息的有序附件 ID；同键重试按它核对。 */
export function boundAttachmentIds(db: DatabaseSync, messageId: string): string[] {
  if (!attachmentsAvailable(db)) return [];
  return db
    .prepare('SELECT attachment_id FROM message_attachments WHERE message_id=? ORDER BY ordinal')
    .all(messageId)
    .map((row) => String(row['attachment_id']));
}

/**
 * 与写入用户消息同一事务：核对草稿所有者、目标会话与顺序，然后把暂存附件绑定到消息。
 * 目标为空的草稿只能用于新会话的首条消息。
 */
export function bindDraftAttachments(
  db: DatabaseSync,
  input: {
    draftId: string;
    ownerKey: string;
    attachmentIds: readonly string[];
    sessionId: string;
    messageId: string;
    /** 第 1 步事务外准备时读取的快照摘要；不一致说明附件已变化。 */
    sha256?: Readonly<Record<string, string>> | undefined;
    newSession: boolean;
  },
): void {
  if (!attachmentsAvailable(db)) fail('attachment-unavailable', '附件存储未准备');
  if (input.attachmentIds.length > ATTACHMENT_MAX_COUNT)
    fail('attachment-count-exceeded', `每条消息最多 ${ATTACHMENT_MAX_COUNT} 个附件`);
  const { targetSessionId } = assertDraftOwner(db, input.draftId, input.ownerKey);
  if (targetSessionId === null ? !input.newSession : targetSessionId !== input.sessionId)
    fail('attachment-draft-unavailable', '附件属于其他会话，请重新添加');
  let text = 0;
  input.attachmentIds.forEach((attachmentId, ordinal) => {
    const row = db
      .prepare(`SELECT ${COLUMNS} FROM message_attachments WHERE attachment_id=?`)
      .get(attachmentId);
    const record = row ? readAttachmentRow(row) : undefined;
    if (!record || record.state !== 'staged' || record.draftId !== input.draftId)
      fail('attachment-not-found', '附件已移除或不属于本草稿');
    const expected = input.sha256?.[attachmentId];
    if (expected && record.image?.sha256 !== expected)
      fail('attachment-changed', '附件已变化，请重新发送');
    if (record.kind === 'text') text += record.bytes;
    db.prepare(
      "UPDATE message_attachments SET state='bound', draft_id=NULL, session_id=?, message_id=?, ordinal=? WHERE attachment_id=?",
    ).run(input.sessionId, input.messageId, ordinal, attachmentId);
  });
  if (text > ATTACHMENT_TEXT_TOTAL_MAX_BYTES)
    fail('attachment-text-exceeded', '文本附件合计超过上限');
}

/** 入队事务：把草稿里的暂存附件转给待发项，核对所有者与目标会话。 */
export function queueDraftAttachments(
  db: DatabaseSync,
  input: {
    draftId: string;
    ownerKey: string;
    attachmentIds: readonly string[];
    sessionId: string;
    inputId: string;
  },
): void {
  if (!attachmentsAvailable(db)) fail('attachment-unavailable', '附件存储未准备');
  const { targetSessionId } = assertDraftOwner(db, input.draftId, input.ownerKey);
  if (targetSessionId !== input.sessionId)
    fail('attachment-draft-unavailable', '附件属于其他会话，请重新添加');
  let text = 0;
  input.attachmentIds.forEach((attachmentId, ordinal) => {
    const row = db
      .prepare(`SELECT ${COLUMNS} FROM message_attachments WHERE attachment_id=?`)
      .get(attachmentId);
    const record = row ? readAttachmentRow(row) : undefined;
    if (!record || record.state !== 'staged' || record.draftId !== input.draftId)
      fail('attachment-not-found', '附件已移除或不属于本草稿');
    if (record.kind === 'text') text += record.bytes;
    db.prepare(
      "UPDATE message_attachments SET state='queued', draft_id=NULL, input_id=?, session_id=?, ordinal=? WHERE attachment_id=?",
    ).run(input.inputId, input.sessionId, ordinal, attachmentId);
  });
  if (text > ATTACHMENT_TEXT_TOTAL_MAX_BYTES)
    fail('attachment-text-exceeded', '文本附件合计超过上限');
}

/** 派发事务：待发项的附件按当前顺序转为绑定到新用户消息，必须与派发时读取的列表一致。 */
export function bindQueuedAttachments(
  db: DatabaseSync,
  input: {
    inputId: string;
    sessionId: string;
    messageId: string;
    attachmentIds: readonly string[];
    sha256?: Readonly<Record<string, string>> | undefined;
  },
): void {
  if (!attachmentsAvailable(db)) {
    if (input.attachmentIds.length) fail('attachment-unavailable', '附件存储未准备');
    return;
  }
  const current = listAttachments(db, 'input_id', input.inputId);
  if (JSON.stringify(current.map((a) => a.attachmentId)) !== JSON.stringify(input.attachmentIds))
    fail('session-input-conflict', '排队消息的附件已变化');
  for (const record of current) {
    const expected = input.sha256?.[record.attachmentId];
    if (expected && record.image?.sha256 !== expected)
      fail('session-input-conflict', '排队消息的附件已变化');
  }
  db.prepare(
    "UPDATE message_attachments SET state='bound', input_id=NULL, message_id=? WHERE input_id=? AND session_id=?",
  ).run(input.messageId, input.inputId, input.sessionId);
}

export function createAttachmentRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
) {
  const available = () => attachmentsAvailable(db);
  const requireAvailable = () => {
    if (!available()) fail('attachment-unavailable', '附件存储未准备');
  };
  const getRow = (attachmentId: string) => {
    const row = db
      .prepare(`SELECT ${COLUMNS} FROM message_attachments WHERE attachment_id=?`)
      .get(attachmentId);
    return row ? readAttachmentRow(row) : undefined;
  };
  return {
    createAttachmentDraft(input: {
      draftId: string;
      ownerKey: string;
      targetSessionId: string | null;
      teamCharacterId?: string;
    }): void {
      requireAvailable();
      transact(() => {
        if (
          db
            .prepare('SELECT 1 FROM attachment_revoked_owners WHERE owner_key=?')
            .get(input.ownerKey)
        )
          fail('attachment-draft-unavailable', '页面已重新加载，请重新添加附件');
        if (input.teamCharacterId) {
          if (
            !db
              .prepare('SELECT 1 FROM character_library WHERE character_id=?')
              .get(input.teamCharacterId)
          )
            fail('character-unavailable', '该角色不可用');
          // First-send drafts need a precise target even if a background reply opens the chat first.
          const now = Date.now();
          db.prepare(
            `INSERT INTO sessions(session_id,title,created_at,updated_at,conversation_mode)
             VALUES (?,'新会话',?,?,'chat') ON CONFLICT(session_id) DO NOTHING`,
          ).run(input.targetSessionId, now, now);
        }
        if (
          input.targetSessionId !== null &&
          !db.prepare('SELECT 1 FROM sessions WHERE session_id=?').get(input.targetSessionId)
        )
          fail('session-not-found', '会话不存在');
        db.prepare(
          'INSERT INTO attachment_drafts(draft_id,owner_key,target_session_id,created_at) VALUES (?,?,?,?)',
        ).run(input.draftId, input.ownerKey, input.targetSessionId, Date.now());
      });
    },
    /** 原文档实际失效时调用：同一事务内记录撤销并删除该页面的草稿与暂存附件。 */
    revokeAttachmentOwner(input: { ownerKey: string }): void {
      if (!available()) return;
      transact(() => {
        db.prepare(
          'INSERT OR IGNORE INTO attachment_revoked_owners(owner_key,revoked_at) VALUES (?,?)',
        ).run(input.ownerKey, Date.now());
        db.prepare('DELETE FROM attachment_drafts WHERE owner_key=?').run(input.ownerKey);
      });
    },
    /** 暂存前的额度预检；真正的上限仍在写入事务里再次核对。 */
    checkAttachmentDraft(input: { draftId: string; ownerKey: string }): {
      count: number;
      textBytes: number;
    } {
      requireAvailable();
      assertDraftOwner(db, input.draftId, input.ownerKey);
      const usage = textBytes(db, 'draft_id', input.draftId);
      return { count: usage.count, textBytes: usage.text };
    },
    getStagedAttachment(input: {
      draftId: string;
      ownerKey: string;
      attachmentId: string;
    }): MessageAttachment | null {
      requireAvailable();
      assertDraftOwner(db, input.draftId, input.ownerKey);
      const row = getRow(input.attachmentId);
      if (!row) return null;
      if (row.state !== 'staged' || row.draftId !== input.draftId)
        fail('attachment-conflict', '附件标识已被占用');
      return attachmentView(row);
    },
    insertStagedAttachment(input: {
      draftId: string;
      ownerKey: string;
      record: StagedAttachmentRecord;
    }): MessageAttachment {
      requireAvailable();
      return transact(() => {
        assertDraftOwner(db, input.draftId, input.ownerKey);
        const existing = getRow(input.record.attachmentId);
        if (existing) {
          if (existing.state !== 'staged' || existing.draftId !== input.draftId)
            fail('attachment-conflict', '附件标识已被占用');
          return attachmentView(existing);
        }
        const usage = textBytes(db, 'draft_id', input.draftId);
        if (usage.count >= ATTACHMENT_MAX_COUNT)
          fail('attachment-count-exceeded', `每条消息最多 ${ATTACHMENT_MAX_COUNT} 个附件`);
        if (
          input.record.kind === 'text' &&
          usage.text + input.record.bytes > ATTACHMENT_TEXT_TOTAL_MAX_BYTES
        )
          fail('attachment-text-exceeded', '文本附件合计超过上限');
        db.prepare(
          `INSERT INTO message_attachments(attachment_id,state,draft_id,kind,name,media_type,bytes,image_json,text_content,created_at)
           VALUES (?,'staged',?,?,?,?,?,?,?,?)`,
        ).run(
          input.record.attachmentId,
          input.draftId,
          input.record.kind,
          input.record.name,
          input.record.mediaType,
          input.record.bytes,
          input.record.image
            ? JSON.stringify(imageReadResultSchema.parse(input.record.image))
            : null,
          input.record.kind === 'text' ? (input.record.text ?? '') : null,
          Date.now(),
        );
        return attachmentView(getRow(input.record.attachmentId)!);
      });
    },
    removeStagedAttachment(input: { draftId: string; ownerKey: string; attachmentId: string }) {
      if (!available()) return;
      transact(() => {
        assertDraftOwner(db, input.draftId, input.ownerKey);
        db.prepare(
          "DELETE FROM message_attachments WHERE attachment_id=? AND draft_id=? AND state='staged'",
        ).run(input.attachmentId, input.draftId);
      });
    },
    discardAttachmentDraft(input: { draftId: string; ownerKey: string }) {
      if (!available()) return;
      db.prepare('DELETE FROM attachment_drafts WHERE draft_id=? AND owner_key=?').run(
        input.draftId,
        input.ownerKey,
      );
    },
    listDraftAttachments(input: { draftId: string; ownerKey: string }): MessageAttachment[] {
      requireAvailable();
      assertDraftOwner(db, input.draftId, input.ownerKey);
      return db
        .prepare(`SELECT ${COLUMNS} FROM message_attachments WHERE draft_id=? ORDER BY created_at`)
        .all(input.draftId)
        .map((row) => attachmentView(readAttachmentRow(row)));
    },
    /** 预览先独立核对作用域，再核对附件行与之相符；返回内部记录供后台读取快照。 */
    readAttachmentForPreview(
      input:
        | { scope: 'draft'; draftId: string; ownerKey: string; attachmentId: string }
        | { scope: 'queue'; sessionId: string; inputId: string; attachmentId: string }
        | { scope: 'message'; sessionId: string; messageId: string; attachmentId: string },
    ): AttachmentRecord {
      requireAvailable();
      const missing = (): never => fail('attachment-not-found', '附件不存在或无权查看');
      if (input.scope === 'draft') assertDraftOwner(db, input.draftId, input.ownerKey);
      else if (input.scope === 'queue') {
        const owner = db
          .prepare("SELECT session_id FROM session_inputs WHERE input_id=? AND state<>'deleted'")
          .get(input.inputId);
        if (owner?.['session_id'] !== input.sessionId) missing();
      } else {
        const owner = db
          .prepare('SELECT session_id FROM messages WHERE message_id=?')
          .get(input.messageId);
        if (owner?.['session_id'] !== input.sessionId) missing();
      }
      const row = getRow(input.attachmentId);
      if (
        !row ||
        (input.scope === 'draft' && (row.state !== 'staged' || row.draftId !== input.draftId)) ||
        (input.scope === 'queue' && (row.state !== 'queued' || row.inputId !== input.inputId)) ||
        (input.scope === 'message' &&
          (row.state !== 'bound' ||
            row.messageId !== input.messageId ||
            row.sessionId !== input.sessionId))
      )
        missing();
      return row!;
    },
    getMessageAttachments(attachmentIds: string[]): AttachmentRecord[] {
      if (!available() || !attachmentIds.length) return [];
      return attachmentIds.flatMap((attachmentId) => {
        const row = getRow(attachmentId);
        return row ? [row] : [];
      });
    },
    listMessageAttachments(messageId: string): AttachmentRecord[] {
      return listAttachments(db, 'message_id', messageId);
    },
    /** 后台启动时草稿均已无主：清空草稿、暂存附件与撤销记录。 */
    resetAttachmentDrafts(): void {
      if (!available()) return;
      transact(() => {
        db.prepare('DELETE FROM attachment_drafts').run();
        db.prepare('DELETE FROM attachment_revoked_owners').run();
      });
    },
  };
}

export type AttachmentRepositories = ReturnType<typeof createAttachmentRepositories>;
