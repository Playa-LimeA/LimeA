import { open, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { FileReadError, type FileReader } from '../../harness/ports/file-reader.ts';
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
/** 分块读取，不整文件载入；跳过的内容同样计入扫描预算。 */
export function createFileReader(): FileReader {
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
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        const path = await resolveWorkspaceFile(scope.workspaceRoot, input.file_path, scope);
        if (!(await stat(path)).isFile()) throw new FileReadError('read-not-regular-file');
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
        handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        const before = await handle.stat();
        if (!before.isFile()) throw new FileReadError('read-not-regular-file');
        // 打开后再核对链接及文件身份，避免常见的路径替换竞态。
        if ((await resolveWorkspaceFile(scope.workspaceRoot, input.file_path, scope)) !== path)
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
        const actualPath = await resolveWorkspaceFile(scope.workspaceRoot, input.file_path, scope);
        const current = await stat(actualPath);
        if (
          actualPath !== path ||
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
        const verifiedPath = await resolveWorkspaceFile(
          scope.workspaceRoot,
          input.file_path,
          scope,
        );
        const verifiedCurrent = await stat(verifiedPath);
        if (
          verifiedPath !== path ||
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
