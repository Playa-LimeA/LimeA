import { constants } from 'node:fs';
import { mkdir, open, opendir, lstat, link, rename, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import { FileReadError, type FileReadScope } from '../../harness/ports/file-reader.ts';
import type { ImageFiles } from '../../application/ports/image-files.ts';
import { resolveWorkspaceFile } from './workspace-path.ts';
import { CompressionLimiter } from '../images/dsh/compression-limiter.ts';
import { SharedRequest } from '../../shared/async/shared-request.ts';
import { detectImage, probeImage } from '../images/dsh/image.ts';
import { normalizeImage } from '../images/dsh/normalization.ts';
import { readRequestImageFile } from '../images/dsh/request-image.ts';
import {
  requestImageDimensions,
  longEdgeDimensions,
  AttachmentError,
} from '../images/dsh/types.ts';
import { deepSeekRequestImageDimensions } from '../images/dsh/deepseek-dimensions.ts';
import {
  IMAGE_SOURCE_MAX_PIXELS,
  IMAGE_SOURCE_MAX_DIMENSION,
  IMAGE_NORMALIZED_MAX_PIXELS,
  IMAGE_NORMALIZED_MAX_DIMENSION,
  IMAGE_NORMALIZED_TARGET_BYTES,
  type ImageRequestPolicy,
} from '../../shared/contracts/image-policy.ts';
import {
  IMAGE_MAX_FILE_BYTES,
  IMAGE_READ_TIMEOUT_MS,
  imageReadResultSchema,
  imageReferenceIdSchema,
  type ImageReadResult,
} from '../../shared/contracts/tools/image-read.ts';

/** 图片只保存为应用私有的不可变副本；路径由后台执行 ID 派生，模型不能指定存储位置。 */
export function createImageFiles(directory: string): ImageFiles {
  const compression = new CompressionLimiter(2);
  const normalization = {
    maxPixels: IMAGE_NORMALIZED_MAX_PIXELS,
    maxDimension: IMAGE_NORMALIZED_MAX_DIMENSION,
    maxBytes: IMAGE_NORMALIZED_TARGET_BYTES,
  };
  const location = (id: string) => join(directory, `${imageReferenceIdSchema.parse(id)}.bin`);
  const objectLocation = (digest: string) =>
    join(directory, 'objects', digest.slice(0, 2), `${digest}.bin`);
  const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  return {
    /** 宿主生成的媒体复用既有验证、归一化和内容寻址保存；此入口不接受外部路径。 */
    async captureBytes(
      data: Uint8Array,
      id: string,
      label: string,
      signal: AbortSignal,
    ): Promise<ImageReadResult> {
      signal.throwIfAborted();
      if (!data.byteLength || data.byteLength > IMAGE_MAX_FILE_BYTES)
        throw new FileReadError('image-size-exceeded');
      const sourcePath = `${location(id)}.source.tmp`;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await open(sourcePath, 'wx', 0o600);
      try {
        await handle.writeFile(data);
        await handle.close();
        const result = await this.capture(sourcePath, id, {
          workspaceRoot: directory,
          fullAccess: true,
          signal,
        });
        return { ...result, filePath: label };
      } finally {
        await handle.close().catch(() => {});
        await rm(sourcePath, { force: true });
      }
    },
    async *entries() {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const entries = await opendir(directory);
      for await (const entry of entries) {
        if (!entry.isFile()) continue;
        if (entry.name.endsWith('.tmp')) {
          await rm(join(directory, entry.name), { force: true });
          continue;
        }
        const id = entry.name.replace(/\.bin$/, '');
        if (entry.name === `${id}.bin` && imageReferenceIdSchema.safeParse(id).success) yield id;
      }
    },
    remove: (id: string) => rm(location(id), { force: true }),
    async capture(filePath: string, id: string, scope: FileReadScope): Promise<ImageReadResult> {
      const deadline = AbortSignal.timeout(IMAGE_READ_TIMEOUT_MS);
      const signal = AbortSignal.any([scope.signal, deadline]);
      const check = () => {
        if (signal.aborted)
          throw new FileReadError(scope.signal.aborted ? 'image-cancelled' : 'image-timeout');
      };
      const temporary = `${location(id)}.tmp`;
      let source: Awaited<ReturnType<typeof open>> | undefined;
      let destination: Awaited<ReturnType<typeof open>> | undefined;
      try {
        check();
        const path = await resolveWorkspaceFile(scope.workspaceRoot, filePath, scope);
        source = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        const before = await source.stat();
        if (!before.isFile()) throw new FileReadError('read-not-regular-file');
        if (before.size <= 0 || before.size > IMAGE_MAX_FILE_BYTES)
          throw new FileReadError('image-size-exceeded');
        const data = Buffer.alloc(before.size);
        let offset = 0;
        while (offset < data.length) {
          check();
          const { bytesRead } = await source.read(
            data,
            offset,
            Math.min(64 * 1024, data.length - offset),
            offset,
          );
          if (!bytesRead) throw new FileReadError('image-file-changed');
          offset += bytesRead;
        }
        const after = await source.stat();
        const verified = await resolveWorkspaceFile(scope.workspaceRoot, filePath, scope);
        const current = await stat(verified);
        if (
          verified !== path ||
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs ||
          before.dev !== current.dev ||
          before.ino !== current.ino ||
          before.size !== current.size ||
          before.mtimeMs !== current.mtimeMs
        )
          throw new FileReadError('image-file-changed');
        check();
        const detected = await fileTypeFromBuffer(data);
        const mediaType = detected?.mime;
        if (
          !mediaType ||
          !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mediaType)
        )
          throw new FileReadError('image-type-unsupported');
        const normalized = await new SharedRequest(() =>
          compression.run(async () => {
            check();
            const detected = await detectImage(data, {
              maxPixels: IMAGE_SOURCE_MAX_PIXELS,
              maxDimension: IMAGE_SOURCE_MAX_DIMENSION,
            });
            const image = await normalizeImage(data, detected, normalization);
            return {
              ...image,
              originalDimensions: { width: detected.width, height: detected.height },
            };
          }),
        ).wait(signal);
        check();
        const result = imageReadResultSchema.parse({
          type: 'image-reference',
          imageRefId: id,
          filePath: path,
          mediaType: normalized.mediaType,
          sizeBytes: normalized.data.length,
          sha256: hash(normalized.data),
          width: normalized.width,
          height: normalized.height,
          ...(normalized.width !== normalized.originalDimensions.width ||
          normalized.height !== normalized.originalDimensions.height
            ? { originalDimensions: normalized.originalDimensions }
            : {}),
        });
        check();
        const object = objectLocation(result.sha256);
        await mkdir(dirname(object), { recursive: true, mode: 0o700 });
        destination = await open(temporary, 'wx', 0o600);
        await destination.writeFile(normalized.data);
        await destination.sync();
        await destination.close();
        destination = undefined;
        check();
        // 内容寻址对象使用不覆盖的原子提交；同图只保存一份，工具引用仍按会话授权。
        try {
          await link(temporary, object);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          try {
            await this.load(result, signal);
          } catch (existingError) {
            if (
              !(existingError instanceof FileReadError) ||
              existingError.code !== 'image-file-changed'
            )
              throw existingError;
            check();
            // 新读取已证明期望摘要，用正确内容原子修复损坏对象，不改变图片身份。
            await rename(temporary, object);
          }
        }
        await this.load(result, signal);
        return result;
      } catch (error) {
        if (error instanceof FileReadError) throw error;
        check();
        if (error instanceof AttachmentError)
          throw new FileReadError(
            ['IMAGE_TOO_MANY_PIXELS', 'IMAGE_DIMENSION_TOO_LARGE'].includes(error.code)
              ? 'image-dimensions-exceeded'
              : 'image-type-unsupported',
          );
        throw new FileReadError('image-read-failed');
      } finally {
        await source?.close();
        await destination?.close();
        await rm(temporary, { force: true });
      }
    },
    async load(result: ImageReadResult, signal: AbortSignal): Promise<Uint8Array> {
      const combined = AbortSignal.any([signal, AbortSignal.timeout(IMAGE_READ_TIMEOUT_MS)]);
      const check = () => {
        if (combined.aborted)
          throw new FileReadError(signal.aborted ? 'image-cancelled' : 'image-timeout');
      };
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        check();
        const object = objectLocation(result.sha256);
        // 兼容早期按执行 ID 保存的快照，不改写已发布工具结果或源文件。
        const path =
          result.width && result.height && (await lstat(object).catch(() => undefined))
            ? object
            : location(result.imageRefId);
        const info = await lstat(path);
        if (!info.isFile() || info.size !== result.sizeBytes || info.size > IMAGE_MAX_FILE_BYTES)
          throw new FileReadError('image-file-changed');
        handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.size !== info.size ||
          opened.dev !== info.dev ||
          opened.ino !== info.ino
        )
          throw new FileReadError('image-file-changed');
        const data = Buffer.alloc(result.sizeBytes);
        let offset = 0;
        while (offset < data.length) {
          check();
          const { bytesRead } = await handle.read(
            data,
            offset,
            Math.min(64 * 1024, data.length - offset),
            offset,
          );
          if (!bytesRead) throw new FileReadError('image-file-changed');
          offset += bytesRead;
        }
        check();
        if (data.length !== result.sizeBytes || hash(data) !== result.sha256)
          throw new FileReadError('image-file-changed');
        return data;
      } catch (error) {
        if (error instanceof FileReadError) throw error;
        throw new FileReadError(signal.aborted ? 'image-cancelled' : 'image-reference-missing');
      } finally {
        await handle?.close();
      }
    },
    async prepare(result: ImageReadResult, policy: ImageRequestPolicy, signal: AbortSignal) {
      const data = await this.load(result, signal);
      return new SharedRequest(() =>
        compression.run(async () => {
          signal.throwIfAborted();
          try {
            // 旧版快照没有完整解码与规范化事实；首次生成请求版本时同样验证，保留旧副本不改写。
            const detected =
              result.width && result.height
                ? await probeImage(data)
                : await detectImage(data, {
                    maxPixels: IMAGE_SOURCE_MAX_PIXELS,
                    maxDimension: IMAGE_SOURCE_MAX_DIMENSION,
                  });
            const normalized =
              result.width && result.height
                ? { data, mediaType: result.mediaType, width: result.width, height: result.height }
                : await normalizeImage(data, detected, normalization);
            let dimensions =
              policy.target === 'deepseek'
                ? deepSeekRequestImageDimensions(normalized.width, normalized.height)
                : requestImageDimensions(normalized.width, normalized.height, policy.maxPixels);
            if (
              policy.target === 'deepseek' &&
              Math.max(dimensions.width, dimensions.height) > 4096
            )
              dimensions = longEdgeDimensions(normalized.width, normalized.height, 4096);
            return await readRequestImageFile(
              directory,
              {
                ref: {
                  attachmentId: `sha256:${hash(normalized.data)}`,
                  mediaType: normalized.mediaType,
                  bytes: normalized.data.byteLength,
                  width: normalized.width,
                  height: normalized.height,
                },
                data: normalized.data,
              },
              { ...dimensions, maxBytes: policy.targetBytes },
              signal,
            );
          } catch (error) {
            if (error instanceof FileReadError) throw error;
            signal.throwIfAborted();
            throw new FileReadError('image-read-failed');
          }
        }),
      ).wait(signal);
    },
  };
}
export type { ImageFiles };
