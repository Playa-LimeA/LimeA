import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { IMAGE_MAX_FILE_BYTES } from '../../shared/contracts/tools/image-read.ts';

/**
 * 系统选择框返回的路径只在主进程内读取：打开前 lstat、打开后 fstat 核对同一普通文件，
 * 最多读取“上限 + 1”字节，读到超出部分即判超限，不因文件增长而多读。
 */
export async function readPickedFile(path: string, limit = IMAGE_MAX_FILE_BYTES) {
  const before = await lstat(path);
  if (!before.isFile()) throw new Error('attachment-not-regular-file');
  const handle = await open(path, constants.O_RDONLY);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino)
      throw new Error('attachment-file-changed');
    const buffer = Buffer.alloc(Math.min(opened.size, limit) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw new Error('attachment-size-exceeded');
    return new Uint8Array(buffer.subarray(0, offset));
  } finally {
    await handle.close();
  }
}
