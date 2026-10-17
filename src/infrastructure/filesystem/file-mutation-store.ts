import { constants } from 'node:fs';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type {
  FileMutationStore,
  FileReadScope,
  FileSnapshot,
} from '../../harness/ports/file-reader.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FILE_MUTATION_MAX_BYTES } from '../../shared/contracts/tools/file-mutation.ts';
import { READ_MAX_SCAN_BYTES, READ_TIMEOUT_MS } from '../../shared/contracts/tools/read.ts';
import { resolveWorkspaceTarget } from './workspace-path.ts';

function check(signal: AbortSignal, timeout: AbortSignal): void {
  if (signal.aborted || timeout.aborted)
    throw new FileReadError(signal.aborted ? 'file-write-cancelled' : 'file-write-timeout');
}

function mapError(error: unknown): never {
  if (error instanceof FileReadError) throw error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  throw new FileReadError(
    code === 'EACCES' || code === 'EPERM'
      ? 'read-permission-denied'
      : code === 'ENOENT'
        ? 'file-parent-missing'
        : code === 'EEXIST'
          ? 'file-write-conflict'
          : 'file-write-io-failed',
  );
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Read uses the same full-file digest to let writes detect stale snapshots. */
export function createFileMutationStore(): FileMutationStore {
  const read = async (path: string, scope: FileReadScope): Promise<FileSnapshot | null> => {
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    const target = await resolveWorkspaceTarget(scope.workspaceRoot, path, scope);
    if (!target.exists) return null;
    const handle = await open(target.path, constants.O_RDONLY | constants.O_NONBLOCK).catch(
      mapError,
    );
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw new FileReadError('file-target-invalid');
      if (before.size > READ_MAX_SCAN_BYTES)
        throw new FileReadError('file-read-version-unavailable');
      const bytes = Buffer.alloc(before.size);
      let position = 0;
      while (position < bytes.length) {
        check(scope.signal, timeout);
        const { bytesRead } = await handle.read(
          bytes,
          position,
          Math.min(64 * 1024, bytes.length - position),
          position,
        );
        if (bytesRead === 0) throw new FileReadError('read-file-changed');
        position += bytesRead;
      }
      check(scope.signal, timeout);
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw new FileReadError('file-unsupported-encoding');
      }
      if (content.includes('\0')) throw new FileReadError('read-binary-file');
      const after = await handle.stat();
      const verified = await resolveWorkspaceTarget(scope.workspaceRoot, target.path, scope);
      if (
        !verified.exists ||
        verified.path !== target.path ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ino !== before.ino ||
        after.dev !== before.dev
      )
        throw new FileReadError('read-file-changed');
      return {
        filePath: target.path,
        content,
        revision: digest(bytes),
        sizeBytes: bytes.byteLength,
      };
    } catch (error) {
      return mapError(error);
    } finally {
      await handle.close();
    }
  };

  return {
    read,
    async write(input, scope) {
      const bytes = Buffer.from(input.content, 'utf8');
      if (bytes.byteLength > FILE_MUTATION_MAX_BYTES)
        throw new FileReadError('file-write-too-large');
      const target = await resolveWorkspaceTarget(scope.workspaceRoot, input.path, scope);
      const current = target.exists ? await read(target.path, scope) : null;
      if (input.expectedRevision === null) {
        if (current) throw new FileReadError('file-write-conflict');
      } else if (!current || current.revision !== input.expectedRevision) {
        throw new FileReadError('file-read-stale');
      }
      if (scope.signal.aborted) throw new FileReadError('file-write-cancelled');

      const mode = current ? (await lstat(target.path)).mode & 0o777 : 0o666;
      const temporary = join(
        dirname(target.path),
        `.${basename(target.path)}.limea-${randomUUID()}.tmp`,
      );
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(
          temporary,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
          mode,
        ).catch(mapError);
        await handle.chmod(mode);
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.close();
        handle = undefined;
        if (scope.signal.aborted) throw new FileReadError('file-write-cancelled');

        if (input.expectedRevision === null) {
          await link(temporary, target.path).catch(mapError);
          await unlink(temporary);
        } else {
          const latest = await read(target.path, scope);
          if (!latest || latest.revision !== input.expectedRevision)
            throw new FileReadError('file-write-conflict');
          await rename(temporary, target.path).catch(mapError);
        }
        return { filePath: target.path, bytesWritten: bytes.byteLength };
      } catch (error) {
        return mapError(error);
      } finally {
        await handle?.close().catch(() => undefined);
        await unlink(temporary).catch(() => undefined);
      }
    },
  };
}
