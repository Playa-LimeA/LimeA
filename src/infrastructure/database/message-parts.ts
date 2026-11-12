import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import {
  MAX_MESSAGE_OUTPUT_BYTES,
  MAX_MESSAGE_PARTS,
  MAX_MESSAGE_PART_ID_LENGTH,
} from '../../shared/contracts/message-limits.ts';
import { nativeSearchPartSchema } from '../../shared/contracts/tools/web-search.ts';
import { fail } from './errors.ts';

import { readToolExecution, toolView } from './tool-record.ts';
import { toolInputMaxBytes } from '../../shared/contracts/tools/file-mutation.ts';

const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const messagePartsSchema = z
  .array(
    z
      .object({
        partId: z.string().min(1).max(MAX_MESSAGE_PART_ID_LENGTH),
        kind: z.enum(['text', 'reasoning', 'tool', 'search']),
        tool: z
          .custom<ChatMessagePart['tool']>(
            (value) =>
              value === undefined ||
              (typeof value === 'object' &&
                value !== null &&
                'executionId' in value &&
                typeof value.executionId === 'string'),
          )
          .optional(),
        ordinal: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        text: z.string(),
        state: z.enum(['streaming', 'complete', 'cancelled', 'failed', 'truncated', 'interrupted']),
        startedAt: timestamp,
        endedAt: timestamp.nullable(),
        attemptId: z.string().min(1).max(128).optional(),
        recoveryExcluded: z.literal(true).optional(),
      })
      .strict(),
  )
  .max(MAX_MESSAGE_PARTS)
  .superRefine((parts, context) => {
    let bytes = 0;
    const identifiers = new Set<string>();
    for (const [index, part] of parts.entries()) {
      if (part.kind === 'search') {
        try {
          nativeSearchPartSchema.parse(JSON.parse(part.text));
          if (part.state !== 'complete') throw new Error('invalid-native-search-state');
        } catch {
          context.addIssue({ code: 'custom', message: '原生搜索观察无效' });
        }
      }
      if (part.kind !== 'tool') bytes += Buffer.byteLength(part.text, 'utf8');
      else if (
        !part.tool ||
        Buffer.byteLength(part.text, 'utf8') > toolInputMaxBytes(part.tool.name)
      )
        context.addIssue({ code: 'custom', message: '工具标识或参数容量无效' });
      if (part.kind !== 'tool' && part.tool)
        context.addIssue({ code: 'custom', message: '正文不能引用工具' });
      if (
        part.recoveryExcluded &&
        (!part.attemptId || part.kind !== 'reasoning' || part.state === 'streaming')
      )
        context.addIssue({ code: 'custom', message: '只能隔离已结束且有尝试归属的思考' });
      if (part.ordinal !== index || identifiers.has(part.partId))
        context.addIssue({ code: 'custom', message: '分块标识必须唯一，顺序必须从零连续' });
      identifiers.add(part.partId);
      if (
        (part.state === 'streaming') !== (part.endedAt === null) ||
        (part.endedAt !== null && part.endedAt < part.startedAt)
      )
        context.addIssue({ code: 'custom', message: '分块终态与结束时间不一致' });
      if (
        part.state === 'streaming' &&
        part.kind !== 'tool' &&
        part.kind !== 'search' &&
        parts.slice(index + 1).some((value) => value.kind !== 'tool' && value.kind !== 'search')
      )
        context.addIssue({ code: 'custom', message: '接收中的分块必须位于消息末尾' });
    }
    if (bytes > MAX_MESSAGE_OUTPUT_BYTES)
      context.addIssue({ code: 'custom', message: '正文与可见推理合计超过 1 MiB' });
  });

/** 分支复制的消息沿用最初消息的工具执行记录；映射表在旧库中不存在时视为无继承。 */
function inheritedFrom(db: DatabaseSync, messageId: string, sourceMessageId: string): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_branch_messages'").get())
    return false;
  return Boolean(
    db
      .prepare(
        'SELECT 1 FROM conversation_branch_messages WHERE message_id=? AND source_message_id=?',
      )
      .get(messageId, sourceMessageId),
  );
}

export function readMessageParts(db: DatabaseSync, messageId: string): ChatMessagePart[] {
  const hasAttemptColumn = db
    .prepare('PRAGMA table_info(message_parts)')
    .all()
    .some((column) => column['name'] === 'attempt_id');
  const hasToolColumn = db
    .prepare('PRAGMA table_info(message_parts)')
    .all()
    .some((column) => column['name'] === 'tool_execution_id');
  const rows = db
    .prepare(
      `SELECT part_id AS partId, kind, ordinal, content AS text, state, started_at AS startedAt, ended_at AS endedAt, ${hasToolColumn ? 'tool_execution_id' : 'NULL'} AS executionId, ${hasAttemptColumn ? 'attempt_id' : 'NULL'} AS attemptId FROM message_parts WHERE message_id = ? ORDER BY ordinal`,
    )
    .all(messageId) as unknown as ChatMessagePart[];
  return rows.map((row) => {
    const { executionId, attemptId, ...stored } = row as ChatMessagePart & {
      executionId: string | null;
    };
    const part: ChatMessagePart = {
      ...stored,
      ...(attemptId ? { attemptId } : {}),
      ...(attemptId &&
      db
        .prepare('SELECT 1 FROM model_attempt_recoveries WHERE attempt_id=? AND message_id=?')
        .get(attemptId, messageId)
        ? { recoveryExcluded: true as const }
        : {}),
    };
    if (!executionId) return part;
    const record = readToolExecution(db, executionId);
    if (
      !record ||
      (record.messageId !== messageId && !inheritedFrom(db, messageId, record.messageId))
    )
      fail('tool-identity-conflict', '工具分块关联无效');
    return { ...part, tool: toolView(record, part.text) };
  });
}

