import Konva from 'konva';
import type {
  AnnotationDocument,
  AnnotationItem,
} from '../../../../shared/contracts/image-annotation';
import { boxFromPoints, hitTest, nextAnnotationIndex, pointToRatio } from './geometry';
import { restoreDocument } from './annotation-history';

export interface AnnotatorHandle {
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
  image: { url: string; width: number; height: number };
  document: AnnotationDocument;
  onChange(document: AnnotationDocument): void;
  onSelectionChange(id: string | null): void;
}

const ACCENT = '#1D9E75';

/**
 * 首版标注编辑器：背景图 + 矩形框 + 序号徽标，坐标一律以图片宽高为基准归一。
 * 不改动插件画布（`canvas-editor.ts`），两边只共享 Konva 这个库。
 */
export function mountAnnotator(container: HTMLDivElement, options: Options): AnnotatorHandle {
  const document_ = { current: options.document };
  const stage = new Konva.Stage({ container, width: 1, height: 1 });
  const layer = new Konva.Layer();
  stage.add(layer);
  const background = new Konva.Image({ image: undefined, listening: false });
  layer.add(background);
  const draft = new Konva.Rect({
    stroke: ACCENT,
    strokeWidth: 2,
    dash: [6, 4],
    fill: 'rgba(29,158,117,0.12)',
    visible: false,
    listening: false,
  });
  layer.add(draft);
  const image = new Image();
  let loaded = false;
  let selected: string | null = null;
  let undoStack: AnnotationDocument[] = [];
  let redoStack: AnnotationDocument[] = [];
  let frame = { x: 0, y: 0, width: 1, height: 1 };
  let origin: { x: number; y: number } | null = null;

  const fit = () => {
    const width = Math.max(1, container.clientWidth);
    const ratio = options.image.height / Math.max(1, options.image.width);
    // 竖图不能顶掉备注列表：高度按窗口可用空间封顶，图片在框内等比留白。
    const ceiling = Math.max(200, Math.round((globalThis.innerHeight || 800) * 0.5));
    const height = Math.min(Math.max(200, Math.round(width * ratio)), ceiling);
    stage.size({ width, height });
    const scale = Math.min(width / options.image.width, height / options.image.height);
    frame = {
      x: (width - options.image.width * scale) / 2,
      y: (height - options.image.height * scale) / 2,
      width: options.image.width * scale,
      height: options.image.height * scale,
    };
    background.setAttrs({
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      image: loaded ? image : undefined,
    });
    render();
  };

  const boxNode = (item: AnnotationItem) =>
    new Konva.Rect({
      id: item.id,
      x: frame.x + item.box.x * frame.width,
      y: frame.y + item.box.y * frame.height,
      width: item.box.width * frame.width,
      height: item.box.height * frame.height,
      stroke: item.id === selected ? '#E24B4A' : ACCENT,
      strokeWidth: item.id === selected ? 3 : 2,
      fill: 'rgba(29,158,117,0.10)',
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
      listening: false,
    }).add(
      new Konva.Circle({ radius: 11, fill: item.id === selected ? '#E24B4A' : ACCENT }),
      new Konva.Text({
        text: String(item.index),
        fontSize: 12,
        fontFamily: 'sans-serif',
        fill: '#FFFFFF',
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

  image.onload = () => {
    loaded = true;
    fit();
  };
  image.src = options.image.url;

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
    if (event.evt.button > 0) return;
    const point = pointer();
    if (!point) return;
    const hit = hitTest(point, document_.current.items);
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
    if (!origin) return;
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
  stage.on('pointerleave', finish);

  const observer = new ResizeObserver(fit);
  observer.observe(container);
  fit();

  return {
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
      if (!selected) return;
      const items = document_.current.items.filter((item) => item.id !== selected);
      selected = null;
      options.onSelectionChange(null);
      commit({ ...document_.current, items });
    },
    undo() {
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
      const items = document_.current.items.map((item) =>
        item.id === id ? { ...item, note } : item,
      );
      document_.current = { ...document_.current, items };
      options.onChange(structuredClone(document_.current));
    },
    remove(id) {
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
      image.onload = null;
      stage.destroy();
    },
  };
}
