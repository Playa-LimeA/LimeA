import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import { useTranslation } from 'react-i18next';
import type { PreviewImage } from '../../../shared/contracts/local-images';
import { ImageZoomControl } from './image-zoom-control';
import { stepImageZoom, type ImageViewportFrame } from './image-viewport';
import { useImageViewport } from './use-image-viewport';
import './image-viewer.css';

export interface ImageViewerHandle {
  freezeView(): void;
}

export function ImageViewer({
  image,
  name,
  actions,
  annotating = false,
  renderOverlay,
  drawer,
  drawerVisible = false,
  drawerExpanded = true,
  handleRef,
}: {
  image: PreviewImage;
  name: string;
  actions?: ReactNode;
  annotating?: boolean;
  renderOverlay?: (frame: ImageViewportFrame, panning: boolean) => ReactNode;
  drawer?: ReactNode;
  drawerVisible?: boolean;
  drawerExpanded?: boolean;
  handleRef?: React.RefObject<ImageViewerHandle | null>;
}) {
  const { t } = useTranslation('shell');
  const view = useImageViewport(image);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [space, setSpace] = useState(false);
  const [failed, setFailed] = useState(false);
  const drawerRef = usePanelRef();
  const drawerHeight = useRef(220);
  const hasDrawer = Boolean(drawer);
  useLayoutEffect(() => {
    if (handleRef) handleRef.current = { freezeView: view.freeze };
    return () => {
      if (handleRef) handleRef.current = null;
    };
  });
  useLayoutEffect(() => {
    if (!hasDrawer) return;
    drawerRef.current?.resize(!drawerVisible ? 0 : drawerExpanded ? drawerHeight.current : 48);
  }, [drawerVisible, drawerExpanded, drawerRef, hasDrawer]);
  useEffect(() => {
    const release = () => {
      setSpace(false);
      drag.current = null;
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.code === 'Space') release();
    };
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', release);
    };
  }, []);
  const { frame } = view;
  const canvas = (
    <div
      className="image-viewer-viewport"
      ref={view.viewport}
      tabIndex={0}
      role="region"
      aria-label={t('files.image.viewer')}
      data-annotating={annotating && !space}
      onScroll={view.syncScroll}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
        if (event.code === 'Space') {
          event.preventDefault();
          setSpace(true);
        } else if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          view.changeZoom(stepImageZoom(view.scale, 1));
        } else if (event.key === '-') {
          event.preventDefault();
          view.changeZoom(stepImageZoom(view.scale, -1));
        } else if (event.key === '0') {
          event.preventDefault();
          view.changeZoom(null);
        } else if (event.key === '1') {
          event.preventDefault();
          view.changeZoom(1);
        }
      }}
      onBlur={() => {
        setSpace(false);
        drag.current = null;
      }}
      onPointerDownCapture={(event) => {
        const node = event.currentTarget;
        const bounds = node.getBoundingClientRect();
        if (
          event.clientX >= bounds.left + node.clientWidth ||
          event.clientY >= bounds.top + node.clientHeight
        )
          return;
        node.focus({ preventScroll: true });
        if (event.button !== 0 && event.button !== 1) return;
        if (annotating && !space && event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          left: node.scrollLeft,
          top: node.scrollTop,
        };
        node.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        event.currentTarget.scrollLeft = start.left + start.x - event.clientX;
        event.currentTarget.scrollTop = start.top + start.y - event.clientY;
        view.syncScroll();
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      {failed ? (
        <p role="status">{t('files.image.unavailable')}</p>
      ) : (
        <div
          className="image-viewer-stage"
          style={{ width: frame.width + 32, height: frame.height + 32 }}
        >
          <img
            src={image.dataUrl}
            alt={name}
            width={frame.width}
            height={frame.height}
            draggable={false}
            onError={() => setFailed(true)}
          />
          {renderOverlay && (
            <div
              className="image-viewer-overlay"
              style={{
                left: frame.scrollLeft,
                top: frame.scrollTop,
                width: frame.viewportWidth,
                height: frame.viewportHeight,
              }}
            >
              {renderOverlay(frame, space)}
            </div>
          )}
        </div>
      )}
    </div>
  );
  return (
    <div className="image-viewer">
      <div className="image-viewer-toolbar">
        <div className="image-viewer-actions">{actions}</div>
        <div className="image-viewer-controls">
          <ImageZoomControl scale={view.scale} isFit={view.isFit} onChange={view.changeZoom} />
        </div>
      </div>
      {drawer ? (
        <Group orientation="vertical" className="image-viewer-layout">
          <Panel minSize="25%" className="image-viewer-canvas-panel">
            {canvas}
          </Panel>
          <Separator
            disableDoubleClick
            className="image-viewer-separator"
            disabled={!drawerVisible || !drawerExpanded}
            style={{ display: drawerVisible && drawerExpanded ? undefined : 'none' }}
            aria-label={t('annotation.resize')}
          />
          <Panel
            panelRef={drawerRef}
            groupResizeBehavior="preserve-pixel-size"
            defaultSize={0}
            minSize={drawerVisible ? 48 : 0}
            maxSize="65%"
            className="image-viewer-drawer"
            inert={!drawerVisible}
            aria-hidden={!drawerVisible}
            onResize={(size) => {
              if (drawerVisible && drawerExpanded && size.inPixels > 100)
                drawerHeight.current = size.inPixels;
            }}
          >
            {drawer}
          </Panel>
        </Group>
      ) : (
        canvas
      )}
      <div className="image-viewer-info">
        <span>
          {image.width} × {image.height}
        </span>
        <span>{t(annotating ? 'annotation.panHint' : 'files.image.dragHint')}</span>
      </div>
    </div>
  );
}