export function sameMessageParts(left: ChatMessagePart[], right: ChatMessagePart[]): boolean {
  return (
    left.length === right.length &&
    left.every((part, index) => {
      const other = right[index]!;
      return (
        part.partId === other.partId &&
        part.kind === other.kind &&
        part.tool?.executionId === other.tool?.executionId &&
        part.ordinal === other.ordinal &&
        part.text === other.text &&
        part.state === other.state &&
        part.startedAt === other.startedAt &&
        part.endedAt === other.endedAt &&
        part.attemptId === other.attemptId &&
        part.recoveryExcluded === other.recoveryExcluded
      );
    })
  );
}

/** 唯一内容写入口；调用方事务同时包含分块、正文投影和业务状态。 */
export function writeMessageParts(
  db: DatabaseSync,
  messageId: string,
  revision: number,
  parts: ChatMessagePart[],
  options: { initialize?: boolean; legacyTextReplacement?: boolean } = {},
): void {
  if (!db.isTransaction) fail('output-transaction-required', '分块写入必须持有事务');
  messagePartsSchema.parse(parts);
  const previous = db.prepare('SELECT revision FROM messages WHERE message_id = ?').get(messageId)!;
  const prior = readMessageParts(db, messageId);
  const same = sameMessageParts(prior, parts);
  if (
    revision < Number(previous['revision']) ||
    (!options.initialize && revision === Number(previous['revision']) && !same)
  )
    fail('output-revision-conflict', '输出版本过期或重复版本分块不一致');
  if (!options.initialize && revision === Number(previous['revision'])) return;
  if (parts.length < prior.length) fail('output-parts-conflict', '已保存的分块不能删除');
  for (const [index, before] of prior.entries()) {
    const after = parts[index]!;
    if (
      before.partId !== after.partId ||
      before.ordinal !== after.ordinal ||
      before.kind !== after.kind ||
      before.tool?.executionId !== after.tool?.executionId ||
      before.startedAt !== after.startedAt ||
      before.attemptId !== after.attemptId
    )
      fail('output-parts-conflict', '已保存的分块身份与顺序不能改写');
    if (before.state !== 'streaming') {
      if (!sameMessageParts([before], [after]))
        fail('output-part-finished', '已结束的分块不能改写终态或内容');
    } else if (!options.legacyTextReplacement && !after.text.startsWith(before.text)) {
      fail('output-parts-conflict', '接收中的分块内容只能追加');
    }
  }
  const hasToolColumn = db
    .prepare('PRAGMA table_info(message_parts)')
    .all()
    .some((column) => column['name'] === 'tool_execution_id');
  const hasAttemptColumn = db
    .prepare('PRAGMA table_info(message_parts)')
    .all()
    .some((column) => column['name'] === 'attempt_id');
  const insert = db.prepare(
    `INSERT INTO message_parts(message_id, part_id, ordinal, kind, content, state, started_at, ended_at${hasToolColumn ? ', tool_execution_id' : ''}${hasAttemptColumn ? ', attempt_id' : ''}) VALUES (?, ?, ?, ?, ?, ?, ?, ?${hasToolColumn ? ', ?' : ''}${hasAttemptColumn ? ', ?' : ''}) ON CONFLICT (message_id, part_id) DO UPDATE SET content = excluded.content, state = excluded.state, ended_at = excluded.ended_at`,
  );
  for (const part of parts) {
    if (part.attemptId) {
      if (
        !hasAttemptColumn ||
        !db
          .prepare(
            'SELECT 1 FROM model_attempts a JOIN runs r ON r.run_id=a.run_id WHERE a.attempt_id=? AND r.output_message_id=?',
          )
          .get(part.attemptId, messageId)
      )
        fail('attempt-conflict', '尝试不属于此消息');
      const recovered = Boolean(
        db
          .prepare('SELECT 1 FROM model_attempt_recoveries WHERE attempt_id=? AND message_id=?')
          .get(part.attemptId, messageId),
      );
      if (
        recovered !== Boolean(part.recoveryExcluded) ||
        (recovered && !prior.some((value) => value.partId === part.partId))
      )
        fail('attempt-conflict', '恢复标记必须来自已保存的恢复记录');
    } else if (part.recoveryExcluded) fail('attempt-conflict', '恢复分块缺少尝试归属');
    if (part.tool) {
      const record = readToolExecution(db, part.tool.executionId);
      if (
        !record ||
        record.messageId !== messageId ||
        db
          .prepare('SELECT part_id AS partId FROM tool_executions WHERE execution_id = ?')
          .get(part.tool.executionId)?.['partId'] !== part.partId
      )
        fail('tool-identity-conflict', '工具不属于此消息分块');
    }
    insert.run(
      messageId,
      part.partId,
      part.ordinal,
      part.kind,
      part.text,
      part.state,
      part.startedAt,
      part.endedAt,
      ...(hasToolColumn ? [part.tool?.executionId ?? null] : []),
      ...(hasAttemptColumn ? [part.attemptId ?? null] : []),
    );
  }
  const body = parts
    .filter((part) => part.kind === 'text')
    .map((part) => part.text)
    .join('');
  db.prepare(
    'UPDATE messages SET content = ?, revision = ?, updated_at = ? WHERE message_id = ?',
  ).run(body, revision, Date.now(), messageId);
}
