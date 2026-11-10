import type { FileReadScope } from '../../harness/ports/file-reader.ts';
import type { RequestImage } from '../../harness/ports/image-request.ts';
import type { ImageRequestPolicy } from '../../shared/contracts/image-policy.ts';
import type { ImageReadResult } from '../../shared/contracts/tools/image-read.ts';

/** 应用私有的不可变图片副本；存储位置由执行 ID 派生，调用方不能指定。 */
export interface ImageFiles {
  /** 宿主生成的媒体走同一验证与归一化；不接受外部路径。 */
  captureBytes(
    data: Uint8Array,
    id: string,
    label: string,
    signal: AbortSignal,
  ): Promise<ImageReadResult>;
  /** 列出已保存副本的引用 ID，并顺带清理残留的临时文件。 */
  entries(): AsyncIterable<string>;
  remove(id: string): Promise<void>;
  capture(filePath: string, id: string, scope: FileReadScope): Promise<ImageReadResult>;
  load(result: ImageReadResult, signal: AbortSignal): Promise<Uint8Array>;
  prepare(
    result: ImageReadResult,
    policy: ImageRequestPolicy,
    signal: AbortSignal,
  ): Promise<RequestImage>;
}
