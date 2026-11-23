// Adapted from LimeAui's EmployeeBadge at fa05659.
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { BadgeScene } from './badgeScene';
import './EmployeeBadge.css';

export interface EmployeeBadgeProps {
  name: string;
  jobTitle?: string | undefined;
  team: string;
  companyName: string;
  portraitSrc?: string | undefined;
  avatarSrc?: string | undefined;
  portraitFallback?: ReactNode;
  /** 公司背图，居中等比裁切到照片区。 */
  companyImageSrc?: string | undefined;
}

function BadgeImage({
  src,
  fallbackSrc,
}: {
  src?: string | undefined;
  fallbackSrc?: string | undefined;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const image = [src, fallbackSrc].find((url) => url && !failed.includes(url));
  if (!image) return null;
  return (
    <img
      src={image}
      alt=""
      draggable={false}
      onError={() => setFailed((urls) => [...urls, image])}
    />
  );
}

export function EmployeeBadge({
  name,
  jobTitle,
  team,
  companyName,
  portraitSrc,
  avatarSrc,
  portraitFallback,
  companyImageSrc,
}: EmployeeBadgeProps) {
  const { t } = useTranslation('shell');
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<BadgeScene | null>(null);
  const [paper, setPaper] = useState<HTMLDivElement | null>(null);
  const [back, setBack] = useState(false);
  const side = useRef(false);
  const gesture = useRef<{ id: number; x: number; y: number; dragged: boolean } | null>(null);

  useEffect(() => {
    const container = stage.current;
    if (!container) return;
    let active = true;
    let generation = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    function reset() {
      ++generation;
      gesture.current = null;
      scene.current?.dispose();
      scene.current = null;
      if (active) setPaper(null);
    }
    async function mount() {
      reset();
      const version = generation;
      if (reduced.matches) return;
      try {
        const { createBadgeScene } = await import('./badgeScene');
        if (!active || version !== generation || !container) return;
        const instance = createBadgeScene(container, side.current, reset);
        scene.current = instance;
        setPaper(instance.paper);
      } catch {
        if (active && version === generation) reset();
      }
    }
    function updateMotionPreference() {
      void mount();
    }
    updateMotionPreference();
    reduced.addEventListener('change', updateMotionPreference);
    return () => {
      active = false;
      reduced.removeEventListener('change', updateMotionPreference);
      reset();
    };
  }, []);

  function flip() {
    side.current = !side.current;
    setBack(side.current);
    scene.current?.turn(side.current);
  }

  function press(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x,
      dy = event.clientY - start.y;
    if (!start.dragged && Math.hypot(dx, dy) > 5) {
      scene.current?.beginDrag();
      start.dragged = true;
    }
    if (start.dragged) scene.current?.drag(dx, dy);
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    if (start.dragged) scene.current?.release();
    else if (!cancelled) flip();
  }

  const print = (
    <div
      className="lui-badge-print"
      data-side={back ? 'back' : 'front'}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}
    >
      <div className="lui-badge-face lui-badge-front" aria-hidden={back}>
        <div className="lui-badge-portrait">
          <span aria-hidden="true">{portraitFallback ?? Array.from(name.trim())[0]}</span>
          <BadgeImage key={portraitSrc} src={portraitSrc} fallbackSrc={avatarSrc} />
        </div>
        <div className="lui-badge-brand">{companyName}</div>
        <div className="lui-badge-member">
          <strong>{name}</strong>
          {jobTitle && <span>{jobTitle}</span>}
        </div>
        <div className="lui-badge-team">
          <span>{t('chat.team.badgeTeam')}</span>
          <strong>{team}</strong>
        </div>
      </div>
      <div className="lui-badge-face lui-badge-back" aria-hidden={!back}>
        <div className="lui-badge-company-image">
          <span aria-hidden="true">{Array.from(companyName.trim())[0]}</span>
          <BadgeImage key={companyImageSrc} src={companyImageSrc} />
        </div>
        <strong>{companyName}</strong>
      </div>
    </div>
  );

  return (
    <div
      className="lui-employee-badge"
      role="group"
      aria-label={t('chat.team.badgeLabel', { name })}
      data-side={back ? 'back' : 'front'}
    >
      <div className="lui-badge-stage" ref={stage}>
        {paper ? (
          createPortal(print, paper)
        ) : (
          <div className="lui-badge-static">
            <div className="lui-badge-static-clip" aria-hidden="true" />
            {print}
          </div>
        )}
      </div>
      <button
        className="lui-badge-flip"
        type="button"
        onClick={flip}
        aria-label={t(back ? 'chat.team.badgeFlipFront' : 'chat.team.badgeFlipBack')}
      >
        {t('chat.team.badgeFlip')}
      </button>
    </div>
  );
}
