import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { KnowledgeStore } from '../../../application/ports/knowledge-store.ts';
import type { KnowledgeBase, KnowledgePageResult } from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';

export type SyncKnowledgeStore = {
  [K in keyof KnowledgeStore]: (
    ...args: Parameters<KnowledgeStore[K]>
  ) => Awaited<ReturnType<KnowledgeStore[K]>>;
};
export type Transact = <T>(action: () => T) => T;

export const hash = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
export const json = (value: unknown) => {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) fail('knowledge-limit', '知识记录超过保存上限');
  return text;
};
export const identifier = (value: string) => {
  if (typeof value !== 'string' || !value.length || value.length > 192)
    fail('knowledge-input', '知识标识无效');
  return value;
};
export const limit = (value = 50) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100)
    fail('knowledge-limit', '分页条数须为1至100');
  return value;
};
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Table and column names are fixed by repository callers. Values are always bound.
export const readRecord = <T>(
  db: DatabaseSync,
  table: string,
  column: string,
  value: string,
): T | null => {
  identifier(value);
  const row = db.prepare(`SELECT payload FROM ${table} WHERE ${column}=?`).get(value);
  return row ? (JSON.parse(String(row.payload)) as T) : null;
};
export const hasImmutableRecord = <T>(
  db: DatabaseSync,
  table: string,
  column: string,
  value: string,
  record: T,
): boolean => {
  const prior = readRecord<T>(db, table, column, value);
  if (!prior) return false;
  if (!same(prior, record)) fail('knowledge-immutable', '已保存记录不能改写');
  return true;
};
export const requireBase = (db: DatabaseSync, baseId: string, write = false): KnowledgeBase => {
  const b = readRecord<KnowledgeBase>(db, 'knowledge_bases', 'base_id', baseId);
  if (!b || b.status === 'deleting' || (write && b.status !== 'active'))
    fail('knowledge-base-unavailable', '知识库不可用');
  return b;
};
export const pageRecords = <T>(
  db: DatabaseSync,
  table: string,
  idColumn: string,
  where: string,
  args: SQLInputValue[],
  cursor: string | undefined,
  size: number | undefined,
): KnowledgePageResult<T> => {
  const n = limit(size);
  if (cursor !== undefined) identifier(cursor);
  const rows = db
    .prepare(
      `SELECT ${idColumn} id,payload FROM ${table} WHERE ${where} AND ${idColumn}>? ORDER BY ${idColumn} LIMIT ?`,
    )
    .all(...args, cursor ?? '', n + 1);
  const items = rows.slice(0, n).map((r) => JSON.parse(String(r.payload)) as T);
  return { items, nextCursor: rows.length > n ? String(rows[n - 1]!.id) : null };
};
