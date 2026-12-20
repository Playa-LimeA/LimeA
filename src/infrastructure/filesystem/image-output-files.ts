import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import type { ImageOutputFiles } from '../../application/ports/image-output-files.ts';
import { pathsMatch } from '../../application/files/workspace-rules.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { ImageOutputTarget } from '../../shared/contracts/image-generation.ts';
import {
  IMAGE_SOURCE_MAX_BYTES,
  IMAGE_SOURCE_MAX_PIXELS,
} from '../../shared/contracts/image-policy.ts';
import { imageReferenceIdSchema } from '../../shared/contracts/tools/image-read.ts';
import { createNewFileBytes, isFileMutationTemporaryName } from './file-mutation-store.ts';
import { canonicalWorkspace, resolveWorkspaceTarget } from './workspace-path.ts';

const formats = new Map([
  ['.png', 'png'],
  ['.jpg', 'jpeg'],
  ['.jpeg', 'jpeg'],
  ['.webp', 'webp'],
] as const);
type FormatExtension = Parameters<typeof formats.get>[0];

function imageFormat(path: string) {
  const format = formats.get(extname(path).toLowerCase() as FormatExtension);
  if (!format) throw new FileReadError('image-output-format');
  return format;
}

function imagePath(input: string): string {
  const path = input.replace(/\\/g, '/');
  if (
    path
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[<>:"|?*]/.test(part) ||
          Array.from(part).some((char) => char.charCodeAt(0) < 32) ||
          /[ .]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
      )
  )
    throw new FileReadError('file-write-path-denied');
  const output = extname(path) ? path : path + '.png';
  imageFormat(output);
  return output;
}

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isStagingTemporary(name: string): boolean {
  if (isFileMutationTemporaryName(name)) return true;
  const suffix = name.indexOf('.limea-', 1);
  if (suffix < 0) return false;
  const oldBase = name.slice(0, suffix);
  return (
    oldBase.startsWith('.') &&
    oldBase.endsWith('.bin') &&
    imageReferenceIdSchema.safeParse(oldBase.slice(1, -4)).success &&
    isFileMutationTemporaryName(name.slice(suffix))
  );
}

async function directoryIdentity(directory: string): Promise<string> {
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new FileReadError('file-write-path-denied');
  return String(info.dev) + ':' + String(info.ino);
}

async function parentIdentity(root: string, path: string, missingDefault: boolean) {
  const parts = path.split('/').slice(0, -1);
  let directory = root;
  let identity: string | undefined;
  for (const part of parts) {
    directory = join(directory, part);
    try {
      identity = await directoryIdentity(directory);
      if (!pathsMatch(await canonicalWorkspace(directory), directory))
        throw new FileReadError('file-write-path-denied');
    } catch (error) {
      if (!isMissing(error)) throw error;
      if (missingDefault && parts.length === 1 && part === 'images') return undefined;
      throw new FileReadError('file-parent-missing');
    }
  }
  return identity;
}

async function targetPath(target: ImageOutputTarget, allowMissingDefault = false) {
  const { root, path } = target;
  if (
    !pathsMatch(await canonicalWorkspace(root), root) ||
    (await directoryIdentity(root)) !== target.rootIdentity
  )
    throw new FileReadError('workspace-changed');
  const parent = await parentIdentity(root, path, allowMissingDefault && !target.parentIdentity);
  if (target.parentIdentity && target.parentIdentity !== parent)
    throw new FileReadError('file-write-path-changed');
  if (!parent && path.startsWith('images/') && allowMissingDefault) return undefined;
  const result = await resolveWorkspaceTarget(root, path);
  if (!pathsMatch(result.path, join(root, path)))
    throw new FileReadError('file-write-path-changed');
  return result;
}

async function loadFile(path: string, signal: AbortSignal) {
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile() || entry.size > BigInt(IMAGE_SOURCE_MAX_BYTES))
    throw new FileReadError('image-size-exceeded');
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.dev !== entry.dev ||
      before.ino !== entry.ino ||
      before.size !== entry.size
    )
      throw new FileReadError('image-file-changed');
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        Math.min(bytes.length - offset, 65536),
        offset,
      );
      if (bytesRead === 0) throw new FileReadError('image-file-changed');
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (
      !current.isFile() ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      after.size !== current.size ||
      after.mtimeNs !== current.mtimeNs
    )
      throw new FileReadError('image-file-changed');
    signal.throwIfAborted();
    return bytes;
  } finally {
    await handle.close();
  }
}

