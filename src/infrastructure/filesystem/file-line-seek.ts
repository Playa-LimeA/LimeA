import type { FileHandle } from 'node:fs/promises';
import { FILE_LIMITS, FileBrowserError } from '../../shared/contracts/files.ts';

interface Checkpoint {
  line: number;
  byteOffset: number;
}
interface LineIndex {
  identity: string;
  points: Checkpoint[];
  totalLines?: number;
}
type SeekLimit = 'byte-budget' | 'scan-time-budget';
export type LineSeekResult =
  | { kind: 'found'; start: Checkpoint; target: Checkpoint; commit(): void }
  | { kind: 'eof'; totalLines: number; commit(): void }
  | { kind: 'limited'; reason: SeekLimit; commit(): void };

/** 只缓存已核对文件的行首字节偏移；句柄、权限与最终身份核对仍由调用方负责。 */
export function createFileLineIndex(now: () => number = () => performance.now()) {
  const files = new Map<string, LineIndex>();
  const bytes = () =>
    [...files].reduce(
      (sum, [key, index]) => sum + key.length * 2 + index.points.length * 64 + 128,
      0,
    );
  function trim() {
    while (files.size > FILE_LIMITS.seekIndexFiles || bytes() > FILE_LIMITS.seekIndexBytes)
      files.delete(files.keys().next().value!);
  }
  return {
    async seek(input: {
      handle: FileHandle;
      key: string;
      identity: string;
      size: number;
      bom: number;
      line: number;
      contextBefore: number;
      signal: AbortSignal;
    }): Promise<LineSeekResult> {
      const { handle, key, identity, size, bom, line: targetLine, signal } = input;
      signal.throwIfAborted();
      const previous = files.get(key);
      // 相同路径换了文件时立即丢弃旧偏移，不在新扫描失败后留下可疑缓存。
      if (previous && previous.identity !== identity) files.delete(key);
      const current = previous?.identity === identity ? previous : undefined;
      const points = current ? [...current.points] : [{ line: 1, byteOffset: bom }];
      const desired = Math.max(1, targetLine - input.contextBefore);
      let start = points[0]!;
      for (const point of points) {
        if (point.line > desired) break;
        start = point;
      }
      const commit =
        (totalLines: number | undefined = current?.totalLines) =>
        () => {
          files.delete(key);
          files.set(key, { identity, points, ...(totalLines === undefined ? {} : { totalLines }) });
          trim();
        };
      if (current?.totalLines !== undefined && targetLine > current.totalLines)
        return { kind: 'eof', totalLines: current.totalLines, commit: commit(current.totalLines) };
      let line = start.line;
      let offset = start.byteOffset;
      let scanned = 0;
      const began = now();
      const recent: Checkpoint[] = [start];
      const buffer = Buffer.alloc(65536);
      let lastPoint = points.at(-1)!;
      let endedWithLF = false;
      const found = (): LineSeekResult | undefined => {
        if (line !== targetLine || offset >= size) return;
        return {
          kind: 'found',
          start: recent[0]!,
          target: { line, byteOffset: offset },
          commit: commit(),
        };
      };
      const immediate = found();
      if (immediate) return immediate;
      while (offset < size) {
        signal.throwIfAborted();
        if (scanned >= FILE_LIMITS.seekScanBytes)
          return { kind: 'limited', reason: 'byte-budget', commit: commit() };
        if (now() - began >= FILE_LIMITS.seekExecutionMs)
          return { kind: 'limited', reason: 'scan-time-budget', commit: commit() };
        const { bytesRead } = await handle.read(
          buffer,
          0,
          Math.min(buffer.length, size - offset, FILE_LIMITS.seekScanBytes - scanned),
          offset,
        );
        signal.throwIfAborted();
        if (now() - began >= FILE_LIMITS.seekExecutionMs)
          return { kind: 'limited', reason: 'scan-time-budget', commit: commit() };
        if (!bytesRead) throw new FileBrowserError('version-changed');
        scanned += bytesRead;
        let at = 0;
        while (at < bytesRead) {
          const lf = buffer.indexOf(10, at);
          if (lf < 0 || lf >= bytesRead) break;
          line++;
          const nextOffset = offset + lf + 1;
          endedWithLF = nextOffset === size;
          const point = { line, byteOffset: nextOffset };
          recent.push(point);
          while (recent.length > input.contextBefore + 1) recent.shift();
          if (
            nextOffset < size &&
            (line - lastPoint.line >= 256 || nextOffset - lastPoint.byteOffset >= 256 * 1024)
          ) {
            // 重扫较早位置时不覆盖后面的已知检查点。
            if (line > lastPoint.line) {
              points.push(point);
              lastPoint = point;
            }
          }
          if (line === targetLine && nextOffset < size)
            return { kind: 'found', start: recent[0]!, target: point, commit: commit() };
          at = lf + 1;
        }
        offset += bytesRead;
        if (offset === size && buffer[bytesRead - 1] !== 10) endedWithLF = false;
      }
      const totalLines = size === bom ? 0 : endedWithLF ? line - 1 : line;
      return { kind: 'eof', totalLines, commit: commit(totalLines) };
    },
    diagnostics() {
      return { seekIndexFiles: files.size, seekIndexBytes: bytes() };
    },
    clear() {
      files.clear();
    },
  };
}
export type FileLineIndex = ReturnType<typeof createFileLineIndex>;

/** 后台最多两次执行，每视图一次；等待与执行分别计时。 */
export function createFileSeekQueue() {
  const active = new Set<string>();
  const waiting = new Map<string, { start(): void; cancel(): void }>();
  const pump = () => {
    for (const [owner, entry] of waiting) {
      if (active.size >= 2) break;
      if (!active.has(owner)) entry.start();
    }
  };
  return {
    acquire(owner: string, signal: AbortSignal): Promise<(() => void) | 'queue-timeout'> {
      signal.throwIfAborted();
      // 最新等待项替代旧项；在途项由服务的 AbortController 取消且等清理后释放。
      waiting.get(owner)?.cancel();
      return new Promise((resolve, reject) => {
        let settled = false;
        const clean = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          if (waiting.get(owner) === entry) waiting.delete(owner);
        };
        const cancel = () => {
          if (settled) return;
          settled = true;
          clean();
          reject(signal.aborted ? signal.reason : new FileBrowserError('cancelled'));
        };
        const entry = {
          cancel,
          start() {
            if (settled) return;
            settled = true;
            clean();
            active.add(owner);
            let released = false;
            resolve(() => {
              if (released) return;
              released = true;
              active.delete(owner);
              pump();
            });
          },
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          clean();
          resolve('queue-timeout');
        }, FILE_LIMITS.seekQueueMs);
        signal.addEventListener('abort', cancel, { once: true });
        waiting.set(owner, entry);
        pump();
      });
    },
    diagnostics() {
      return { activeSeeks: active.size, queuedSeeks: waiting.size };
    },
  };
}
