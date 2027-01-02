import { useState, type ReactNode, type RefObject } from 'react';

interface ViewerProps {
  viewer: RefObject<HTMLDialogElement | null>;
  title: string;
  kind: string;
  source: string;
  shot: { src: string; alt: string };
  failed: boolean;
  onError: () => void;
  children: ReactNode;
}

export function ImageViewer({
  viewer,
  title,
  kind,
  source,
  shot,
  failed,
  onError,
  children,
}: ViewerProps) {
  const [zoom, setZoom] = useState(false);
  const [lastSrc, setLastSrc] = useState(shot.src);
  if (lastSrc !== shot.src) {
    setLastSrc(shot.src);
    setZoom(false);
  }

  function toggleZoom() {
    if (!zoom) {
      requestAnimationFrame(() => {
        const area = viewer.current?.querySelector('.viewer-scroll');
        if (area) area.scrollLeft = (area.scrollWidth - area.clientWidth) / 2;
      });
    }
    setZoom(!zoom);
  }

  return (
    <dialog
      className="shot-viewer"
      ref={viewer}
      aria-label={'查看' + kind}
      onClose={() => setZoom(false)}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="viewer-bar">
        <span aria-live="polite">{title}</span>
        {!failed && (
          <button type="button" className="zoom-size" onClick={toggleZoom}>
            {zoom ? '适应窗口' : '查看原图'}
          </button>
        )}
        <button type="button" aria-label="关闭大图" onClick={() => viewer.current?.close()}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5l14 14M5 19 19 5" />
          </svg>
        </button>
      </div>
      <div className="viewer-scroll" key={shot.src}>
        {failed ? (
          <p role="status">图片暂时没加载出来</p>
        ) : (
          <button
            type="button"
            className="viewer-zoom"
            aria-label={zoom ? '适应窗口' : '查看原始尺寸'}
            aria-pressed={zoom}
            onClick={toggleZoom}
          >
            <img src={shot.src} alt={shot.alt} loading="lazy" onError={onError} />
          </button>
        )}
      </div>
      <div className="viewer-bar">
        {children}
        <span className="shot-source">{source}</span>
      </div>
    </dialog>
  );
}
