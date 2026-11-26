import { open, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import {
  FileReadError,
  type FileReader,
  type FileReadScope,
} from '../../harness/ports/file-reader.ts';
import {
  READ_DEFAULT_LINES,
  READ_MAX_RESULT_BYTES,
  READ_MAX_SCAN_BYTES,
  READ_TIMEOUT_MS,
  readInputSchema,
  readResultSchema,
} from '../../shared/contracts/tools/read.ts';
import { resolveWorkspaceFile } from './workspace-path.ts';

function fileError(error: unknown): never {
  if (error instanceof FileReadError) throw error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  throw new FileReadError(
    code === 'ENOENT'
      ? 'read-file-missing'
      : code === 'EACCES' || code === 'EPERM'
        ? 'read-permission-denied'
        : 'read-io-failed',
  );
}
export type TextFileStat = Pick<Stats, 'size' | 'mtimeMs' | 'isFile'> & {
  ino: number | bigint;
  dev: number | bigint;
};

export interface TextFileSource {
  path: string;
  stat(): Promise<TextFileStat>;
  currentStat(): Promise<TextFileStat>;
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

type OpenTextFile = (
  path: string,
  scope: FileReadScope,
  beforeOpen: (path: string) => void,
) => Promise<TextFileSource>;

const openWorkspaceTextFile: OpenTextFile = async (input, scope, beforeOpen) => {
  const path = await resolveWorkspaceFile(scope.workspaceRoot, input, scope);
  if (!(await stat(path)).isFile()) throw new FileReadError('read-not-regular-file');
  beforeOpen(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  return {
    path,
    stat: () => handle.stat(),
    async currentStat() {
      const current = await resolveWorkspaceFile(scope.workspaceRoot, input, scope);
      if (current !== path) throw new FileReadError('read-file-changed');
      return stat(current);
    },
    read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
    close: () => handle.close(),
  };
};

/** 分块读取，不整文件载入；跳过的内容同样计入扫描预算。 */
export function createFileReader(openFile: OpenTextFile = openWorkspaceTextFile): FileReader {
  return {
    async read(value, scope) {
      const input = readInputSchema.parse(value);
      const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
      const signal = AbortSignal.any([scope.signal, timeout]);
      const check = () => {
        if (signal.aborted)
          throw new FileReadError(scope.signal.aborted ? 'read-cancelled' : 'read-timeout');
      };
      check();
      let handle: TextFileSource | undefined;
      try {
        handle = await openFile(input.file_path, scope, (path) => {
          if (
            [
              '.pdf',
              '.png',
              '.jpg',
              '.jpeg',
              '.gif',
              '.webp',
              '.mp4',
              '.mov',
              '.webm',
              '.mp3',
              '.wav',
              '.zip',
              '.exe',
              '.dll',
            ].includes(extname(path).toLowerCase())
          )
            throw new FileReadError('read-binary-file');
          check();
        });
        const { path } = handle;
        const before = await handle.stat();
        if (!before.isFile()) throw new FileReadError('read-not-regular-file');
        const opened = await handle.currentStat();
        if (opened.ino !== before.ino || opened.dev !== before.dev)
          throw new FileReadError('read-file-changed');
        const target = input.offset ?? 1;
        const limit = input.limit ?? READ_DEFAULT_LINES;
        const decoder = new TextDecoder('utf-8', { fatal: true });
        const buffer = Buffer.alloc(16_384);
        let scanned = 0,
          lineNumber = 1,
          line = '',
          lineBytes = 0,
          content = '',
          outputBytes = 0,
          count = 0,
          eof = false;
        let reason: 'lines' | 'bytes' | null = null;
        let nextOffset: number | null = null;
        let partialView = false;
        const emit = (text: string): boolean => {
          if (lineNumber++ < target) return true;
          const prefix = `${lineNumber - 1}\t`;
          const separator = count ? '\n' : '';
          const rendered = separator + prefix + text.replace(/\r$/, '');
          const renderedBytes = Buffer.byteLength(rendered, 'utf8');
          if (outputBytes + renderedBytes > READ_MAX_RESULT_BYTES) {
            if (!count) throw new FileReadError('read-line-too-large');
            reason = 'bytes';
            partialView = true;
            nextOffset = lineNumber - 1;
            return false;
          }
          content += rendered;
          outputBytes += renderedBytes;
          count++;
          return true;
        };
        let stopped = false;
        while (!stopped) {
          check();
          if (scanned >= READ_MAX_SCAN_BYTES && scanned < before.size)
            throw new FileReadError('read-scan-limit');
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(buffer.length, READ_MAX_SCAN_BYTES - scanned),
            scanned,
          );
          check();
          scanned += bytesRead;
          let text: string;
          try {
            text = decoder.decode(buffer.subarray(0, bytesRead), { stream: bytesRead !== 0 });
          } catch {
            throw new FileReadError('read-unsupported-encoding');
          }
          if (text.includes('\0')) throw new FileReadError('read-binary-file');
          for (const character of text) {
            if (count >= limit) {
              reason = 'lines';
              nextOffset = lineNumber;
              stopped = true;
              break;
            }
            if (character === '\n') {
              if (!emit(line)) {
                stopped = true;
                break;
              }
              line = '';
              lineBytes = 0;
            } else {
              if (lineNumber >= target) {
                line += character;
                lineBytes += Buffer.byteLength(character, 'utf8');
                if (lineBytes > READ_MAX_RESULT_BYTES)
                  throw new FileReadError('read-line-too-large');
              }
            }
          }
          if (bytesRead === 0 && !stopped) {
            eof = !line.length || emit(line);
            break;
          }
        }
        const after = await handle.stat();
        const current = await handle.currentStat();
        if (
          current.ino !== before.ino ||
          current.dev !== before.dev ||
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ino !== after.ino
        )
          throw new FileReadError('read-file-changed');
        let revision: string | undefined;
        if (before.size <= READ_MAX_SCAN_BYTES) {
          const hash = createHash('sha256');
          const hashBuffer = Buffer.alloc(64 * 1024);
          let position = 0;
          while (position < before.size) {
            check();
            const { bytesRead } = await handle.read(
              hashBuffer,
              0,
              Math.min(hashBuffer.length, before.size - position),
              position,
            );
            if (bytesRead === 0) throw new FileReadError('read-file-changed');
            hash.update(hashBuffer.subarray(0, bytesRead));
            position += bytesRead;
          }
          revision = hash.digest('hex');
        }
        const verifiedAfter = await handle.stat();
        const verifiedCurrent = await handle.currentStat();
        if (
          verifiedCurrent.ino !== before.ino ||
          verifiedCurrent.dev !== before.dev ||
          verifiedAfter.size !== before.size ||
          verifiedAfter.mtimeMs !== before.mtimeMs
        )
          throw new FileReadError('read-file-changed');
        check();
        return readResultSchema.parse({
          type: 'text',
          filePath: path,
          content,
          startLine: target,
          endLine: count ? target + count - 1 : target - 1,
          nextOffset: eof ? null : nextOffset,
          truncated: !eof,
          truncationReason: eof ? null : reason,
          isPartialView: partialView,
          sizeBytes: before.size,
          mtimeMs: before.mtimeMs,
          ...(revision ? { revision } : {}),
        });
      } catch (error) {
        check();
        return fileError(error);
      } finally {
        await handle?.close();
      }
    },
  };
}
