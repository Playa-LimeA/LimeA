import Konva from 'konva';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  CanvasEditor,
  CanvasService,
  CanvasDocument,
  CanvasVectorShape,
} from '@limea/plugin-api/canvas';
import { canvasDocumentSchema } from '../../../../shared/canvas';
import styles from './canvas-editor.css?inline';
import { CanvasToolbar } from './canvas-toolbar';
import { fillRegion } from './fill-region';

export type DrawingTool = CanvasVectorShape['kind'] | 'eraser' | 'bucket';

export interface CanvasControls {
  tool: DrawingTool;
  ink: string;
  width: number;
  canUndo: boolean;
  canRedo: boolean;
  empty: boolean;
}

/**
 * 游戏用的画板：没有内置工具栏，由外面自己画工具栏，通过这些方法控制。
 * 只在应用内部使用，插件拿到的 CanvasEditor 接口不变。
 */
export interface GameCanvas extends CanvasEditor {
  controls(): CanvasControls;
  subscribe(listener: (controls: CanvasControls) => void): () => void;
  setTool(tool: DrawingTool): void;
  setInk(color: string): void;
  setWidth(width: number): void;
  undo(): void;
  redo(): void;
  /** 清空整幅画，可以撤销。 */
  clear(): void;
}

type CanvasOptions = Parameters<CanvasService['mount']>[1];

/** Shared drawing surface, independent of game rounds, answers and model scheduling. */
export function mountCanvas(container: HTMLElement, options: CanvasOptions): CanvasEditor {
  return createCanvas(container, options, true);
}

/** 没有内置工具栏的画板，工具栏由调用方绘制。 */
export function mountGameCanvas(container: HTMLElement, options: CanvasOptions): GameCanvas {
  return createCanvas(container, options, false);
}

