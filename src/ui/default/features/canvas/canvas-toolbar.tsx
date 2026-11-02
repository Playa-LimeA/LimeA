import { Circle, Eraser, PaintBucket, Pencil, Redo2, Square, Undo2 } from 'lucide-react';
import type { CanvasVectorShape } from '@limea/plugin-api/canvas';
import { Slider } from '../../components/ui/slider';

type DrawingTool = CanvasVectorShape['kind'] | 'eraser' | 'bucket';

export function CanvasToolbar({
  chinese,
  tool,
  ink,
  width,
  canUndo,
  canRedo,
  onTool,
  onInk,
  onWidth,
  onUndo,
  onRedo,
}: {
  chinese: boolean;
  tool: DrawingTool;
  ink: string;
  width: number;
  canUndo: boolean;
  canRedo: boolean;
  onTool(tool: DrawingTool): void;
  onInk(color: string): void;
  onWidth(width: number): void;
  onUndo(): void;
  onRedo(): void;
}) {
  return (
    <>
      <div className="canvas-tool-group">
        {(
          [
            ['line', '画笔', 'Pen', Pencil],
            ['ellipse', '圆形', 'Ellipse', Circle],
            ['rectangle', '方框', 'Box', Square],
            ['eraser', '橡皮', 'Eraser', Eraser],
            ['bucket', '颜料桶', 'Fill', PaintBucket],
          ] as const
        ).map(([value, zh, en, Icon]) => (
          <button
            key={value}
            type="button"
            aria-label={chinese ? zh : en}
            title={chinese ? zh : en}
            aria-pressed={tool === value}
            onClick={() => onTool(value)}
          >
            <Icon size={18} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="canvas-tool-group canvas-history">
        <button
          type="button"
          aria-label={chinese ? '撤销' : 'Undo'}
          title={`${chinese ? '撤销' : 'Undo'} (Ctrl+Z)`}
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Undo2 size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={chinese ? '重做' : 'Redo'}
          title={`${chinese ? '重做' : 'Redo'} (Ctrl+Y)`}
          disabled={!canRedo}
          onClick={onRedo}
        >
          <Redo2 size={18} aria-hidden="true" />
        </button>
      </div>
      <input
        type="color"
        aria-label={chinese ? '画笔颜色' : 'Pen color'}
        title={chinese ? '画笔颜色' : 'Pen color'}
        value={ink}
        onChange={(event) => onInk(event.target.value)}
      />
      <div className="canvas-width">
        <Slider
          aria-label={chinese ? '笔画粗细' : 'Stroke width'}
          min={1}
          max={24}
          step={1}
          value={[width]}
          onValueChange={([value]) => onWidth(value!)}
        />
        <output aria-hidden="true">{width} px</output>
      </div>
    </>
  );
}
