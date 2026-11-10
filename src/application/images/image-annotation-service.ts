import type { ImageAnnotationStore } from '../ports/image-annotation-store.ts';
import type { SessionSummary } from '../ports/conversation-store.ts';
import type {
  ImageAnnotationInput,
  ImageAnnotationInsertPlan,
  ImageAnnotationSave,
} from '../../shared/contracts/image-annotation.ts';
import { imageAnnotationInputSchema } from '../../shared/contracts/image-annotation.ts';
import type { MessageImage, MessageImageInput } from '../../shared/contracts/local-images.ts';
import {
  IMAGE_SOURCE_MAX_BYTES,
  IMAGE_SOURCE_MAX_DIMENSION,
  IMAGE_SOURCE_MAX_PIXELS,
} from '../../shared/contracts/image-policy.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';

/** 插入草稿前的核对所需的外部能力；模型连接由宿主在调用时解析。 */
export interface ImageAnnotationInsertDeps {
  getSession(sessionId: string): Promise<SessionSummary | null>;
  getSavedMessageImage(input: MessageImageInput): Promise<MessageImage | null>;
  /** 重新读取当前文件，用于版本与源图尺寸核对。 */
  readCurrent(input: MessageImageInput): Promise<MessageImage>;
  /** 与运行期同源的调用能力：能调工具 × 能收图片。 */
  resolveModel(): Promise<{ toolsSupported: boolean; imageInputSupported: boolean } | null>;
}

/** 标注读写只是仓储的受控入口：就绪判定与归属校验都在仓储层完成。 */
export function createImageAnnotationService(
  store: ImageAnnotationStore,
  insert: ImageAnnotationInsertDeps | null = null,
) {
  return {
    get(input: ImageAnnotationInput) {
      return store.getImageAnnotation(input);
    },
    save(input: ImageAnnotationSave) {
      // 时间戳由宿主盖章：渲染进程传入的时间会驱动清理预算，不能由界面决定。
      return store.saveImageAnnotation({ ...input, now: Date.now() });
    },
    /**
     * 是否可以把原图路径写进草稿。五条全部满足才给路径，否则给一个可解释的原因：
     * 工作区归属 → 相对路径 → 与快照一致 → 源图符合读图限制 → 当前配置可调用 ReadImage。
     */
    async plan(input: ImageAnnotationInput): Promise<ImageAnnotationInsertPlan> {
      if (!insert) throw new Error('image-annotation-insert-unavailable');
      const parsed = imageAnnotationInputSchema.parse(input);
      const [session, saved] = await Promise.all([
        insert.getSession(parsed.sessionId),
        insert.getSavedMessageImage(parsed),
      ]);
      if (!session) throw new Error('image-reference-missing');
      if (!saved || saved.state !== 'ready') return { reason: 'preview-missing' };
      // 归属：快照必须属于会话当前绑定的工作区。
      if (!session.workspaceId || saved.workspaceId !== session.workspaceId)
        return { reason: 'workspace-mismatch' };
      if (!saved.relativePath) return { reason: 'no-relative-path' };
      if (!saved.image) return { reason: 'preview-missing' };
      let current: MessageImage;
      try {
        current = await insert.readCurrent({ ...parsed, current: true });
      } catch {
        return { reason: 'version-changed' };
      }
      // 版本一致：同一归一化流程产出的预览应逐字节相同。
      if (
        current.state !== 'ready' ||
        !current.image ||
        current.image.dataUrl !== saved.image.dataUrl
      )
        return { reason: 'version-changed' };
      // 源图限制按本次读取的原文件核对；预览尺寸可能已被缩小，不能用来判断。
      if (
        (current.size ?? 0) > IMAGE_SOURCE_MAX_BYTES ||
        !current.sourceSize ||
        Math.max(current.sourceSize.width, current.sourceSize.height) >
          IMAGE_SOURCE_MAX_DIMENSION ||
        current.sourceSize.width * current.sourceSize.height > IMAGE_SOURCE_MAX_PIXELS
      )
        return { reason: 'source-too-large' };
      // 可调用 ReadImage：模式开放该工具 × 能调工具 × 能收图片。
      const mode = session.conversationMode ?? 'work';
      if (!modeAllowsTool(mode, 'ReadImage')) return { reason: 'read-image-unavailable' };
      const model = await insert.resolveModel();
      if (!model?.toolsSupported || !model.imageInputSupported)
        return { reason: 'read-image-unavailable' };
      return { relativePath: saved.relativePath };
    },
  };
}