export function createImageOutputFiles(staging: string): ImageOutputFiles {
  const staged = (id: string) => join(staging, imageReferenceIdSchema.parse(id) + '.bin');
  return {
    async plan(root, executionId, outputPath) {
      const path = imagePath(outputPath ?? 'images/image-' + executionId + '.png');
      if (!pathsMatch(await canonicalWorkspace(root), root))
        throw new FileReadError('workspace-changed');
      const rootIdentity = await directoryIdentity(root);
      const parent = await parentIdentity(root, path, outputPath === undefined);
      const target = { root, rootIdentity, path, ...(parent ? { parentIdentity: parent } : {}) };
      await this.checkDestination(target);
      return target;
    },
    async checkDestination(target) {
      if ((await targetPath(target, true))?.exists) throw new FileReadError('file-write-conflict');
    },
    async stage(executionId, bytes, signal) {
      if (bytes.byteLength === 0 || bytes.byteLength > IMAGE_SOURCE_MAX_BYTES)
        throw new FileReadError('image-size-exceeded');
      await mkdir(staging, { recursive: true, mode: 0o700 });
      await createNewFileBytes(staged(executionId), bytes, signal, async () => {});
    },
    async hasSource(executionId) {
      const entry = await lstat(staged(executionId)).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
        return undefined;
      });
      return Boolean(entry?.isFile() && entry.size > 0 && entry.size <= IMAGE_SOURCE_MAX_BYTES);
    },
    async prepare(executionId, sourceDigest, target, signal) {
      const original = await loadFile(staged(executionId), signal);
      if (hash(original) !== sourceDigest) throw new FileReadError('image-file-changed');
      const format = imageFormat(target.path);
      const type = await fileTypeFromBuffer(original);
      let bytes =
        type?.mime === 'image/' + format
          ? original
          : await sharp(original, { limitInputPixels: IMAGE_SOURCE_MAX_PIXELS })
              .autoOrient()
              .toFormat(format)
              .toBuffer();
      if (
        bytes.byteLength > IMAGE_SOURCE_MAX_BYTES &&
        format === 'png' &&
        type?.mime !== 'image/png'
      ) {
        bytes = await sharp(original, { limitInputPixels: IMAGE_SOURCE_MAX_PIXELS })
          .autoOrient()
          .png({ compressionLevel: 9 })
          .toBuffer();
        if (bytes.byteLength > IMAGE_SOURCE_MAX_BYTES) {
          bytes = await sharp(original, { limitInputPixels: IMAGE_SOURCE_MAX_PIXELS })
            .autoOrient()
            .png({ compressionLevel: 9, palette: true })
            .toBuffer();
        }
      }
      if (bytes.byteLength > IMAGE_SOURCE_MAX_BYTES) throw new FileReadError('image-size-exceeded');
      signal.throwIfAborted();
      return { bytes, digest: hash(bytes) };
    },
    async write(target, bytes, signal) {
      let resolved = await targetPath(target, true);
      if (!resolved) {
        signal.throwIfAborted();
        try {
          await mkdir(join(target.root, 'images'));
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
        }
        resolved = await targetPath(target);
      }
      if (!resolved || resolved.exists) throw new FileReadError('file-write-conflict');
      const parent = await parentIdentity(target.root, target.path, false);
      const pinned = { ...target, ...(parent ? { parentIdentity: parent } : {}) };
      await createNewFileBytes(resolved.path, bytes, signal, async () => {
        const current = await targetPath(pinned);
        if (!current || current.exists) throw new FileReadError('file-write-conflict');
      });
    },
    async matches(target, digest, signal) {
      const resolved = await targetPath(target, true);
      if (!resolved?.exists) return false;
      const bytes = await loadFile(resolved.path, signal);
      await targetPath(target);
      return hash(bytes) === digest;
    },
    discard: (executionId) => rm(staged(executionId), { force: true }),
    async prune(retained) {
      let directory;
      try {
        if (!(await lstat(staging)).isDirectory()) return;
        directory = await opendir(staging);
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
      for await (const entry of directory) {
        if (!entry.isFile()) continue;
        if (isStagingTemporary(entry.name)) {
          await rm(join(staging, entry.name), { force: true }).catch(() => {});
          continue;
        }
        if (!entry.name.endsWith('.bin')) continue;
        const id = entry.name.slice(0, -4);
        if (imageReferenceIdSchema.safeParse(id).success && !(await retained(id)))
          await this.discard(id).catch(() => {});
      }
    },
  };
}