function createCanvas(
  container: HTMLElement,
  options: CanvasOptions,
  withToolbar: boolean,
): GameCanvas {
  const shadow = container.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = styles;
  const root = document.createElement('section');
  root.className = withToolbar ? 'canvas-editor' : 'canvas-editor canvas-editor-bare';
  const toolbar = document.createElement('div');
  toolbar.className = 'canvas-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  const surface = document.createElement('div');
  surface.className = 'canvas-surface';
  surface.tabIndex = 0;
  surface.setAttribute('role', 'img');
  const chinese = options.language.startsWith('zh');
  surface.setAttribute('aria-label', chinese ? '画板，800 × 600' : 'Drawing canvas, 800 × 600');
  if (withToolbar) root.append(toolbar, surface);
  else root.append(surface);
  shadow.append(style, root);
  let scene = canvasDocumentSchema.parse(options.document),
    readOnly = options.readOnly;
  let tool: DrawingTool = 'line',
    ink = '#222222',
    width = 4;
  let draft: CanvasVectorShape | null = null,
    disposed = false,
    dirty = false;
  let undo: CanvasDocument[] = [],
    redo: CanvasDocument[] = [];
  const toolbarRoot = withToolbar ? createRoot(toolbar) : undefined;
  const listeners = new Set<(controls: CanvasControls) => void>();
  const controls = (): CanvasControls => ({
    tool,
    ink,
    width,
    canUndo: !readOnly && Boolean(undo.length),
    canRedo: !readOnly && Boolean(redo.length),
    empty: scene.shapes.length === 0,
  });
  function undoChange() {
    if (readOnly) return;
    finish();
    const previous = undo.pop();
    if (!previous) return;
    redo.push(structuredClone(scene));
    scene = previous;
    render();
    changed();
    options.onInteraction?.('undo');
  }
  function redoChange() {
    if (readOnly) return;
    finish();
    const next = redo.pop();
    if (!next) return;
    undo.push(structuredClone(scene));
    scene = next;
    render();
    changed();
    options.onInteraction?.('redo');
  }
  root.addEventListener('keydown', (event) => {
    if (readOnly || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    if (
      event
        .composedPath()
        .some(
          (node) =>
            node instanceof HTMLElement &&
            (node.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)),
        )
    )
      return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'y' || event.shiftKey) redoChange();
    else undoChange();
  });
  const stage = new Konva.Stage({ container: surface, width: 800, height: 600 });
  const layer = new Konva.Layer();
  stage.add(layer);
  function syncControls() {
    if (disposed) return;
    surface.style.cursor = readOnly ? 'default' : 'crosshair';
    if (!toolbarRoot) {
      const current = controls();
      for (const listener of listeners) listener(current);
      return;
    }
    toolbar.inert = readOnly;
    toolbar.hidden = readOnly;
    toolbarRoot.render(
      createElement(CanvasToolbar, {
        chinese,
        tool,
        ink,
        width,
        canUndo: !readOnly && Boolean(undo.length),
        canRedo: !readOnly && Boolean(redo.length),
        onTool(value) {
          tool = value;
          syncControls();
        },
        onInk(value) {
          ink = value;
          syncControls();
        },
        onWidth(value) {
          width = value;
          syncControls();
        },
        onUndo: undoChange,
        onRedo: redoChange,
      }),
    );
  }
  function render() {
    if (disposed) return;
    layer.destroyChildren();
    layer.add(new Konva.Rect({ width: 800, height: 600, fill: '#ffffff', listening: false }));
    for (const shape of [...scene.shapes, ...(draft ? [draft] : [])]) {
      if (shape.kind === 'fill') {
        layer.add(
          new Konva.Shape({
            id: shape.id,
            fill: shape.color,
            sceneFunc(context, node) {
              context.beginPath();
              for (let i = 0; i < shape.spans.length; i += 3)
                context.rect(
                  shape.spans[i + 1]!,
                  shape.spans[i]!,
                  shape.spans[i + 2]! - shape.spans[i + 1]! + 1,
                  1,
                );
              context.fillStrokeShape(node);
            },
          }),
        );
        continue;
      }
      const common = {
        id: shape.id,
        stroke: shape.color,
        fill: shape.fill,
        strokeWidth: shape.strokeWidth,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
        hitStrokeWidth: 18,
      };
      layer.add(
        shape.kind === 'line'
          ? new Konva.Line({ ...common, points: shape.points })
          : shape.kind === 'ellipse'
            ? new Konva.Ellipse({
                ...common,
                x: shape.x + shape.width / 2,
                y: shape.y + shape.height / 2,
                radiusX: shape.width / 2,
                radiusY: shape.height / 2,
              })
            : new Konva.Rect({
                ...common,
                x: shape.x,
                y: shape.y,
                width: shape.width,
                height: shape.height,
              }),
      );
    }
    layer.batchDraw();
    syncControls();
  }
  function changed() {
    syncControls();
    options.onChange(structuredClone(scene));
  }
  const remember = () => {
    undo.push(structuredClone(scene));
    if (undo.length > 30) undo.shift();
    redo = [];
  };
  const point = () => {
    const p = stage.getPointerPosition();
    return p
      ? {
          x: Math.max(0, Math.min(800, p.x / stage.scaleX())),
          y: Math.max(0, Math.min(600, p.y / stage.scaleY())),
        }
      : null;
  };
  let origin = { x: 0, y: 0 };
  let previewAt = 0;
  const erase = (target: Konva.Node) => {
    const id = target.id();
    if (!scene.shapes.some((s) => s.id === id)) return;
    if (!dirty) remember();
    dirty = true;
    scene.shapes = scene.shapes.filter((s) => s.id !== id);
    options.onInteraction?.('erase');
    render();
  };
  stage.on('pointerdown', (event) => {
    if (readOnly || event.evt.button > 0) return;
    const p = point();
    if (!p) return;
    origin = p;
    dirty = false;
    surface.focus({ preventScroll: true });
    // Keep captured moves bubbling through Konva's content element.
    (event.evt.target as Element).setPointerCapture(event.evt.pointerId);
    if (tool === 'eraser') {
      erase(event.target);
      return;
    }
    if (scene.shapes.length >= 512) return;
    if (tool === 'bucket') {
      layer.draw();
      const canvas = stage.toCanvas({ pixelRatio: 800 / Math.max(1, stage.width()) });
      const pixels = canvas
        .getContext('2d', { willReadFrequently: true })!
        .getImageData(0, 0, 800, 600);
      const spans = fillRegion(pixels, p.x, p.y, ink);
      if (!spans.length) return;
      const candidate = canvasDocumentSchema.safeParse({
        version: 1,
        shapes: [...scene.shapes, { id: crypto.randomUUID(), kind: 'fill', color: ink, spans }],
      });
      if (!candidate.success) return;
      remember();
      scene = candidate.data;
      render();
      changed();
      options.onInteraction?.('fill');
      return;
    }
    draft = {
      id: crypto.randomUUID(),
      kind: tool,
      x: p.x,
      y: p.y,
      width: 0,
      height: 0,
      points: tool === 'line' ? [p.x, p.y, Math.min(800, p.x + 0.01), p.y] : [],
      color: ink,
      fill: 'transparent',
      strokeWidth: width,
    };
    render();
  });
  stage.on('pointermove', (event) => {
    if (readOnly || !event.evt.buttons) return;
    const p = point();
    if (!p) return;
    if (tool === 'eraser') {
      erase(stage.getIntersection(stage.getPointerPosition()!) ?? stage);
      return;
    }
    if (!draft) return;
    if (draft.kind === 'line') options.onInteraction?.('stroke');
    if (draft.kind === 'line') {
      if (draft.points.length < 4094) draft.points.push(p.x, p.y);
    } else {
      draft.x = Math.min(origin.x, p.x);
      draft.y = Math.min(origin.y, p.y);
      draft.width = Math.abs(p.x - origin.x);
      draft.height = Math.abs(p.y - origin.y);
    }
    render();
    if (performance.now() - previewAt >= 750) {
      previewAt = performance.now();
      options.onChange(structuredClone({ version: 1, shapes: [...scene.shapes, draft] }));
    }
  });
  function finish() {
    options.onInteraction?.('stroke-end');
    if (draft) {
      remember();
      scene.shapes.push(draft);
      draft = null;
      dirty = true;
    }
    if (dirty) {
      dirty = false;
      render();
      changed();
    }
  }
  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', finish);
  const observer = new ResizeObserver(() => {
    const w = Math.max(1, surface.clientWidth);
    stage.width(w);
    stage.height(w * 0.75);
    stage.scale({ x: w / 800, y: w / 800 });
    stage.batchDraw();
  });
  observer.observe(surface);
  render();
  function clearAll() {
    if (readOnly) return;
    finish();
    if (scene.shapes.length === 0) return;
    remember();
    scene = { version: 1, shapes: [] };
    render();
    changed();
  }
  return {
    controls,
    subscribe(listener) {
      listeners.add(listener);
      listener(controls());
      return () => listeners.delete(listener);
    },
    setTool(value) {
      tool = value;
      syncControls();
    },
    setInk(value) {
      if (/^#[0-9a-fA-F]{6}$/.test(value)) ink = value.toLowerCase();
      syncControls();
    },
    setWidth(value) {
      width = Math.max(1, Math.min(24, Math.round(value)));
      syncControls();
    },
    undo: undoChange,
    redo: redoChange,
    clear: clearAll,
    setDocument(value) {
      if (disposed) return;
      scene = canvasDocumentSchema.parse(value);
      draft = null;
      undo = [];
      redo = [];
      render();
    },
    getDocument() {
      return structuredClone(scene);
    },
    setReadOnly(value) {
      if (disposed) return;
      if (value && !readOnly) finish();
      if (value) options.onInteraction?.('stroke-end');
      readOnly = value;
      syncControls();
    },
    snapshot() {
      if (disposed) throw new Error('canvas-disposed');
      layer.draw();
      return {
        dataUrl: stage.toDataURL({ pixelRatio: 800 / Math.max(1, stage.width()) }),
        width: 800,
        height: 600,
      };
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      options.onInteraction?.('stroke-end');
      observer.disconnect();
      listeners.clear();
      toolbarRoot?.unmount();
      stage.destroy();
      shadow.replaceChildren();
    },
  };
}
