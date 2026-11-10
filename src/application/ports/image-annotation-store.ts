import type {
  ImageAnnotationInput,
  ImageAnnotationRecord,
  ImageAnnotationSave,
} from '../../shared/contracts/image-annotation.ts';

/**
 * 标注归属一张已保存的消息快照。写入前必须确认快照状态为 `ready` 且预览可取；
 * 外键只保证父记录存在，挡不住 `pending` / `unavailable`。
 *
 * `now` 由宿主盖章后传入，渲染进程不能决定清理预算用的时间。
 */
export interface ImageAnnotationStore {
  getImageAnnotation(input: ImageAnnotationInput): Promise<ImageAnnotationRecord | null>;
  saveImageAnnotation(input: ImageAnnotationSave & { now: number }): Promise<void>;
}
