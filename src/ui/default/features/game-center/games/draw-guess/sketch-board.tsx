import {
  Check,
  Circle,
  Eraser,
  PaintBucket,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasDocument } from '@limea/plugin-api/canvas';
import {
  mountGameCanvas,
  type CanvasControls,
  type DrawingTool,
  type GameCanvas,
} from '../../../canvas/canvas-editor';

/**
 * 你画我猜的画板：一张手账纸，工具竖排在左边的页边里，撤销、重做、清空在右下角。
 * 经典和接龙共用。能画的区域固定 4:3（800 × 600），AI 笔画、截图和回放都按这个尺寸。
 */

const SAVE_DELAY_MS = 1500;

/** 一点即用的颜色，最后一格打开系统取色器。 */
const SWATCHES = [
  '#222222',
  '#8a8580',
  '#ffffff',
  '#e5484d',
  '#f28c28',
  '#f5c518',
  '#2e9b62',
  '#2bb3a6',
  '#2f6fdb',
  '#8b5cf6',
  '#ff7eb6',
  '#8b5a2b',
] as const;

const WIDTHS = [2, 5, 10, 18] as const;

const TOOLS = [
  ['line', 'pen', Pencil],
  ['ellipse', 'ellipse', Circle],
  ['rectangle', 'box', Square],
  ['eraser', 'eraser', Eraser],
  ['bucket', 'fill', PaintBucket],
] as const satisfies readonly (readonly [DrawingTool, string, unknown])[];

const INITIAL: CanvasControls = {
  tool: 'line',
  ink: '#222222',
  width: 5,
  canUndo: false,
  canRedo: false,
  empty: true,
};

export interface SketchBoardHandle {
  snapshot(): string | undefined;
  getDocument(): CanvasDocument | undefined;
}

