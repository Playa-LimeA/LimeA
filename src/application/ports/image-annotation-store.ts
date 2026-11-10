import type {
  AnnotationDocument,
  ImageAnnotationInput,
} from '../../shared/contracts/image-annotation.ts';

export type { ImageAnnotationInput };

export interface ImageAnnotationRecord {
  document: AnnotationDocument;
  bytes: number;
  updatedAt: number;
}

/**
 * 标注归属一张已保存的消息快照。写入前必须确认快照状态为 `ready` 且预览可取；
 * 外键只保证父记录存在，挡不住 `pending` / `unavailable`。
 */
export interface ImageAnnotationStore {
  getImageAnnotation(input: ImageAnnotationInput): Promise<ImageAnnotationRecord | null>;
  saveImageAnnotation(
    input: ImageAnnotationInput & { document: AnnotationDocument; now: number },
  ): Promise<void>;
}
