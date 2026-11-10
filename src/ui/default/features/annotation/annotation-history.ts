import type { AnnotationDocument } from '../../../../shared/contracts/image-annotation.ts';

/**
 * 撤销/重做只还原可撤销的操作（新增、删除）。备注是连续输入、不进撤销栈，
 * 所以还原时按条目 id 保留当前文档里更新的备注；编号计数器同样只增不减，
 * 否则撤销后新画的框会复用已经发给模型的编号。
 */
export function restoreDocument(
  current: AnnotationDocument,
  target: AnnotationDocument,
): AnnotationDocument {
  const notes = new Map(current.items.map((item) => [item.id, item.note]));
  return {
    ...target,
    nextIndex: Math.max(current.nextIndex, target.nextIndex),
    items: target.items.map((item) => {
      const note = notes.get(item.id);
      return note === undefined ? item : { ...item, note };
    }),
  };
}