export function SketchBoard({
  readOnly,
  onChange,
  handle,
  layout,
  top,
  corner,
  onSubmit,
}: {
  readOnly: boolean;
  onChange: (document: CanvasDocument) => void;
  /** 截图和取画布内容用；卸载时清空。 */
  handle?: { current: SketchBoardHandle | undefined };
  /** full 铺满整个对局区；page 嵌在已有的纸面里。 */
  layout: 'full' | 'page';
  /** 页面顶部的题目条。 */
  top?: ReactNode;
  /** 左上角的计时卡片。 */
  corner?: ReactNode;
  /** 有时显示“画好了”的大勾。 */
  onSubmit?: () => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<GameCanvas>(undefined);
  const latest = useRef<CanvasDocument>({ version: 1, shapes: [] });
  const save = useRef(onChange);
  save.current = onChange;
  const [controls, setControls] = useState<CanvasControls>(INITIAL);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!host.current) return;
    let timer = 0;
    let pending: CanvasDocument | undefined;
    const flush = () => {
      if (pending) save.current(pending);
      pending = undefined;
    };
    // 每次挂载都用一个新的子节点：画板会在宿主上建影子根，同一节点不能建两次
    //（开发模式下效果会执行两次，语言切换也会重新挂载）。
    const mount = document.createElement('div');
    host.current.append(mount);
    const instance = mountGameCanvas(mount, {
      document: latest.current,
      readOnly: false,
      language: i18n.language,
      onChange: (next) => {
        latest.current = next;
        pending = next;
        window.clearTimeout(timer);
        timer = window.setTimeout(flush, SAVE_DELAY_MS);
      },
    });
    editor.current = instance;
    const unsubscribe = instance.subscribe(setControls);
    if (handle)
      handle.current = {
        snapshot: () => instance.snapshot().dataUrl,
        getDocument: () => instance.getDocument(),
      };
    return () => {
      window.clearTimeout(timer);
      flush();
      unsubscribe();
      if (handle) handle.current = undefined;
      editor.current = undefined;
      // 画板内部有自己的绘制循环，放到本次提交之后再卸载，避免同步卸载正在渲染的节点。
      window.setTimeout(() => {
        instance.destroy();
        mount.remove();
      });
    };
  }, [handle, i18n.language]);

  useEffect(() => {
    editor.current?.setReadOnly(readOnly);
    if (readOnly && editor.current) save.current(editor.current.getDocument());
  }, [readOnly]);

  const custom = !SWATCHES.includes(controls.ink as (typeof SWATCHES)[number]);

  return (
    <div className="dg-sketch" data-layout={layout} data-readonly={readOnly || undefined}>
      {corner && <div className="dg-sketch-corner">{corner}</div>}
      <aside
        aria-label={t('gameCenter.drawGuess.sketch.tools')}
        className="dg-sketch-rail"
        inert={readOnly}
        role="toolbar"
      >
        <div
          aria-label={t('gameCenter.drawGuess.sketch.width')}
          className="dg-sketch-group"
          role="radiogroup"
        >
          {WIDTHS.map((value) => (
            <button
              aria-checked={controls.width === value}
              aria-label={t('gameCenter.drawGuess.sketch.widthValue', { value })}
              className="dg-sketch-width"
              key={value}
              onClick={() => editor.current?.setWidth(value)}
              role="radio"
              title={t('gameCenter.drawGuess.sketch.widthValue', { value })}
              type="button"
            >
              <span style={{ '--dot': `${Math.min(20, value + 3)}px` } as CSSProperties} />
            </button>
          ))}
        </div>
        <hr />
        <div className="dg-sketch-group">
          {TOOLS.map(([value, key, Icon]) => (
            <button
              aria-label={t(`gameCenter.drawGuess.sketch.${key}`)}
              aria-pressed={controls.tool === value}
              className="dg-sketch-tool"
              key={value}
              onClick={() => editor.current?.setTool(value)}
              title={t(`gameCenter.drawGuess.sketch.${key}`)}
              type="button"
            >
              <Icon aria-hidden="true" size={20} strokeWidth={2.2} />
            </button>
          ))}
        </div>
        <hr />
        <div
          aria-label={t('gameCenter.drawGuess.sketch.color')}
          className="dg-sketch-swatches"
          role="radiogroup"
        >
          {SWATCHES.map((color) => (
            <button
              aria-checked={controls.ink === color}
              aria-label={color}
              className="dg-sketch-swatch"
              key={color}
              onClick={() => editor.current?.setInk(color)}
              role="radio"
              style={{ '--swatch': color } as CSSProperties}
              title={color}
              type="button"
            />
          ))}
          <button
            aria-checked={custom}
            aria-label={t('gameCenter.drawGuess.sketch.customColor')}
            className="dg-sketch-swatch dg-sketch-custom"
            onClick={() => picker.current?.click()}
            role="radio"
            style={{ '--swatch': controls.ink } as CSSProperties}
            title={t('gameCenter.drawGuess.sketch.customColor')}
            type="button"
          />
          <input
            aria-hidden="true"
            className="dg-sketch-picker"
            onChange={(event) => editor.current?.setInk(event.target.value)}
            ref={picker}
            tabIndex={-1}
            type="color"
            value={controls.ink}
          />
        </div>
      </aside>

      {top && <div className="dg-sketch-top">{top}</div>}
      <div className="dg-sketch-page">
        <div className="dg-sketch-sheet">
          <div className="dg-editor" ref={host} />
        </div>
      </div>

      <div className="dg-sketch-actions" inert={readOnly}>
        <div className="dg-sketch-history">
          <button
            aria-label={t('gameCenter.drawGuess.sketch.undo')}
            disabled={!controls.canUndo}
            onClick={() => editor.current?.undo()}
            title={`${t('gameCenter.drawGuess.sketch.undo')} (Ctrl+Z)`}
            type="button"
          >
            <Undo2 aria-hidden="true" size={20} strokeWidth={2.2} />
          </button>
          <button
            aria-label={t('gameCenter.drawGuess.sketch.redo')}
            disabled={!controls.canRedo}
            onClick={() => editor.current?.redo()}
            title={`${t('gameCenter.drawGuess.sketch.redo')} (Ctrl+Y)`}
            type="button"
          >
            <Redo2 aria-hidden="true" size={20} strokeWidth={2.2} />
          </button>
          <button
            aria-label={t('gameCenter.drawGuess.sketch.clear')}
            className="dg-sketch-clear"
            disabled={controls.empty}
            onClick={() => editor.current?.clear()}
            title={t('gameCenter.drawGuess.sketch.clear')}
            type="button"
          >
            <Trash2 aria-hidden="true" size={20} strokeWidth={2.2} />
          </button>
        </div>
        {onSubmit && (
          <button
            aria-label={t('gameCenter.drawGuess.chain.doneDrawing')}
            className="dg-sketch-submit"
            onClick={onSubmit}
            title={t('gameCenter.drawGuess.chain.doneDrawing')}
            type="button"
          >
            <Check aria-hidden="true" size={34} strokeWidth={3} />
          </button>
        )}
      </div>
    </div>
  );
}
