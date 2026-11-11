import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { AnnotationDocument } from '../../../../shared/contracts/image-annotation';
import type { ImageViewportFrame } from '../../components/image-viewport';
import { mountAnnotator, type AnnotatorHandle } from './annotator';

export function AnnotationCanvas({
  initialDocument,
  frame,
  enabled,
  visible,
  editorRef,
  onChange,
  onSelectionChange,
}: {
  initialDocument: AnnotationDocument;
  frame: ImageViewportFrame;
  enabled: boolean;
  visible: boolean;
  editorRef: RefObject<AnnotatorHandle | null>;
  onChange: (value: AnnotationDocument) => void;
  onSelectionChange: (id: string | null) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const initialFrame = useRef(frame);
  useLayoutEffect(() => {
    if (!surface.current) return;
    const editor = mountAnnotator(surface.current, {
      frame: initialFrame.current,
      document: initialDocument,
      onChange,
      onSelectionChange,
    });
    editorRef.current = editor;
    return () => {
      editor.destroy();
      editorRef.current = null;
    };
  }, [initialDocument, editorRef, onChange, onSelectionChange]);
  useLayoutEffect(() => {
    editorRef.current?.setFrame(frame);
    editorRef.current?.setEnabled(enabled);
  }, [frame, enabled, editorRef]);
  return (
    <div
      ref={surface}
      className="annotation-surface"
      aria-hidden="true"
      style={{
        visibility: visible ? 'visible' : 'hidden',
        pointerEvents: enabled ? 'auto' : 'none',
      }}
    />
  );
}
