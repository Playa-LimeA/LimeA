import { constants } from 'node:fs';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type {
  FileMutationStore,
  FileReadScope,
  FileSnapshot,
  FileTarget,
} from '../../harness/ports/file-reader.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FILE_MUTATION_MAX_BYTES } from '../../shared/contracts/tools/file-mutation.ts';
import { READ_MAX_SCAN_BYTES, READ_TIMEOUT_MS } from '../../shared/contracts/tools/read.ts';
import { pathsMatch } from '../../application/files/workspace-rules.ts';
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

function mapDeleteError(error: unknown): never {
  if (error instanceof FileReadError) throw error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  throw new FileReadError(
    code === 'ENOENT'
      ? 'file_missing'
      : code === 'EPERM' || code === 'EACCES'
        ? 'file-delete-busy'
        : 'file-delete-io-failed',
  );
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function isFileMutationTemporaryName(name: string): boolean {
  return /^\.limea-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/.test(
    name,
  );
}

async function commitFileBytes(
  path: string,
  bytes: Uint8Array,
  mode: number,
  signal: AbortSignal,
  commit: (temporary: string) => Promise<void>,
  cleanup: (path: string) => Promise<void> = unlink,
): Promise<void> {
  const temporary = join(dirname(path), `.limea-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let created = false;
  try {
    if (signal.aborted) throw new FileReadError('file-write-cancelled');
    handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
    created = true;
    await handle.chmod(mode);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (signal.aborted) throw new FileReadError('file-write-cancelled');
    await commit(temporary);
  } catch (error) {
    mapError(error);
  } finally {
    await handle?.close().catch(() => undefined);
    if (created) await cleanup(temporary).catch(() => undefined);
  }
}

export async function createNewFileBytes(
  path: string,
  bytes: Uint8Array,
  signal: AbortSignal,
  checkTarget: () => Promise<void>,
): Promise<void> {
  await checkTarget();
  return commitFileBytes(path, bytes, 0o666, signal, async (temporary) => {
    await checkTarget();
    if (signal.aborted) throw new FileReadError('file-write-cancelled');
    await link(temporary, path);
  });
}

/** 文件操作依赖，测试可注入故障；生产环境使用 node:fs/promises 默认实现。 */
export interface FileMutationStoreOptions {
  link?: (existingPath: string, newPath: string) => Promise<void>;
  rename?: (oldPath: string, newPath: string) => Promise<void>;
  unlink?: (path: string) => Promise<void>;
}

/** Read uses the same full-file digest to let writes detect stale snapshots. */
export function createFileMutationStore(options: FileMutationStoreOptions = {}): FileMutationStore {
  const linkFile = options.link ?? link;
  const renameFile = options.rename ?? rename;
  const unlinkFile = options.unlink ?? unlink;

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
    async resolve(path, scope): Promise<FileTarget> {
      return resolveWorkspaceTarget(scope.workspaceRoot, path, scope);
    },
    read,
    async write(input, scope) {
      const bytes = Buffer.from(input.content, 'utf8');
      if (bytes.byteLength > FILE_MUTATION_MAX_BYTES)
        throw new FileReadError('file-write-too-large');
      const target = await resolveWorkspaceTarget(scope.workspaceRoot, input.path, scope);
      // 调用方已解析过路径时，这里再解析必须落在同一目标，否则说明路径在两步之间换了指向，失败关闭。
      if (input.resolvedPath && !pathsMatch(target.path, input.resolvedPath))
        throw new FileReadError('file-write-path-changed');
      const current = target.exists ? await read(target.path, scope) : null;
      if (input.expectedRevision === null) {
        if (current) throw new FileReadError('file-write-conflict');
      } else if (!current || current.revision !== input.expectedRevision) {
        throw new FileReadError('file-read-stale');
      }
      if (scope.signal.aborted) throw new FileReadError('file-write-cancelled');

      const mode = current ? (await lstat(target.path)).mode & 0o777 : 0o666;
      await commitFileBytes(
        target.path,
        bytes,
        mode,
        scope.signal,
        async (temporary) => {
          if (input.expectedRevision === null) {
            await linkFile(temporary, target.path);
            await unlinkFile(temporary);
          } else {
            const latest = await read(target.path, scope);
            if (!latest || latest.revision !== input.expectedRevision)
              throw new FileReadError('file-write-conflict');
            await renameFile(temporary, target.path);
          }
        },
        unlinkFile,
      );
      return { filePath: target.path, bytesWritten: bytes.byteLength };
    },
    async delete(input, scope) {
      const target = await resolveWorkspaceTarget(scope.workspaceRoot, input.path, scope);
      if (input.resolvedPath && !pathsMatch(target.path, input.resolvedPath))
        throw new FileReadError('file-write-path-changed');
      if (!target.exists) throw new FileReadError('file_missing');
      const current = await read(target.path, scope);
      if (!current) throw new FileReadError('file_missing');
      if (current.revision !== input.expectedSha) throw new FileReadError('external_modified');
      if (scope.signal.aborted) throw new FileReadError('file-write-cancelled');

      const temporary = join(
        dirname(target.path),
        `.${basename(target.path)}.limea-${randomUUID()}.tmp`,
      );
      // 先改名再看内容：改名是原子的，失败也不会破坏原文件。
      await renameFile(target.path, temporary).catch(mapDeleteError);
      // 改名之后任何一步失败都必须把临时文件放回原处，否则用户文件会凭空消失。
      const restore = async (detail?: string): Promise<never> => {
        try {
          await linkFile(temporary, target.path);
        } catch {
          // 原路径被外部重建（EEXIST）或放不回：用户内容只剩临时路径，保留临时文件并按未知处理。
          throw new FileReadError('file-delete-orphan', temporary);
        }
        await unlinkFile(temporary).catch(() => undefined);
        throw new FileReadError('external_modified', detail);
      };
      let moved: FileSnapshot | null;
      try {
        moved = await read(temporary, scope);
      } catch {
        return restore(temporary);
      }
      if (!moved || moved.revision !== input.expectedSha) {
        // 内容在窗口里被改过，用 link 原样放回；原路径若已被外部重建则保留临时文件，绝不覆盖。
        return restore(temporary);
      }
      try {
        await unlinkFile(temporary);
      } catch (error) {
        // 临时文件已消失说明删除已经完成，无需回滚。
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
          return;
        // 删除已生效但临时文件清不掉：把原文件放回，保证 failed 语义下磁盘回到撤销前。
        return restore(temporary);
      }
    },
  };
}
