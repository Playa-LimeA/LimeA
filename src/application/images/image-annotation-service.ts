import type { ImageAnnotationStore } from '../ports/image-annotation-store.ts';
import type {
  ImageAnnotationInput,
  ImageAnnotationSave,
} from '../../shared/contracts/image-annotation.ts';

/** 标注读写只是仓储的受控入口：就绪判定与归属校验都在仓储层完成。 */
export function createImageAnnotationService(store: ImageAnnotationStore) {
  return {
    get(input: ImageAnnotationInput) {
      return store.getImageAnnotation(input);
    },
    save(input: ImageAnnotationSave) {
      // 时间戳由宿主盖章：渲染进程传入的时间会驱动清理预算，不能由界面决定。
      return store.saveImageAnnotation({ ...input, now: Date.now() });
    },
  };
}
