import type { AnnotationDocument } from '../../../../shared/contracts/image-annotation';

export interface AnnotationSaver {
  /** 记录最新文档并安排一次延迟保存。 */
  set(document: AnnotationDocument): void;
  /** 立即保存（含在途排队）；返回「队列跑完后是否处于已保存状态」。 */
  flush(): Promise<boolean>;
  isDirty(): boolean;
  /** 当前文档；「先保存再插入清单」需要拿到它。 */
  getDocument(): AnnotationDocument | null;
  /** 丢弃未保存的修改（放弃更改并关闭）。 */
  discard(): void;
  /** 组件卸载时调用：把未保存的文档交给队列，不再等待结果。 */
  dispose(): void;
}

/**
 * 标注保存的状态机：debounce + 单飞队列。
 * 关闭面板时 `flush()` 会等待在途保存，失败时保持 dirty，避免「点了关闭就丢」。
 */
export function createAnnotationSaver({
  save,
  delay = 800,
  onStatus,
}: {
  save(document: AnnotationDocument): Promise<void>;
  delay?: number;
  onStatus?(status: 'saving' | 'saved' | 'error'): void;
}): AnnotationSaver {
  let latest: AnnotationDocument | null = null;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queue: Promise<boolean> = Promise.resolve(true);
  let lastOk = true;

  const flush = (): Promise<boolean> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const value = latest;
    if (!dirty || !value) return queue.then(() => lastOk);
    dirty = false;
    onStatus?.('saving');
    queue = queue.then(async () => {
      try {
        await save(value);
        // 期间又改过文档时保持 dirty，避免把新改动误标为已保存。
        if (latest === value) dirty = false;
        lastOk = true;
        onStatus?.('saved');
        return true;
      } catch (error) {
        console.warn('标注保存失败', error);
        dirty = true;
        lastOk = false;
        onStatus?.('error');
        return false;
      }
    });
    return queue;
  };

  return {
    set(document) {
      latest = document;
      dirty = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flush(), delay);
    },
    flush,
    isDirty: () => dirty,
    getDocument: () => latest,
    discard() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      latest = null;
      dirty = false;
    },
    dispose() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (dirty) void flush();
    },
  };
}
