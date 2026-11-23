// Adapted from LimeAui's EmployeeBadge at fa05659.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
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
  const nameRef = useRef<HTMLElement>(null);
  const [overflowName, setOverflowName] = useState<string | null>(null);
  const side = useRef(false);
  const faceId = useId();
  const skipPointerClick = useRef(false);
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

  useLayoutEffect(() => {
    const label = nameRef.current;
    const member = label?.parentElement;
    if (!label || !member || back) return;
    function fitName() {
      if (!label?.clientWidth) return;
      delete label.dataset.compact;
      if (label.scrollHeight > label.clientHeight + 1) label.dataset.compact = 'true';
      setOverflowName(label.scrollHeight > label.clientHeight + 1 ? name : null);
    }
    fitName();
    const observer = new ResizeObserver(fitName);
    observer.observe(member);
    document.fonts.addEventListener('loadingdone', fitName);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fitName);
    };
  }, [name, jobTitle, team, back, paper]);

  function flip() {
    side.current = !side.current;
    setBack(side.current);
    scene.current?.turn(side.current);
  }

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    skipPointerClick.current = false;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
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

  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    skipPointerClick.current = start.dragged || cancelled;
    if (start.dragged) scene.current?.release();
  }

  const print = (
    <button
      type="button"
      aria-label={t(back ? 'chat.team.badgeFlipFront' : 'chat.team.badgeFlipBack')}
      aria-describedby={`${faceId}-${back ? 'back' : 'front'}`}
      onClick={(event) => {
        if (event.detail === 0 || !skipPointerClick.current) flip();
      }}
      className="lui-badge-print"
      data-side={back ? 'back' : 'front'}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}
    >
      <span id={`${faceId}-front`} className="lui-badge-face lui-badge-front" aria-hidden={back}>
        <span className="lui-badge-portrait">
          <span aria-hidden="true">{portraitFallback ?? Array.from(name.trim())[0]}</span>
          <BadgeImage key={portraitSrc} src={portraitSrc} fallbackSrc={avatarSrc} />
        </span>
        <span className="lui-badge-brand">{companyName}</span>
        <span className="lui-badge-member">
          <strong ref={nameRef} title={name}>
            {name}
          </strong>
          {jobTitle && <span>{jobTitle}</span>}
        </span>
        <span className="lui-badge-team">
          <span>{t('chat.team.badgeTeam')}</span>
          <strong>{team}</strong>
        </span>
      </span>
      <span id={`${faceId}-back`} className="lui-badge-face lui-badge-back" aria-hidden={!back}>
        <span className="lui-badge-company-image">
          <span aria-hidden="true">{Array.from(companyName.trim())[0]}</span>
          <BadgeImage key={companyImageSrc} src={companyImageSrc} />
        </span>
        <strong>{companyName}</strong>
      </span>
    </button>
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
      {overflowName === name && <p className="lui-badge-full-name">{name}</p>}
    </div>
  );
}
