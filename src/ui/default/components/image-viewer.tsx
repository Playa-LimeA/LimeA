import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PreviewImage } from '../../../shared/contracts/local-images';
import { Button } from './ui/button';
import './image-viewer.css';

export function ImageViewer({
  image,
  name,
  actions,
}: {
  image: PreviewImage;
  name: string;
  actions?: ReactNode;
}) {
  const { t } = useTranslation('shell');
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [fit, setFit] = useState(1);
  const [zoom, setZoom] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const resize = () =>
      setFit(
        Math.min(
          1,
          Math.max(0.01, (node.clientWidth - 32) / image.width),
          Math.max(0.01, (node.clientHeight - 32) / image.height),
        ),
      );
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [image.width, image.height]);
  const scale = zoom ?? fit;
  const changeZoom = (factor: number) => setZoom(Math.max(0.05, Math.min(8, scale * factor)));
  return (
    <div className="image-viewer">
      <div className="image-viewer-toolbar">
        <div className="image-viewer-controls">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('files.image.zoomOut')}
            onClick={() => changeZoom(1 / 1.25)}
          >
            <Minus size={15} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            title={t('files.image.actualSize')}
            aria-label={t('files.image.actualSize')}
            onClick={() => setZoom(1)}
          >
            {Math.round(scale * 100)}%
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('files.image.zoomIn')}
            onClick={() => changeZoom(1.25)}
          >
            <Plus size={15} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('files.image.fit')}
            title={t('files.image.fit')}
            onClick={() => setZoom(null)}
          >
            <Maximize size={15} />
          </Button>
        </div>
        {actions}
      </div>
      <div
        className="image-viewer-viewport"
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label={t('files.image.viewer')}
        onKeyDown={(event) => {
          if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            changeZoom(1.25);
          } else if (event.key === '-') {
            event.preventDefault();
            changeZoom(1 / 1.25);
          } else if (event.key === '0') {
            event.preventDefault();
            setZoom(null);
          } else if (event.key === '1') {
            event.preventDefault();
            setZoom(1);
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const node = event.currentTarget;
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
            style={{ width: image.width * scale + 32, height: image.height * scale + 32 }}
          >
            <img
              src={image.dataUrl}
              alt={name}
              width={image.width * scale}
              height={image.height * scale}
              draggable={false}
              onError={() => setFailed(true)}
            />
          </div>
        )}
      </div>
      <div className="image-viewer-info">
        {image.width} × {image.height} · {t('files.image.dragHint')}
      </div>
    </div>
  );
}
