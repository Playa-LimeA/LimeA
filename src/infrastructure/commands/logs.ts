import { mkdir, open, realpath, unlink } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { CommandLogs } from '../../application/ports/command-logs.ts';
import {
  CommandError,
  COMMAND_LOG_MAX_BYTES,
  COMMAND_PAGE_BYTES,
  COMMAND_TAIL_BYTES,
  type CommandRecord,
} from '../../shared/contracts/commands.ts';

// 原始字节日志：两个消费循环共用同步预留额度，写入等待形成背压。
export function createCommandLogs(root: string): CommandLogs {
  const readers = new Map<string, number>();
  const cleaning = new Set<string>();
  const identity = (value: { dev: number; ino: number; birthtimeMs: number }) =>
    `${value.dev}:${value.ino}:${value.birthtimeMs}`;
  const paths = (executionId: string) => {
    if (!/^[a-zA-Z0-9_-]{1,192}$/.test(executionId)) throw new CommandError('INVALID_EXECUTION_ID');
    return {
      stdoutPath: join(root, executionId, 'stdout.log'),
      stderrPath: join(root, executionId, 'stderr.log'),
      logVersion: randomUUID(),
    };
  };
  const owned = async (path: string) => {
    const canonical = await realpath(path);
    const base = await realpath(root);
    const child = relative(base, canonical);
    if (
      child === '' ||
      isAbsolute(child) ||
      child === '..' ||
      child.startsWith('..\\') ||
      child.startsWith('../')
    )
      throw new CommandError('LOG_PATH_DENIED');
    return canonical;
  };
  async function page(
    record: CommandRecord,
    stream: 'stdout' | 'stderr',
    cursor: 0 | string | undefined,
    maxBytes = COMMAND_PAGE_BYTES,
  ) {
    if (record.logsClearedAt) throw new CommandError('LOG_EXPIRED', '日志已按保留策略清理');
    if (cleaning.has(record.executionId)) throw new CommandError('LOG_CLEANING', '日志正在清理');
    readers.set(record.executionId, (readers.get(record.executionId) ?? 0) + 1);
    try {
      const path = await owned(stream === 'stdout' ? record.stdoutPath : record.stderrPath);
      const handle = await open(path, 'r');
      try {
        const stat = await handle.stat();
        const expected = stream === 'stdout' ? record.stdoutIdentity : record.stderrIdentity;
        if (expected && identity(stat) !== expected)
          throw new CommandError('LOG_IDENTITY_CHANGED', '日志文件身份已变化，旧游标不可使用');
        const size = Math.min(
          stat.size,
          stream === 'stdout' ? record.stdoutSaved : record.stderrSaved,
        );
        let offset = Math.max(0, size - maxBytes);
        if (cursor === 0) offset = 0;
        else if (cursor !== undefined) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
          } catch {
            throw new CommandError('INVALID_CURSOR');
          }
          const value = parsed as { v?: unknown; e?: unknown; s?: unknown; n?: unknown };
          if (
            value.v !== record.logVersion ||
            value.e !== record.executionId ||
            value.s !== stream ||
            !Number.isSafeInteger(value.n) ||
            Number(value.n) < 0 ||
            Number(value.n) > size
          )
            throw new CommandError('STALE_CURSOR', '日志游标不属于当前日志版本或流');
          offset = Number(value.n);
        }
        const buffer = Buffer.alloc(
          Math.min(COMMAND_PAGE_BYTES, Math.max(1, maxBytes), size - offset),
        );
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        // 页边缘不输出半个 UTF-8 字符；从头请求可完整重建 UTF-8 正文。
        let start = 0,
          end = bytesRead;
        if (cursor === undefined) while (start < end && (buffer[start]! & 0xc0) === 0x80) start++;
        if (end > start) {
          let last = end - 1;
          while (last >= start && (buffer[last]! & 0xc0) === 0x80) last--;
          const first = buffer[last] ?? 0;
          const need =
            first >= 0xf0 && first <= 0xf4
              ? 4
              : first >= 0xe0 && first <= 0xef
                ? 3
                : first >= 0xc2 && first <= 0xdf
                  ? 2
                  : 1;
          const growing = ['prepared', 'running', 'stopping', 'unknown'].includes(record.status);
          // 已结束日志的残缺编码按替换字符展示，避免永远无法推进游标。
          if (last + need > end && (offset + end < size || growing)) end = last;
        }
        // 非 UTF-8 输出保留原始字节；解码替换只影响视图，不改变游标。
        if (end === 0 && bytesRead > 0)
          throw new CommandError(
            'OUTPUT_PAGE_TOO_SMALL',
            '字节页不足以容纳下一个完整字符，请使用至少 4 字节',
          );
        const next = offset + end;
        return {
          text: buffer.subarray(start, end).toString('utf8'),
          startByte: offset + start,
          endByte: next,
          more: next < size,
          nextCursor: Buffer.from(
            JSON.stringify({ v: record.logVersion, e: record.executionId, s: stream, n: next }),
          ).toString('base64url'),
        };
      } finally {
        await handle.close();
      }
    } finally {
      const remaining = (readers.get(record.executionId) ?? 1) - 1;
      if (remaining) readers.set(record.executionId, remaining);
      else readers.delete(record.executionId);
    }
  }
  return {
    paths,
    page,
    async create(record: CommandRecord) {
      await mkdir(join(root, record.executionId), { recursive: true, mode: 0o700 });
      const stdout = await open(record.stdoutPath, 'wx', 0o600);
      let stderr;
      try {
        stderr = await open(record.stderrPath, 'wx', 0o600);
      } catch (error) {
        await stdout.close();
        throw error;
      }
      let reserved = 0,
        closed = false;
      const counts = {
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutSaved: 0,
        stderrSaved: 0,
        captureTruncated: false,
      };
      const tails = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      return {
        counts,
        tails,
        identities: {
          stdoutIdentity: identity(await stdout.stat()),
          stderrIdentity: identity(await stderr.stat()),
        },
        async capture(stream: 'stdout' | 'stderr', source: Readable, onLimit: () => void) {
          for await (const value of source) {
            const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
            counts[stream === 'stdout' ? 'stdoutBytes' : 'stderrBytes'] += data.length;
            tails[stream] = Buffer.concat([tails[stream], data]).subarray(-COMMAND_TAIL_BYTES);
            const available = Math.max(0, COMMAND_LOG_MAX_BYTES - reserved);
            const length = Math.min(data.length, available);
            reserved += length;
            if (length) {
              const handle = stream === 'stdout' ? stdout : stderr;
              let written = 0;
              while (written < length) {
                const next = await handle.write(data, written, length - written);
                if (next.bytesWritten === 0) throw new CommandError('LOG_WRITE_FAILED');
                written += next.bytesWritten;
              }
              counts[stream === 'stdout' ? 'stdoutSaved' : 'stderrSaved'] += length;
            }
            if (length < data.length) counts.captureTruncated = true;
            if (length < data.length || reserved >= COMMAND_LOG_MAX_BYTES) {
              onLimit();
            }
          }
        },
        async close() {
          if (closed) return;
          closed = true;
          try {
            await Promise.all([stdout.sync(), stderr.sync()]);
          } finally {
            await Promise.all([stdout.close(), stderr.close()]);
          }
        },
      };
    },
    async remove(record: CommandRecord) {
      if (readers.has(record.executionId) || cleaning.has(record.executionId)) return false;
      cleaning.add(record.executionId);
      try {
        for (const path of [record.stdoutPath, record.stderrPath]) {
          try {
            await unlink(await owned(path));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
        return true;
      } finally {
        cleaning.delete(record.executionId);
      }
    },
  };
}
export type { CommandLogs };
