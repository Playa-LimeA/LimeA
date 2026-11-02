export interface CanvasVectorShape {
  id: string;
  kind: 'line' | 'ellipse' | 'rectangle';
  x: number;
  y: number;
  width: number;
  height: number;
  points: number[];
  color: string;
  fill: string;
  strokeWidth: number;
}
/** Fixed fill pixels, stored as ordered, non-overlapping [y, xStart, xEnd] rows. */
export interface CanvasFillShape {
  id: string;
  kind: 'fill';
  color: string;
  spans: number[];
}
export type CanvasShape = CanvasVectorShape | CanvasFillShape;
export type CanvasInteraction = 'stroke' | 'stroke-end' | 'erase' | 'fill' | 'undo' | 'redo';
export interface CanvasDocument {
  version: 1;
  shapes: CanvasShape[];
}
export interface CanvasEditor {
  setDocument(document: CanvasDocument): void;
  getDocument(): CanvasDocument;
  setReadOnly(value: boolean): void;
  snapshot(): { dataUrl: string; width: number; height: number };
  destroy(): void;
}
export interface CanvasService {
  mount(
    container: HTMLElement,
    options: {
      document: CanvasDocument;
      readOnly: boolean;
      language: string;
      onChange(document: CanvasDocument): void;
      onInteraction?(event: CanvasInteraction): void;
    },
  ): Promise<CanvasEditor>;
}
