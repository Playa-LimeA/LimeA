import { win32 } from 'node:path';
import { createRequire } from 'node:module';
import type { TeamReadFiles, TeamReadTarget } from '../../application/ports/team-read-files.ts';
import type { TeamReadDirectory } from '../../application/ports/team-read-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { IMAGE_MAX_FILE_BYTES } from '../../shared/contracts/tools/image-read.ts';
import { createFileReader, type TextFileStat } from './file-reader.ts';
import { searchGlob } from './glob-search.ts';

const drivePath = /^[a-z]:[\\/]/i;
const componentDenied = /[<>:"|?*]|[ .]$/;
// Metadata and data both use handle-relative opens so an ancestor cannot redirect a pathname open.
const readAttributes = 0x00100080; // SYNCHRONIZE | FILE_READ_ATTRIBUTES
const traverse = 0x20; // FILE_TRAVERSE
const readData = 0x1; // FILE_READ_DATA
const shareAll = 0x7; // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
const shareWithoutDelete = 0x3;
const openExisting = 0x3;
const openDirectoryHandle = 0x02200000; // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
const openExistingObject = 0x1; // FILE_OPEN
const openObjectItself = 0x00200020; // FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT
const unsafeAttributes = 0x441400; // REPARSE_POINT | OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS
const directoryAttribute = 0x10;
const fileIdInfo = 18;
const fileDirectoryInformation = 1;
const directoryEntryHeaderBytes = 64;
const noMoreFiles = 0x80000006 | 0;
const noSuchFile = 0xc000000f | 0;

const forbiddenComponent = (part: string) =>
  componentDenied.test(part) || [...part].some((char) => char.charCodeAt(0) < 32);

function splitLocalPath(path: string) {
  if (path.length > 4096 || !drivePath.test(path)) throw new FileReadError('read-path-denied');
  const drive = path.slice(0, 2).toUpperCase();
  const components = path
    .slice(3)
    .split(/[\\/]/)
    .filter((part) => part && part !== '.');
  if (components.some(forbiddenComponent)) throw new FileReadError('read-path-denied');
  return { drive, components };
}

function normalizeTarget(input: string, directory: TeamReadDirectory | null) {
  const path = drivePath.test(input)
    ? input
    : directory && !win32.isAbsolute(input) && !input.includes(':')
      ? directory.path + '\\' + input
      : input;
  const { drive, components } = splitLocalPath(path);
  return drive + '\\' + components.join('\\');
}

function windowsFiles() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
  const kernel = koffi.load('kernel32.dll');
  const ntdll = koffi.load('ntdll.dll');
  const driveType = kernel.func('uint32_t __stdcall GetDriveTypeW(str16)');
  const volumeName = kernel.func(
    'bool __stdcall GetVolumeNameForVolumeMountPointW(str16, void *, uint32_t)',
  );
  const queryDevice = kernel.func('uint32_t __stdcall QueryDosDeviceW(str16, void *, uint32_t)');
  const openRoot = kernel.func(
    'void *__stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)',
  );
  const close = kernel.func('bool __stdcall CloseHandle(void *)');
  const fileType = kernel.func('uint32_t __stdcall GetFileType(void *)');
  const information = kernel.func('bool __stdcall GetFileInformationByHandle(void *, void *)');
  const fileId = kernel.func(
    'bool __stdcall GetFileInformationByHandleEx(void *, int, void *, uint32_t)',
  );
  const seek = kernel.func('bool __stdcall SetFilePointerEx(void *, int64_t, void *, uint32_t)');
  const readFile = kernel.func('bool __stdcall ReadFile(void *, void *, uint32_t, void *, void *)');

  const unicodeString = koffi.struct({
    Length: 'uint16_t',
    MaximumLength: 'uint16_t',
    Buffer: 'str16',
  });
  const objectAttributes = koffi.struct({
    Length: 'uint32_t',
    RootDirectory: 'void *',
    ObjectName: koffi.pointer(unicodeString),
    Attributes: 'uint32_t',
    SecurityDescriptor: 'void *',
    SecurityQualityOfService: 'void *',
  });
  const openChild = ntdll.func('NtCreateFile', 'int32_t', [
    koffi.out(koffi.pointer('void', 2)),
    'uint32_t',
    koffi.pointer(objectAttributes),
    'void *',
    'void *',
    'uint32_t',
    'uint32_t',
    'uint32_t',
    'uint32_t',
    'void *',
    'uint32_t',
  ]);
  const queryDirectory = ntdll.func('NtQueryDirectoryFile', 'int32_t', [
    'void *',
    'void *',
    'void *',
    'void *',
    'void *',
    'void *',
    'uint32_t',
    'int32_t',
    'uint8_t',
    'void *',
    'uint8_t',
  ]);

  function volumeFor(drive: string) {
    const buffer = Buffer.alloc(2048);
    const device = (name: string) => {
      buffer.fill(0);
      return queryDevice(name, buffer, buffer.length / 2)
        ? buffer.toString('utf16le').split('\0')[0]
        : null;
    };
    const mapped = device(drive);
    // Check the local object mapping before any volume query. This also rejects SUBST and shares.
    if (!mapped || !/^\\Device\\HarddiskVolume\d+$/i.test(mapped))
      throw new FileReadError('read-path-denied');
    const root = drive + '\\';
    if (![2, 3].includes(driveType(root)) || !volumeName(root, buffer, buffer.length / 2))
      throw new FileReadError('read-path-denied');
    const volume = buffer.toString('utf16le').split('\0')[0];
    if (
      !volume ||
      !/^\\\\\?\\Volume\{[0-9a-f-]{36}\}\\$/i.test(volume) ||
      device(volume.slice(4, -1)) !== mapped ||
      device(drive) !== mapped
    )
      throw new FileReadError('read-path-denied');
    return volume.toLowerCase();
  }

  function info(handle: unknown, volume: string) {
    const data = Buffer.alloc(52);
    const id = Buffer.alloc(24);
    if (
      fileType(handle) !== 1 ||
      !information(handle, data) ||
      !fileId(handle, fileIdInfo, id, id.length)
    )
      throw new FileReadError('read-path-denied');
    const attributes = data.readUInt32LE(0);
    if (attributes & unsafeAttributes) throw new FileReadError('read-path-denied');
    const size = data.readUInt32LE(32) * 0x100000000 + data.readUInt32LE(36);
    if (!Number.isSafeInteger(size)) throw new FileReadError('read-scan-limit');
    const identity = volume + ':' + id.toString('hex') + ':' + data.readBigUInt64LE(4).toString(16);
    const directory = Boolean(attributes & directoryAttribute);
    const stat: TextFileStat = {
      size,
      mtimeMs: Number(data.readBigUInt64LE(20) - 116444736000000000n) / 10000,
      ino: id.readBigUInt64LE(8) | (id.readBigUInt64LE(16) << 64n),
      dev: id.readBigUInt64LE(0),
      isFile: () => !directory,
    };
    return { identity, directory, stat };
  }

  async function walk(
    path: string,
    withBytes: boolean,
    signal: AbortSignal,
    pinDirectories = false,
  ) {
    signal.throwIfAborted();
    const { drive, components } = splitLocalPath(path);
    const volume = volumeFor(drive);
    const sharing = pinDirectories ? shareWithoutDelete : shareAll;
    const ancestors: unknown[] = [];
    let handle: unknown = openRoot(
      volume,
      readAttributes | traverse | (!components.length && withBytes ? readData : 0),
      sharing,
      null,
      openExisting,
      openDirectoryHandle,
      null,
    );
    if (!handle || koffi.address(handle) === 0xffffffffffffffffn)
      throw new FileReadError('read-path-denied');
    try {
      let target = info(handle, volume);
      const identities = [target.identity];
      for (const [index, name] of components.entries()) {
        signal.throwIfAborted();
        if (!target.directory) throw new FileReadError('read-path-denied');
        const result: unknown[] = [null];
        const childAccess =
          readAttributes | (index < components.length - 1 ? traverse : withBytes ? readData : 0);
        const attrs = {
          Length: koffi.sizeof(objectAttributes),
          RootDirectory: handle,
          ObjectName: {
            Length: name.length * 2,
            MaximumLength: (name.length + 1) * 2,
            Buffer: name,
          },
          Attributes: 0x40,
          SecurityDescriptor: null,
          SecurityQualityOfService: null,
        };
        const status = await new Promise<number>((resolve, reject) => {
          openChild.async(
            result,
            childAccess,
            attrs,
            Buffer.alloc(16),
            null,
            0,
            sharing,
            openExistingObject,
            openObjectItself,
            null,
            0,
            (error: Error | null, value: number) => (error ? reject(error) : resolve(value)),
          );
        });
        if (status < 0 || !result[0]) throw new FileReadError('read-path-denied');
        if (pinDirectories) ancestors.push(handle);
        else close(handle);
        handle = result[0];
        target = info(handle, volume);
        identities.push(target.identity);
      }
      signal.throwIfAborted();
      if (volumeFor(drive) !== volume) throw new FileReadError('read-file-changed');
      const retained = handle;
      handle = null;
      return {
        target,
        identities,
        handle: retained,
        close: () => {
          close(retained);
          for (const ancestor of ancestors.reverse()) close(ancestor);
        },
        stat: () => info(retained, volume).stat,
      };
    } finally {
      if (handle) {
        close(handle);
        for (const ancestor of ancestors.reverse()) close(ancestor);
      }
    }
  }

  function validateFile(
    path: string,
    opened: Awaited<ReturnType<typeof walk>>,
    directory: TeamReadDirectory | null,
  ) {
    if (opened.target.directory) throw new FileReadError('read-not-regular-file');
    let insideDirectory = false;
    if (directory) {
      const child = win32.relative(directory.path, path);
      if (child && !win32.isAbsolute(child) && child !== '..' && !child.startsWith('..\\')) {
        const depth = splitLocalPath(directory.path).components.length;
        if (opened.identities[depth] !== directory.identity)
          throw new FileReadError('workspace-changed');
        insideDirectory = true;
      }
    }
    return { path, identity: opened.target.identity, insideDirectory };
  }

  async function inspect(path: string, directory: TeamReadDirectory | null, signal: AbortSignal) {
    const opened = await walk(path, false, signal);
    try {
      return validateFile(path, opened, directory);
    } finally {
      opened.close();
    }
  }

  function matchFile(expected: TeamReadTarget, actual: TeamReadTarget) {
    if (
      actual.identity !== expected.identity ||
      actual.insideDirectory !== expected.insideDirectory
    )
      throw new FileReadError('read-file-changed');
  }

  async function readAt(handle: unknown, buffer: Buffer, position: number) {
    if (!seek(handle, position, null, 0)) throw new FileReadError('read-io-failed');
    const count = Buffer.alloc(4);
    const success = await new Promise<boolean>((resolve, reject) => {
      readFile.async(
        handle,
        buffer,
        buffer.length,
        count,
        null,
        (error: Error | null, value: boolean) => (error ? reject(error) : resolve(value)),
      );
    });
    if (!success) throw new FileReadError('read-io-failed');
    return count.readUInt32LE(0);
  }

  function assertWithin(path: string, directory: TeamReadDirectory) {
    const child = win32.relative(directory.path, path);
    if (win32.isAbsolute(child) || child === '..' || child.startsWith('..\\'))
      throw new FileSearchError('search-path-denied');
  }

  function checkIdentity(opened: Awaited<ReturnType<typeof walk>>, directory: TeamReadDirectory) {
    const depth = splitLocalPath(directory.path).components.length;
    if (opened.identities[depth] !== directory.identity)
      throw new FileReadError('workspace-changed');
  }

  async function openSearch(
    path: string,
    signal: AbortSignal,
    grant: TeamReadDirectory,
    root?: TeamReadDirectory,
    enumerate = false,
  ) {
    assertWithin(path, grant);
    if (root) assertWithin(path, root);
    const opened = await walk(path, enumerate, signal, enumerate);
    try {
      checkIdentity(opened, grant);
      if (root) checkIdentity(opened, root);
      if (enumerate && !opened.target.directory) throw new FileSearchError('search-not-directory');
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  }

  async function* entries(handle: unknown, signal: AbortSignal) {
    const data = Buffer.alloc(64 * 1024);
    const statusBlock = Buffer.alloc(16);
    for (;;) {
      signal.throwIfAborted();
      const status = await new Promise<number>((resolve, reject) => {
        queryDirectory.async(
          handle,
          null,
          null,
          null,
          statusBlock,
          data,
          data.length,
          fileDirectoryInformation,
          0,
          null,
          0,
          (error: Error | null, value: number) => (error ? reject(error) : resolve(value)),
        );
      });
      signal.throwIfAborted();
      if (status === noMoreFiles || status === noSuchFile) return;
      const length = Number(statusBlock.readBigUInt64LE(8));
      if (status !== 0 || length < directoryEntryHeaderBytes || length > data.length)
        throw new FileSearchError('search-io-failed');
      for (let offset = 0; ;) {
        signal.throwIfAborted();
        if (offset + directoryEntryHeaderBytes > length)
          throw new FileSearchError('search-io-failed');
        const next = data.readUInt32LE(offset);
        const attrs = data.readUInt32LE(offset + 56);
        const nameBytes = data.readUInt32LE(offset + 60);
        const nameStart = offset + directoryEntryHeaderBytes;
        if (
          !nameBytes ||
          nameBytes % 2 ||
          nameStart + nameBytes > length ||
          (next &&
            (next % 8 || next < directoryEntryHeaderBytes + nameBytes || offset + next >= length))
        )
          throw new FileSearchError('search-io-failed');
        const name = data.toString('utf16le', nameStart, nameStart + nameBytes);
        if (name !== '.' && name !== '..') {
          yield {
            name,
            isSymbolicLink: () =>
              Boolean(attrs & unsafeAttributes) || /[\\/]/.test(name) || forbiddenComponent(name),
            isDirectory: () => Boolean(attrs & directoryAttribute),
            isFile: () => !(attrs & directoryAttribute),
          };
        }
        if (!next) break;
        offset += next;
      }
    }
  }

  const files: Omit<TeamReadFiles, 'resolve'> = {
    async directory(path) {
      const normalized = normalizeTarget(path, null);
      const opened = await walk(normalized, false, new AbortController().signal);
      try {
        if (!opened.target.directory) throw new FileReadError('workspace-invalid');
        return { path: normalized, identity: opened.target.identity };
      } finally {
        opened.close();
      }
    },
    inspect,
    read(input, target, directory, signal) {
      const reader = createFileReader(async (_input, scope, beforeOpen) => {
        beforeOpen(target.path);
        const opened = await walk(target.path, true, scope.signal);
        try {
          matchFile(target, validateFile(target.path, opened, directory));
        } catch (error) {
          opened.close();
          throw error;
        }
        return {
          path: target.path,
          stat: async () => opened.stat(),
          async currentStat() {
            const current = await walk(target.path, false, scope.signal);
            try {
              matchFile(target, validateFile(target.path, current, directory));
              return current.target.stat;
            } finally {
              current.close();
            }
          },
          async read(buffer, offset, length, position) {
            return {
              bytesRead: await readAt(
                opened.handle,
                buffer.subarray(offset, offset + length),
                position,
              ),
            };
          },
          close: async () => opened.close(),
        };
      });
      return reader.read({ ...input, file_path: target.path }, { workspaceRoot: '', signal });
    },
    async readImageBytes(target, directory, signal) {
      const opened = await walk(target.path, true, signal);
      try {
        matchFile(target, validateFile(target.path, opened, directory));
        const before = opened.target.stat;
        if (!before.size || before.size > IMAGE_MAX_FILE_BYTES)
          throw new FileReadError('image-size-exceeded');
        const data = Buffer.alloc(before.size);
        for (let offset = 0; offset < data.length;) {
          signal.throwIfAborted();
          const count = await readAt(
            opened.handle,
            data.subarray(offset, offset + 256 * 1024),
            offset,
          );
          if (!count) throw new FileReadError('image-file-changed');
          offset += count;
        }
        matchFile(target, await inspect(target.path, directory, signal));
        const after = opened.stat();
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
          throw new FileReadError('image-file-changed');
        return data;
      } finally {
        opened.close();
      }
    },
    async searchRoot(path, grant, signal) {
      const target = await openSearch(path, signal, grant, undefined, true);
      try {
        return { path, identity: target.target.identity };
      } finally {
        target.close();
      }
    },
    async glob(input, root, grant, signal) {
      let pinned: Awaited<ReturnType<typeof openSearch>> | undefined;
      try {
        return await searchGlob(
          input,
          { signal },
          {
            root: async () => {
              pinned = await openSearch(root.path, signal, grant, root, true);
              return root.path;
            },
            async *entries(_root, directory) {
              const opened = await openSearch(directory, signal, grant, root, true);
              try {
                yield* entries(opened.handle, signal);
              } finally {
                opened.close();
              }
            },
            async inspect(_root, path) {
              const opened = await openSearch(path, signal, grant, root);
              try {
                return {
                  ...opened.target.stat,
                  identity: opened.target.identity,
                  isDirectory: () => opened.target.directory,
                };
              } finally {
                opened.close();
              }
            },
            display: (path) => win32.relative(grant.path, path).replaceAll('\\', '/'),
          },
        );
      } finally {
        pinned?.close();
      }
    },
  };
  return files;
}

export function createWindowsTeamReadFiles(): TeamReadFiles {
  let files: ReturnType<typeof windowsFiles> | undefined;
  const load = () => (files ??= windowsFiles());
  return {
    resolve: normalizeTarget,
    directory: (path) => load().directory(path),
    inspect: (...args) => load().inspect(...args),
    read: (...args) => load().read(...args),
    readImageBytes: (...args) => load().readImageBytes(...args),
    searchRoot: (...args) => load().searchRoot(...args),
    glob: (...args) => load().glob(...args),
  };
}
