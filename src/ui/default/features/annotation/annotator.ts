import Konva from 'konva';
import type {
  AnnotationDocument,
  AnnotationItem,
} from '../../../../shared/contracts/image-annotation';
import { boxFromPoints, hitTest, nextAnnotationIndex, pointToRatio } from './geometry';
import { restoreDocument } from './annotation-history';
import type { ImageViewportFrame } from '../../components/image-viewport';

export interface AnnotatorHandle {
  setFrame(frame: ImageViewportFrame): void;
  setEnabled(enabled: boolean): void;
  setDocument(document: AnnotationDocument): void;
  getDocument(): AnnotationDocument;
  select(id: string | null): void;
  removeSelected(): void;
  undo(): void;
  redo(): void;
  setNote(id: string, note: string): void;
  remove(id: string): void;
  destroy(): void;
}

interface Options {
  frame: ImageViewportFrame;
  document: AnnotationDocument;
  onChange(document: AnnotationDocument): void;
  onSelectionChange(id: string | null): void;
}

/**
 * 透明标注层：与图片共享视口坐标，只为可见区域分配画布。
 * 不改动插件画布（`canvas-editor.ts`），两边只共享 Konva 这个库。
 */
export function mountAnnotator(container: HTMLDivElement, options: Options): AnnotatorHandle {
  const document_ = { current: options.document };
  const stage = new Konva.Stage({ container, width: 1, height: 1 });
  const layer = new Konva.Layer();
  stage.add(layer);
  let accent = '',
    badgeFill = '',
    onAccent = '';
  const readPalette = () => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--primary-ink)';
    probe.style.backgroundColor = 'var(--primary)';
    probe.style.borderColor = 'var(--primary-foreground)';
    container.append(probe);
    const style = getComputedStyle(probe);
    accent = style.color;
    badgeFill = style.backgroundColor;
    onAccent = style.borderTopColor;
    probe.remove();
  };
  readPalette();
  const draft = new Konva.Rect({
    stroke: accent,
    strokeWidth: 2,
    dash: [6, 4],
    visible: false,
    listening: false,
  });
  layer.add(draft);
  let enabled = false;
  let selected: string | null = null;
  let undoStack: AnnotationDocument[] = [];
  let redoStack: AnnotationDocument[] = [];
  let frame = options.frame;
  let origin: { x: number; y: number } | null = null;

  const boxNode = (item: AnnotationItem) =>
    new Konva.Rect({
      id: item.id,
      x: frame.x + item.box.x * frame.width,
      y: frame.y + item.box.y * frame.height,
      width: item.box.width * frame.width,
      height: item.box.height * frame.height,
      stroke: accent,
      strokeWidth: item.id === selected ? 2 : 1,
      opacity: item.id === selected ? 1 : 0.65,
      cornerRadius: 2,
      name: 'annotation-box',
    });

  const badgeNode = (item: AnnotationItem) => {
    const radius = 11;
    const left = frame.x + item.box.x * frame.width;
    const top = frame.y + item.box.y * frame.height;
    return new Konva.Group({
      x: Math.min(frame.x + frame.width - radius, Math.max(frame.x + radius, left)),
      y: Math.min(frame.y + frame.height - radius, Math.max(frame.y + radius, top)),
      annotationId: item.id,
    }).add(
      new Konva.Circle({ radius: 11, fill: badgeFill, opacity: item.id === selected ? 1 : 0.8 }),
      new Konva.Text({
        text: String(item.index),
        fontSize: 12,
        fontFamily: 'sans-serif',
        fill: onAccent,
        width: 22,
        height: 22,
        offsetX: 11,
        offsetY: 11,
        align: 'center',
        verticalAlign: 'middle',
      }),
    );
  };

  function render() {
    for (const node of layer.find('.annotation-box')) node.destroy();
    for (const node of layer.find('.annotation-badge')) node.destroy();
    for (const item of document_.current.items) {
      layer.add(boxNode(item));
      const badge = badgeNode(item);
      badge.name('annotation-badge');
      layer.add(badge);
    }
    layer.batchDraw();
  }

  function commit(next: AnnotationDocument) {
    undoStack.push(structuredClone(document_.current));
    if (undoStack.length > 50) undoStack.shift();
    redoStack = [];
    document_.current = next;
    render();
    options.onChange(structuredClone(next));
  }

  const pointer = () => {
    const position = stage.getPointerPosition();
    if (!position || frame.width <= 0 || frame.height <= 0) return null;
    const raw = {
      x: (position.x - frame.x) / frame.width,
      y: (position.y - frame.y) / frame.height,
    };
    // 指针移出图片时不继续画框；归一化函数会钳制，所以边界要在钳制之前判断。
    if (raw.x < 0 || raw.x > 1 || raw.y < 0 || raw.y > 1) return null;
    return pointToRatio(
      { x: position.x - frame.x, y: position.y - frame.y },
      { width: frame.width, height: frame.height },
    );
  };

  stage.on('pointerdown', (event) => {
    if (!enabled || event.evt.button > 0) return;
    const point = pointer();
    if (!point) return;
    const badgeId = event.target.getParent()?.getAttr('annotationId') as string | undefined;
    const hit = badgeId ?? hitTest(point, document_.current.items);
    if (hit) {
      selected = hit;
      options.onSelectionChange(hit);
      render();
      return;
    }
    selected = null;
    options.onSelectionChange(null);
    origin = point;
    draft.setAttrs({
      x: frame.x + point.x * frame.width,
      y: frame.y + point.y * frame.height,
      width: 0,
      height: 0,
      visible: true,
    });
    render();
  });

  stage.on('pointermove', () => {
    if (!origin) return;
    const point = pointer();
    if (!point) return;
    const box = boxFromPoints(origin, point);
    draft.setAttrs({
      x: frame.x + box.x * frame.width,
      y: frame.y + box.y * frame.height,
      width: box.width * frame.width,
      height: box.height * frame.height,
    });
    layer.batchDraw();
  });

  const finish = () => {
    if (!origin || !enabled) return;
    const point = pointer();
    const start = origin;
    origin = null;
    draft.visible(false);
    if (!point) return render();
    const box = boxFromPoints(start, point);
    if (box.width < 0.002 || box.height < 0.002) return render();
    const items = document_.current.items;
    // 契约上限 64：到顶后不再新建，避免保存必然失败把用户卡在面板里。
    if (items.length >= 64) return render();
    // nextIndex 是文档级单调计数器：删除留下的空洞不复用，重开也不会回退。
    const index = Math.max(document_.current.nextIndex, nextAnnotationIndex(items));
    const item: AnnotationItem = {
      id: crypto.randomUUID(),
      index,
      createdAt: Date.now(),
      kind: 'rect',
      box,
    };
    commit({
      ...document_.current,
      nextIndex: index + 1,
      items: [...items, item],
    });
    selected = item.id;
    options.onSelectionChange(item.id);
    render();
  };

  stage.on('pointerup', finish);
  const cancel = () => {
    origin = null;
    draft.visible(false);
    layer.batchDraw();
  };
  stage.on('pointerleave pointercancel', cancel);
  const observer = new MutationObserver(() => {
    readPalette();
    draft.stroke(accent);
    render();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'data-theme', 'data-scrapbook'],
  });
  stage.size({
    width: Math.max(1, frame.viewportWidth),
    height: Math.max(1, frame.viewportHeight),
  });
  render();

  return {
    setFrame(value) {
      if (
        frame.x === value.x &&
        frame.y === value.y &&
        frame.width === value.width &&
        frame.height === value.height &&
        frame.viewportWidth === value.viewportWidth &&
        frame.viewportHeight === value.viewportHeight
      )
        return;
      cancel();
      frame = value;
      stage.size({
        width: Math.max(1, frame.viewportWidth),
        height: Math.max(1, frame.viewportHeight),
      });
      render();
    },
    setEnabled(value) {
      enabled = value;
      if (!value) cancel();
    },
    setDocument(value) {
      document_.current = value;
      selected = null;
      undoStack = [];
      redoStack = [];
      render();
    },
    getDocument() {
      return structuredClone(document_.current);
    },
    select(id) {
      selected = id;
      options.onSelectionChange(id);
      render();
    },
    removeSelected() {
      if (!enabled || !selected) return;
      const items = document_.current.items.filter((item) => item.id !== selected);
      selected = null;
      options.onSelectionChange(null);
      commit({ ...document_.current, items });
    },
    undo() {
      if (!enabled) return;
      const previous = undoStack.pop();
      if (!previous) return;
      redoStack.push(structuredClone(document_.current));
      document_.current = restoreDocument(document_.current, previous);
      selected = null;
      options.onSelectionChange(null);
      render();
      options.onChange(structuredClone(document_.current));
    },
    redo() {
      if (!enabled) return;
      const next = redoStack.pop();
      if (!next) return;
      undoStack.push(structuredClone(document_.current));
      document_.current = restoreDocument(document_.current, next);
      selected = null;
      options.onSelectionChange(null);
      render();
      options.onChange(structuredClone(document_.current));
    },
    setNote(id, note) {
      if (!enabled) return;
      const items = document_.current.items.map((item) =>
        item.id === id ? { ...item, note } : item,
      );
      document_.current = { ...document_.current, items };
      options.onChange(structuredClone(document_.current));
    },
    remove(id) {
      if (!enabled) return;
      const items = document_.current.items.filter((item) => item.id !== id);
      if (items.length === document_.current.items.length) return;
      if (selected === id) {
        selected = null;
        options.onSelectionChange(null);
      }
      commit({ ...document_.current, items });
    },
    destroy() {
      observer.disconnect();
      stage.destroy();
    },
  };
}
